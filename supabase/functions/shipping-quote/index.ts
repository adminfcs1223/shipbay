// Real postage for a quote, from ShipHero (Derek, 2026-12-19: "ShipHero via a hidden test order").
// ShipHero only quotes rates for an existing order, so for each sample destination this makes a hidden order
// (operator hold, tag shipbay-quote, no sales platform), asks ShipHero's experimental label_quote for every SKU's
// package, then cancels the order. Returns carrier cost; the portal adds ShipBay's markup from the quote's rates.
//   POST { action:'quote', skus:[{name, weight, l, w, h}] }   staff (or x-cron-key, for testing from the DB)
//   POST { action:'carriers' }                                 staff: carriers and RateShop+ profiles on the account
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info, x-cron-key' };
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: cors });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = 'https://public-api.shiphero.com/graphql';
const EXP = 'https://public-api.shiphero.com/graphql/experimental';

// Sample destinations from Hillsborough, NJ: near, mid-country, far. Public buildings, marked residential.
const DESTS = [
  { key: 'near', label: 'Near (Philadelphia, PA)', address: { address1: '520 Chestnut St', city: 'Philadelphia', state: 'PA', zip: '19106', country: 'US' } },
  { key: 'mid', label: 'Mid (Chicago, IL)', address: { address1: '233 S Wacker Dr', city: 'Chicago', state: 'IL', zip: '60606', country: 'US' } },
  { key: 'far', label: 'Far (Los Angeles, CA)', address: { address1: '200 N Spring St', city: 'Los Angeles', state: 'CA', zip: '90012', country: 'US' } },
];

async function secret(key: string): Promise<string> {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return (data?.value as string) || Deno.env.get(key) || '';
}
async function setSecret(key: string, value: string) {
  await admin.from('platform_secrets').upsert({ key, value, updated_at: new Date().toISOString() });
}
async function accessToken(): Promise<string> {
  const refresh = await secret('SHIPHERO_REFRESH_TOKEN');
  const tok = await secret('SHIPHERO_ACCESS_TOKEN');
  const exp = Number((await secret('SHIPHERO_ACCESS_EXPIRES_AT')) || 0);
  if (tok && (!refresh || exp > Date.now() + 3600_000)) return tok;
  const r = await fetch('https://public-api.shiphero.com/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('ShipHero did not accept the saved token');
  await setSecret('SHIPHERO_ACCESS_TOKEN', j.access_token);
  await setSecret('SHIPHERO_ACCESS_EXPIRES_AT', String(Date.now() + (j.expires_in ?? 2419200) * 1000));
  return j.access_token;
}
async function gql(token: string, url: string, query: string, variables: Record<string, unknown> = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ query, variables }) });
    const j = await r.json().catch(() => ({}));
    const err = j.errors?.[0];
    if (err && (err.code === 30 || /credits/i.test(err.message ?? ''))) { await sleep(Math.min(30, Number(String(err.time_remaining ?? '').match(/\d+/)?.[0] ?? 5) + 1) * 1000); continue; }
    if (err) throw new Error(String(err.message ?? 'ShipHero error').slice(0, 400));
    return j.data;
  }
  throw new Error('ShipHero rate limit: gave up after 6 tries');
}

const CREATE = `mutation($d: CreateOrderInput!) { order_create(data: $d) { order { id line_items(first: 50) { edges { node { id sku } } } } } }`;
const CANCEL = `mutation($d: CancelOrderInput!) { order_cancel(data: $d) { request_id } }`;
const QUOTE = `mutation($d: LabelQuoteInput!) { label_quote(data: $d) { rates { name value cost carrier } cheapest { name value cost carrier } errors warnings carrier_errors { carrier errors } } }`;

async function quote(skus: { name?: string; weight: number; l?: number; w?: number; h?: number }[], carrier: string, method: string | null) {
  const token = await accessToken();
  const items = skus.filter((s) => Number(s.weight) > 0).slice(0, 6).map((s, i) => ({ ...s, sku: `SBQ-${i + 1}` }));
  if (!items.length) throw new Error('Add a weight for at least one SKU.');
  const out = [];
  for (const d of DESTS) {
    const stamp = `${Date.now()}`.slice(-8);
    const created = await gql(token, API, CREATE, { d: {
      order_number: `QUOTE-${stamp}-${d.key}`, shop_name: 'ShipBay quote', fulfillment_status: 'pending', tags: ['shipbay-quote'],
      holds: { operator_hold: true }, address_is_business: false, skip_address_validation: true, email: 'quotes@shipbay3pl.com',
      shipping_address: { first_name: 'Rate', last_name: 'Quote', ...d.address },
      line_items: items.map((s) => ({ sku: s.sku, partner_line_item_id: s.sku, quantity: 1, price: '1.00', product_name: s.name || s.sku })),
    } });
    const order = created?.order_create?.order;
    if (!order?.id) throw new Error('ShipHero did not create the quote order');
    const lineId = Object.fromEntries((order.line_items?.edges ?? []).map((e: { node: { id: string; sku: string } }) => [e.node.sku, e.node.id]));
    try {
      for (const s of items) {
        const dims = { weight: Number(s.weight), length: Number(s.l) || 1, width: Number(s.w) || 1, height: Number(s.h) || 1 };
        let res: Record<string, unknown> | null = null, error: string | null = null;
        try {
          const q = await gql(token, EXP, QUOTE, { d: { order_id: order.id, shipping_carrier: carrier, ...(method ? { shipping_method: method } : {}), include_partial_rates: true, packages: [{ line_items: [{ line_item_id: lineId[s.sku], quantity: 1 }], dimensions: dims }] } });
          res = q?.label_quote ?? null;
        } catch (e) { error = String((e as Error).message ?? e); }
        out.push({ dest: d.key, dest_label: d.label, sku: s.name || s.sku, weight: dims.weight, cheapest: res?.cheapest ?? null, rates: res?.rates ?? [], errors: [...((res?.errors as string[]) ?? []), ...(error ? [error] : [])], carrier_errors: res?.carrier_errors ?? [] });
      }
    } finally {
      await gql(token, API, CANCEL, { d: { order_id: order.id, reason: 'ShipBay rate quote', cancel_on_platform: false } }).catch(() => null);
    }
  }
  return { carrier, method, destinations: DESTS.map(({ key, label }) => ({ key, label })), results: out, quoted_at: new Date().toISOString() };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({}));
  const cronKey = req.headers.get('x-cron-key');
  if (cronKey) {
    const want = await secret('CRON_KEY');
    if (!want || cronKey !== want) return json({ error: 'bad cron key' }, 403);
  } else {
    const userClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: isStaff } = await userClient.rpc('is_shipbay');
    if (!isStaff) return json({ error: 'not authorized' }, 403);
  }
  try {
    if (body.action === 'carriers') {
      const token = await accessToken();
      const c = await gql(token, EXP, `query { carriers { data { carrier carrier_name shipping_methods { method method_name } } } }`);
      const p = await gql(token, EXP, `query { cheapest_profiles { data(first: 50) { edges { node { id name } } } } }`).catch((e) => ({ error: String(e.message) }));
      return json({ carriers: c?.carriers?.data ?? [], profiles: p });
    }
    if (body.action === 'quote') return json(await quote(Array.isArray(body.skus) ? body.skus : [], String(body.carrier || 'cheapest'), body.method ? String(body.method) : null));
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message ?? e).slice(0, 400) }, 500);
  }
});
