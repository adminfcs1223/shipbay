// ShipHero -> portal: warehouse counts and pictures. Reads ShipHero only; never writes to it.
// Writes shiphero_inventory / shiphero_sync_log (and its own token rows in platform_secrets), then calls
// shiphero_apply(), which pushes counts to the portal only for items that follow ShipHero. Counts that differ are left.
//   POST { action:'sync' }                     cron (x-cron-key) or staff -> pull every mapped client
//   POST { action:'status' }                   staff -> token saved?, last runs, row counts
//   POST { action:'set_token', refresh_token } staff -> verify with ShipHero, then save
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info, x-cron-key',
};
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: cors });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function secret(key: string): Promise<string> {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return (data?.value as string) || Deno.env.get(key) || '';
}
async function setSecret(key: string, value: string) {
  const { error } = await admin.from('platform_secrets').upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}

async function refreshWith(refresh: string): Promise<{ access_token: string; expires_in?: number }> {
  const r = await fetch('https://public-api.shiphero.com/auth/refresh', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`ShipHero did not accept the saved token (${r.status})`);
  return j;
}
async function accessToken(force = false): Promise<string | null> {
  const refresh = await secret('SHIPHERO_REFRESH_TOKEN');
  const tok = await secret('SHIPHERO_ACCESS_TOKEN');
  if (!refresh) return tok || null;
  const exp = Number((await secret('SHIPHERO_ACCESS_EXPIRES_AT')) || 0);
  if (!force && tok && exp > Date.now() + 3600_000) return tok;
  const j = await refreshWith(refresh);
  await setSecret('SHIPHERO_ACCESS_TOKEN', j.access_token);
  await setSecret('SHIPHERO_ACCESS_EXPIRES_AT', String(Date.now() + (j.expires_in ?? 2419200) * 1000));
  return j.access_token;
}

const Q = `query($c: String, $after: String) {
  warehouse_products(customer_account_id: $c) {
    request_id
    complexity
    data(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      edges { node { id sku warehouse_id on_hand available allocated backorder reserve_inventory non_sellable_quantity inventory_bin active updated_at product { name barcode images { src position } } } }
    }
  }
}`;

// ShipHero keeps the pictures it pulled from the client's store; take the first one.
function pic(images: { src?: string; position?: number }[] | null | undefined): string | null {
  const list = (images ?? []).filter((i) => i?.src && /^https:\/\//.test(i.src!));
  list.sort((x, y) => (x.position ?? 0) - (y.position ?? 0));
  return list[0]?.src ?? null;
}

async function gql(token: string, variables: Record<string, unknown>) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch('https://public-api.shiphero.com/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query: Q, variables }),
    });
    if (r.status === 401) throw new Error('unauthorized');
    const j = await r.json().catch(() => ({}));
    const err = j.errors?.[0];
    if (err && (err.code === 30 || /credits/i.test(err.message ?? ''))) {
      const secs = Math.min(30, Number(String(err.time_remaining ?? '').match(/\d+/)?.[0] ?? 5) + 1);
      await sleep(secs * 1000);
      continue;
    }
    if (err) throw new Error(String(err.message ?? 'ShipHero error').slice(0, 300));
    return j.data;
  }
  throw new Error('ShipHero rate limit: gave up after 6 tries');
}

async function syncOne(token: string, acct: { org_id: string; customer_account_id: string }, source: string) {
  const { data: log } = await admin.from('shiphero_sync_log').insert({ org_id: acct.org_id, source, status: 'running' }).select('id').single();
  const rows = new Map<string, Record<string, unknown>>();
  const startedAt = new Date().toISOString();
  try {
    let after: string | null = null;
    for (let page = 0; page < 200; page++) {
      const d = await gql(token, { c: acct.customer_account_id, after });
      const conn = d?.warehouse_products?.data;
      for (const e of conn?.edges ?? []) {
        const n = e.node;
        if (!n?.sku) continue;
        const wh = n.warehouse_id ?? '';
        rows.set(`${wh}|${n.sku}`, {
          org_id: acct.org_id, customer_account_id: acct.customer_account_id, warehouse_id: wh, shiphero_id: n.id, sku: n.sku,
          name: n.product?.name ?? null, barcode: n.product?.barcode ?? null,
          image_url: pic(n.product?.images),
          on_hand: n.on_hand ?? 0, available: n.available ?? 0, allocated: n.allocated ?? 0, backorder: n.backorder ?? 0,
          reserve: n.reserve_inventory ?? 0, non_sellable: n.non_sellable_quantity ?? 0,
          bin: (n.inventory_bin ?? '').trim() || null, active: n.active ?? null,
          shiphero_updated_at: n.updated_at ? new Date(n.updated_at.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(n.updated_at) ? n.updated_at : n.updated_at + 'Z').toISOString() : null,
          synced_at: new Date().toISOString(), source,
        });
      }
      if (!conn?.pageInfo?.hasNextPage) break;
      after = conn.pageInfo.endCursor;
    }
    const all = [...rows.values()];
    for (let i = 0; i < all.length; i += 500) {
      const { error } = await admin.from('shiphero_inventory').upsert(all.slice(i, i + 500), { onConflict: 'org_id,warehouse_id,sku' });
      if (error) throw new Error(error.message);
    }
    // Items ShipHero no longer lists leave the snapshot; the portal item keeps its last count.
    if (all.length) await admin.from('shiphero_inventory').delete().eq('org_id', acct.org_id).lt('synced_at', startedAt);
    await admin.from('shiphero_sync_log').update({ status: 'ok', rows: all.length, finished_at: new Date().toISOString() }).eq('id', log?.id);
    return { org_id: acct.org_id, rows: all.length };
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 300);
    await admin.from('shiphero_sync_log').update({ status: 'error', error: msg, finished_at: new Date().toISOString() }).eq('id', log?.id);
    if (msg === 'unauthorized') throw e;
    return { org_id: acct.org_id, error: msg };
  }
}

async function runSync(source: string) {
  let token = await accessToken();
  if (!token) return { skipped: 'no_token' };
  const { data: accts } = await admin.from('shiphero_accounts').select('org_id, customer_account_id').eq('active', true);
  const out: unknown[] = [];
  for (const a of accts ?? []) {
    try {
      out.push(await syncOne(token, a, source));
    } catch (_) {
      token = await accessToken(true);
      if (!token) return { error: 'ShipHero token no longer works', results: out };
      try { out.push(await syncOne(token, a, source)); } catch (e2) { return { error: String((e2 as Error).message), results: out }; }
    }
  }
  await admin.from('shiphero_sync_log').delete().lt('started_at', new Date(Date.now() - 7 * 864e5).toISOString());
  // Push the fresh counts to the portal for items that follow ShipHero (see shiphero_apply in the migrations).
  const { data: applied, error: applyErr } = await admin.rpc('shiphero_apply');
  return { ok: true, results: out, applied: applied ?? null, apply_error: applyErr?.message ?? null };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({}));
  const action = body.action ?? 'sync';

  const cronKey = req.headers.get('x-cron-key');
  let viaCron = false;
  if (cronKey) {
    const want = await secret('CRON_KEY');
    if (!want || cronKey !== want) return json({ error: 'bad cron key' }, 403);
    viaCron = true;
  } else {
    const auth = req.headers.get('Authorization') ?? '';
    const userClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
    const { data: isStaff } = await userClient.rpc('is_shipbay');
    if (!isStaff) return json({ error: 'not authorized' }, 403);
  }

  try {
    if (action === 'sync') return json(await runSync(viaCron ? 'cron' : 'manual'));
    if (viaCron) return json({ error: 'cron can only sync' }, 400);
    if (action === 'status') {
      const hasToken = !!(await secret('SHIPHERO_REFRESH_TOKEN')) || !!(await secret('SHIPHERO_ACCESS_TOKEN'));
      const { data: runs } = await admin.from('shiphero_sync_log').select('org_id, source, status, rows, error, started_at, finished_at').order('id', { ascending: false }).limit(12);
      const { count } = await admin.from('shiphero_inventory').select('id', { count: 'exact', head: true });
      return json({ has_token: hasToken, inventory_rows: count ?? 0, runs: runs ?? [] });
    }
    if (action === 'set_token') {
      const refresh = String(body.refresh_token ?? '').trim();
      if (!refresh) return json({ error: 'Paste the ShipHero refresh token first.' }, 400);
      const j = await refreshWith(refresh).catch(() => null);
      if (!j) return json({ error: 'ShipHero did not accept that token.' }, 400);
      await setSecret('SHIPHERO_REFRESH_TOKEN', refresh);
      await setSecret('SHIPHERO_ACCESS_TOKEN', j.access_token);
      await setSecret('SHIPHERO_ACCESS_EXPIRES_AT', String(Date.now() + (j.expires_in ?? 2419200) * 1000));
      return json({ ok: true });
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message ?? e).slice(0, 300) }, 500);
  }
});
