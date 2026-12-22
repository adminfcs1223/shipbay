// Two-way ShipHero sync (Derek, 2026-12-21).
// 1. Push: shiphero_outbox rows (queued by triggers on skus / orders / inbound_shipments) go to ShipHero:
//    product create / name update / new SKU code / Assembled tag / dashboard picture, order_create for manual orders, purchase_order_create for incoming deliveries.
// 2. Pull: warehouse counts and pictures -> shiphero_inventory -> shiphero_apply() (new products, names, counts);
//    orders and purchase orders updated in ShipHero -> orders / inbound_shipments.
//   POST { action:'sync' }                     cron (x-cron-key) or staff -> push, then pull every mapped client
//   POST { action:'status' }                   staff -> token saved?, last runs, row counts
//   POST { action:'set_token', refresh_token } staff -> verify with ShipHero, then save
//   GET  .../shiphero-sync/photo/<product id>.jpg  no sign-in -> that product's dashboard picture (the link ShipHero is given)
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

async function gql(token: string, variables: Record<string, unknown>, query = Q) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch('https://public-api.shiphero.com/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables }),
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

// ---------- Two-way: dashboard -> ShipHero ----------
let deadline = Date.now() + 110_000; // stay well inside the function's wall-clock limit
const late = () => Date.now() > deadline;
const WAREHOUSE_FALLBACK = 'V2FyZWhvdXNlOjE1MTM3OQ=='; // "Primary", Hillsborough
let warehouseId: string | null = null;
async function primaryWarehouse(token: string): Promise<string> {
  if (warehouseId) return warehouseId;
  const d = await gql(token, {}, `query { account { data { warehouses { id identifier } } } }`).catch(() => null);
  warehouseId = d?.account?.data?.warehouses?.[0]?.id ?? WAREHOUSE_FALLBACK;
  return warehouseId!;
}
const money = '0.00';
const shortId = (id: string) => id.replace(/-/g, '').slice(0, 8).toUpperCase();
function mutationError(res: Record<string, unknown> | null | undefined, key: string): string | null {
  const out = res?.[key] as Record<string, unknown> | undefined;
  if (!out) return `ShipHero returned nothing for ${key}`;
  return null;
}

const photoLink = (skuId: string) => `${SUPABASE_URL}/functions/v1/shiphero-sync/photo/${skuId}.jpg`;

// Public: one product's dashboard picture, by the product's id. Nothing else is served.
async function photo(req: Request): Promise<Response> {
  const m = new URL(req.url).pathname.match(/\/photo\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.\w+)?$/i);
  if (!m) return new Response('Not found', { status: 404 });
  const { data: s } = await admin.from('skus').select('image_url').eq('id', m[1]).maybeSingle();
  const path = (s?.image_url as string | null) ?? '';
  if (!path || /^https?:\/\//i.test(path)) return new Response('Not found', { status: 404 });
  const { data: file, error } = await admin.storage.from('product-photos').download(path);
  if (error || !file) return new Response('Not found', { status: 404 });
  return new Response(file, { headers: { 'Content-Type': file.type || 'image/jpeg', 'Cache-Control': 'public, max-age=300' } });
}

async function shipheroProduct(token: string, c: string, sku: string) {
  const d = await gql(token, { c, sku }, `query($c: String, $sku: String!) { product(sku: $sku, customer_account_id: $c) { data { id sku name tags images { src } } } }`)
    .catch((e) => { if (/not found|does not exist|no product/i.test(String(e.message))) return null; throw e; });
  return d?.product?.data ?? null;
}

async function pushProduct(token: string, c: string, skuId: string): Promise<{ id?: string; note?: string; skip?: string }> {
  const { data: s } = await admin.from('skus').select('id, org_id, sku, name, barcode, kind, shiphero_sku, shiphero_name, weight_oz, dims_in, assembled, image_url').eq('id', skuId).maybeSingle();
  if (!s) return { skip: 'item deleted' };
  if (s.kind !== 'product') return { skip: 'packaging item' };
  const renamed = s.shiphero_sku && s.shiphero_sku.toLowerCase() !== s.sku.toLowerCase();
  const existing = await shipheroProduct(token, c, s.sku);
  let id = existing?.id as string | undefined;
  let note: string | undefined;
  if (existing) {
    if (existing.name !== s.name) {
      const d = await gql(token, { data: { customer_account_id: c, sku: existing.sku, name: s.name } },
        `mutation($data: UpdateProductInput!) { product_update(data: $data) { request_id product { id } } }`);
      const err = mutationError(d, 'product_update'); if (err) throw new Error(err);
    }
  } else {
    const input: Record<string, unknown> = {
      customer_account_id: c, sku: s.sku, name: s.name,
      warehouse_products: [{ warehouse_id: await primaryWarehouse(token), on_hand: 0 }],
    };
    if (s.barcode) input.barcode = s.barcode;
    const d = await gql(token, { data: input }, `mutation($data: CreateProductInput!) { product_create(data: $data) { request_id product { id sku } } }`);
    const err = mutationError(d, 'product_create'); if (err) throw new Error(err);
    id = d.product_create.product?.id;
  }
  // The dashboard's Assembled tick is the "Assembled" tag in ShipHero. A picture added on the dashboard goes over as a link
  // to this function (ShipHero keeps picture links as given and cuts long ones, so a signed storage link cannot be used);
  // ShipHero's own pictures are left alone.
  const tags = ((existing?.tags ?? []) as string[]).filter(Boolean);
  const tagged = tags.some((t) => String(t).toLowerCase() === 'assembled');
  const more: Record<string, unknown> = {};
  if (!!s.assembled !== tagged) more.tags = [...tags.filter((t) => String(t).toLowerCase() !== 'assembled'), ...(s.assembled ? ['Assembled'] : [])];
  const ownPhoto = !!s.image_url && !/^https?:\/\//i.test(s.image_url);
  if (ownPhoto && !((existing?.images ?? []) as unknown[]).length) more.images = [{ src: photoLink(s.id), position: 1 }];
  if (Object.keys(more).length) {
    const d = await gql(token, { data: { customer_account_id: c, sku: existing?.sku ?? s.sku, ...more } },
      `mutation($data: UpdateProductInput!) { product_update(data: $data) { request_id product { id } } }`);
    const err = mutationError(d, 'product_update'); if (err) throw new Error(err);
  }
  if (renamed) {
    // ShipHero can't change a product's SKU code: the new code is its own product there. Stock stays on the old code
    // until it's moved in ShipHero; shiphero_apply then follows the new code. The old code never comes back as a new item.
    await admin.from('shiphero_retired_skus').upsert({ org_id: s.org_id, shiphero_sku: s.shiphero_sku.toLowerCase(), sku_id: s.id });
    const { data: old } = await admin.from('shiphero_inventory').select('on_hand').eq('org_id', s.org_id).ilike('sku', s.shiphero_sku);
    const left = (old ?? []).reduce((a, r) => a + (r.on_hand ?? 0), 0);
    note = left > 0
      ? `New SKU ${s.sku} created in ShipHero. ${left} units are still on the old SKU ${s.shiphero_sku}: move them to ${s.sku} in ShipHero and the dashboard follows the new SKU.`
      : `New SKU ${s.sku} created in ShipHero; the old SKU ${s.shiphero_sku} had no stock.`;
  }
  await admin.from('skus').update({ shiphero_sku: s.sku, shiphero_name: s.name }).eq('id', s.id);
  return { id, note };
}

async function ensureProducts(token: string, c: string, skuIds: string[]) {
  const { data: rows } = await admin.from('skus').select('id, sku, shiphero_sku').in('id', skuIds);
  for (const r of rows ?? []) if (!r.shiphero_sku || r.shiphero_sku.toLowerCase() !== r.sku.toLowerCase()) await pushProduct(token, c, r.id);
}

async function pushOrder(token: string, c: string, orderId: string): Promise<{ id?: string; skip?: string; wait?: boolean }> {
  const { data: o } = await admin.from('orders').select('*, order_lines(id, sku_id, sku, name, qty)').eq('id', orderId).maybeSingle();
  if (!o) return { skip: 'order deleted' };
  if (o.shiphero_order_id) return { id: o.shiphero_order_id };
  const lines = (o.order_lines ?? []).filter((l: { qty: number }) => l.qty > 0);
  if (!lines.length) {
    if (Date.now() - new Date(o.created_at).getTime() < 15 * 60_000) return { wait: true };
    return { skip: 'order has no lines' };
  }
  const t = o.ship_to ?? {};
  if (!t.address1 || !t.city || !t.zip) return { skip: 'no ship-to address on the order' };
  await ensureProducts(token, c, lines.map((l: { sku_id: string }) => l.sku_id).filter(Boolean));
  const { data: skuRows } = await admin.from('skus').select('id, sku').in('id', lines.map((l: { sku_id: string }) => l.sku_id).filter(Boolean));
  const code = new Map((skuRows ?? []).map((r) => [r.id, r.sku]));
  const [first, ...rest] = String(t.name ?? o.customer_name ?? '').trim().split(/\s+/);
  const addr = {
    first_name: first || '', last_name: rest.join(' '), company: t.company ?? '', address1: t.address1, address2: t.address2 ?? '',
    city: t.city, state: t.province ?? t.state ?? '', zip: String(t.zip), country: t.country ?? 'US', phone: t.phone ?? '', email: o.customer_email ?? '',
  };
  const input = {
    customer_account_id: c,
    order_number: o.order_number,
    partner_order_id: `shipbay-${o.id}`,
    shop_name: 'ShipBay Dashboard',
    fulfillment_status: 'pending',
    order_date: o.placed_at,
    email: o.customer_email ?? undefined,
    shipping_address: addr,
    billing_address: addr,
    packing_note: o.notes ?? undefined,
    required_ship_date: o.ship_by ?? undefined,
    tags: ['shipbay-dashboard'],
    line_items: lines.map((l: { id: string; sku_id: string; sku: string; name: string; qty: number }) => ({
      sku: code.get(l.sku_id) ?? l.sku, partner_line_item_id: l.id, quantity: l.qty, price: money, product_name: l.name,
    })),
  };
  const d = await gql(token, { data: input }, `mutation($data: CreateOrderInput!) { order_create(data: $data) { request_id order { id } } }`);
  const err = mutationError(d, 'order_create'); if (err) throw new Error(err);
  const id = d.order_create.order?.id;
  await admin.from('orders').update({ shiphero_order_id: id }).eq('id', o.id);
  return { id };
}

async function pushInbound(token: string, c: string, inboundId: string): Promise<{ id?: string; skip?: string; wait?: boolean }> {
  const { data: s } = await admin.from('inbound_shipments').select('*, inbound_lines(id, sku_id, qty_expected, skus(sku, name))').eq('id', inboundId).maybeSingle();
  if (!s) return { skip: 'delivery deleted' };
  if (s.shiphero_po_id) return { id: s.shiphero_po_id };
  if (s.status === 'cancelled') return { skip: 'delivery cancelled' };
  const lines = (s.inbound_lines ?? []).filter((l: { qty_expected: number }) => l.qty_expected > 0);
  if (!lines.length) {
    if (Date.now() - new Date(s.created_at).getTime() < 15 * 60_000) return { wait: true };
    return { skip: 'delivery has no items' };
  }
  await ensureProducts(token, c, lines.map((l: { sku_id: string }) => l.sku_id));
  const po = (s.reference ? `${s.reference}`.slice(0, 60) : 'SB') + `-${shortId(s.id)}`;
  const input: Record<string, unknown> = {
    customer_account_id: c, po_number: po, subtotal: money, shipping_price: money, total_price: money,
    warehouse_id: await primaryWarehouse(token),
    po_date: s.expected_at ? `${s.expected_at}T12:00:00Z` : undefined,
    tracking_number: s.tracking ?? undefined,
    po_note: [s.carrier, s.pallets ? `${s.pallets} pallets` : '', s.cartons ? `${s.cartons} cartons` : '', s.notes].filter(Boolean).join(' · ').slice(0, 1000) || undefined,
    partner_order_number: `shipbay-${s.id}`,
    line_items: lines.map((l: { id: string; qty_expected: number; skus: { sku: string; name: string } }) => ({
      sku: l.skus.sku, quantity: l.qty_expected, expected_weight_in_lbs: '0', price: money, product_name: l.skus.name, partner_line_item_id: l.id,
    })),
  };
  const d = await gql(token, { data: input }, `mutation($data: CreatePurchaseOrderInput!) { purchase_order_create(data: $data) { request_id purchase_order { id } } }`);
  const err = mutationError(d, 'purchase_order_create'); if (err) throw new Error(err);
  const id = d.purchase_order_create.purchase_order?.id;
  await admin.from('inbound_shipments').update({ shiphero_po_id: id }).eq('id', s.id);
  return { id };
}

async function runPush(token: string, accts: { org_id: string; customer_account_id: string }[]) {
  const acct = new Map(accts.map((a) => [a.org_id, a.customer_account_id]));
  const { data: jobs } = await admin.from('shiphero_outbox').select('id, org_id, kind, ref_id, tries')
    .or('status.eq.pending,and(status.eq.error,tries.lt.5)').order('id').limit(40);
  const out = { done: 0, errors: 0, skipped: 0, waiting: 0 };
  // Products first, so orders and deliveries find their SKUs in ShipHero.
  const order = { product: 0, inbound: 1, order: 2 } as Record<string, number>;
  for (const j of (jobs ?? []).sort((a, b) => order[a.kind] - order[b.kind] || a.id - b.id)) {
    const c = acct.get(j.org_id);
    if (!c) { await admin.from('shiphero_outbox').update({ status: 'skipped', error: 'client not mapped to ShipHero', done_at: new Date().toISOString() }).eq('id', j.id); out.skipped++; continue; }
    try {
      const r = j.kind === 'product' ? await pushProduct(token, c, j.ref_id)
        : j.kind === 'order' ? await pushOrder(token, c, j.ref_id) : await pushInbound(token, c, j.ref_id);
      if ('wait' in r && r.wait) { out.waiting++; continue; }
      if (r.skip) {
        await admin.from('shiphero_outbox').update({ status: 'skipped', note: r.skip, done_at: new Date().toISOString() }).eq('id', j.id); out.skipped++;
      } else {
        await admin.from('shiphero_outbox').update({ status: 'done', shiphero_id: r.id ?? null, note: (r as { note?: string }).note ?? null, error: null, done_at: new Date().toISOString() }).eq('id', j.id); out.done++;
      }
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 400);
      if (msg === 'unauthorized') throw e;
      await admin.from('shiphero_outbox').update({ status: 'error', error: msg, tries: (j.tries ?? 0) + 1 }).eq('id', j.id); out.errors++;
    }
  }
  return out;
}

// ---------- Two-way: ShipHero -> dashboard (orders, purchase orders) ----------
const QO = `query($c: String, $from: ISODateTime, $after: String) {
  orders(customer_account_id: $c, updated_from: $from) { complexity data(first: 25, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node { id order_number partner_order_id shop_name fulfillment_status order_date email required_ship_date packing_note
      holds { fraud_hold address_hold shipping_method_hold operator_hold payment_hold client_hold }
      shipping_address { first_name last_name company address1 address2 city state zip country phone }
      line_items(first: 20) { edges { node { sku quantity product_name } } } } }
  } } }`;
const QP = `query($c: String, $from: DateTime, $after: String) {
  purchase_orders(customer_account_id: $c, updated_from: $from) { complexity data(first: 25, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node { id po_number fulfillment_status po_date arrived_at date_closed tracking_number po_note partner_order_number
      line_items(first: 50) { edges { node { sku quantity quantity_received } } } } }
  } } }`;

function orderStatus(n: Record<string, any>): string {
  const f = String(n.fulfillment_status ?? '').toLowerCase();
  if (/cancel/.test(f)) return 'cancelled';
  if (/fulfilled|shipped/.test(f) && !/partial|un/.test(f)) return 'shipped';
  if (n.holds && Object.values(n.holds).some(Boolean)) return 'on_hold';
  return 'new';
}

async function skuMap(org: string) {
  const { data } = await admin.from('skus').select('id, sku, shiphero_sku, name').eq('org_id', org);
  const m = new Map<string, { id: string; name: string }>();
  for (const r of data ?? []) { m.set(r.sku.toLowerCase(), r); if (r.shiphero_sku) m.set(r.shiphero_sku.toLowerCase(), r); }
  return m;
}

async function pullOrders(token: string, a: { org_id: string; customer_account_id: string }, from: string) {
  let after: string | null = null; let added = 0; let updated = 0; let complete = false;
  const skus = await skuMap(a.org_id);
  for (let page = 0; page < 200; page++) {
    if (late()) break;
    const d = await gql(token, { c: a.customer_account_id, from, after }, QO);
    const conn = d?.orders?.data;
    const ids = (conn?.edges ?? []).map((e: { node: { id: string } }) => e.node?.id).filter(Boolean);
    const { data: known } = ids.length
      ? await admin.from('orders').select('id, status, shiphero_order_id').eq('org_id', a.org_id).in('shiphero_order_id', ids)
      : { data: [] };
    const byId = new Map((known ?? []).map((r) => [r.shiphero_order_id, r]));
    for (const e of conn?.edges ?? []) {
      const n = e.node; if (!n?.id) continue;
      const status = orderStatus(n);
      // Already here? Our own pushed orders carry partner_order_id shipbay-<uuid>; store orders match on order number.
      let ex = byId.get(n.id) ?? null;
      if (ex && (ex.status === status || ex.status === 'shipped' || (status === 'new' && ex.status !== 'on_hold'))) continue;
      if (!ex && String(n.partner_order_id ?? '').startsWith('shipbay-')) {
        ({ data: ex } = await admin.from('orders').select('id, status, shiphero_order_id').eq('id', String(n.partner_order_id).slice(8)).eq('org_id', a.org_id).maybeSingle());
      }
      if (!ex && n.order_number) {
        ({ data: ex } = await admin.from('orders').select('id, status, shiphero_order_id').eq('org_id', a.org_id).is('shiphero_order_id', null)
          .in('order_number', [n.order_number, `#${String(n.order_number).replace(/^#/, '')}`, String(n.order_number).replace(/^#/, '')]).limit(1).maybeSingle());
      }
      if (ex) {
        const patch: Record<string, unknown> = { shiphero_order_id: n.id };
        // ShipHero is the floor: shipped / cancelled / held there wins; picking states set in the dashboard stay.
        if (status !== 'new' && ex.status !== status && ex.status !== 'shipped') {
          patch.status = status;
          if (status === 'shipped') patch.shipped_at = new Date().toISOString();
        } else if (status === 'new' && ex.status === 'on_hold') patch.status = 'new';
        await admin.from('orders').update(patch).eq('id', ex.id);
        updated++;
        continue;
      }
      const s = n.shipping_address ?? {};
      const lines = (n.line_items?.edges ?? []).map((x: { node: any }) => x.node).filter((l: any) => l?.sku);
      const { data: ins, error } = await admin.from('orders').insert({
        org_id: a.org_id, order_number: n.order_number || n.id, channel: 'shiphero', source: 'shiphero', status,
        shiphero_order_id: n.id, customer_name: [s.first_name, s.last_name].filter(Boolean).join(' ') || s.company || null,
        customer_email: n.email ?? null,
        ship_to: { name: [s.first_name, s.last_name].filter(Boolean).join(' '), company: s.company, address1: s.address1, address2: s.address2, city: s.city, province: s.state, zip: s.zip, country: s.country, phone: s.phone },
        placed_at: n.order_date ?? new Date().toISOString(), ship_by: n.required_ship_date ?? null, notes: n.packing_note ?? null,
        marketplace: n.shop_name ?? null, total_units: lines.reduce((t: number, l: any) => t + (l.quantity ?? 0), 0),
        shipped_at: status === 'shipped' ? new Date().toISOString() : null,
      }).select('id').single();
      if (error) { if (!/duplicate/i.test(error.message)) throw new Error(error.message); continue; }
      if (lines.length) {
        await admin.from('order_lines').insert(lines.map((l: any) => {
          const k = skus.get(String(l.sku).toLowerCase());
          return { order_id: ins.id, sku_id: k?.id ?? null, sku: l.sku, name: l.product_name || k?.name || l.sku, qty: l.quantity ?? 1 };
        }));
      }
      added++;
    }
    if (!conn?.pageInfo?.hasNextPage) { complete = true; break; }
    after = conn.pageInfo.endCursor;
  }
  return { added, updated, complete };
}

async function pullPurchaseOrders(token: string, a: { org_id: string; customer_account_id: string }, from: string) {
  let after: string | null = null; let added = 0; let updated = 0; let complete = false;
  const skus = await skuMap(a.org_id);
  for (let page = 0; page < 40; page++) {
    if (late()) break;
    const d = await gql(token, { c: a.customer_account_id, from, after }, QP);
    const conn = d?.purchase_orders?.data;
    for (const e of conn?.edges ?? []) {
      const n = e.node; if (!n?.id) continue;
      const f = String(n.fulfillment_status ?? '').toLowerCase();
      const status = /cancel/.test(f) ? 'cancelled' : (/closed|received/.test(f) || n.date_closed) ? 'received' : 'expected';
      const lines = (n.line_items?.edges ?? []).map((x: { node: any }) => x.node).filter((l: any) => l?.sku);
      let { data: ex } = await admin.from('inbound_shipments').select('id, status').eq('org_id', a.org_id).eq('shiphero_po_id', n.id).maybeSingle();
      if (!ex && String(n.partner_order_number ?? '').startsWith('shipbay-')) {
        ({ data: ex } = await admin.from('inbound_shipments').select('id, status').eq('org_id', a.org_id).eq('id', String(n.partner_order_number).slice(8)).maybeSingle());
      }
      if (ex) {
        const patch: Record<string, unknown> = { shiphero_po_id: n.id };
        if (ex.status !== status && !(ex.status === 'received' && status === 'expected') && ex.status !== 'discrepancy') {
          patch.status = status;
          if (status === 'received') patch.received_at = n.date_closed ?? n.arrived_at ?? new Date().toISOString();
        }
        await admin.from('inbound_shipments').update(patch).eq('id', ex.id);
        const { data: mine } = await admin.from('inbound_lines').select('id, sku_id, qty_received, posted').eq('inbound_id', ex.id);
        for (const l of lines) {
          const k = skus.get(String(l.sku).toLowerCase()); if (!k) continue;
          const row = (mine ?? []).find((m) => m.sku_id === k.id && !m.posted);
          if (row && (row.qty_received ?? 0) !== (l.quantity_received ?? 0)) await admin.from('inbound_lines').update({ qty_received: l.quantity_received ?? 0 }).eq('id', row.id);
        }
        updated++;
        continue;
      }
      const known = lines.filter((l: any) => skus.has(String(l.sku).toLowerCase()));
      const { data: ins, error } = await admin.from('inbound_shipments').insert({
        org_id: a.org_id, reference: n.po_number, status, shiphero_po_id: n.id,
        expected_at: n.po_date ? String(n.po_date).slice(0, 10) : null, tracking: n.tracking_number ?? null,
        notes: n.po_note ?? null, received_at: status === 'received' ? (n.date_closed ?? n.arrived_at) : null,
        approved_at: new Date().toISOString(), approved_by_name: 'ShipHero',
      }).select('id').single();
      if (error) { if (!/duplicate/i.test(error.message)) throw new Error(error.message); continue; }
      if (known.length) {
        await admin.from('inbound_lines').insert(known.map((l: any) => ({
          inbound_id: ins.id, sku_id: skus.get(String(l.sku).toLowerCase())!.id, qty_expected: l.quantity ?? 0, qty_received: l.quantity_received ?? 0,
        })));
      }
      added++;
    }
    if (!conn?.pageInfo?.hasNextPage) { complete = true; break; }
    after = conn.pageInfo.endCursor;
  }
  return { added, updated, complete };
}

async function runPull(token: string, accts: { org_id: string; customer_account_id: string }[], full = false) {
  // Each client keeps its own "pulled up to" time; a run that runs out of time leaves it, and the next run carries on
  // (orders already here are skipped cheaply). First run, or full, looks back 30 days. Windows overlap by 30 minutes.
  const out: Record<string, unknown>[] = [];
  for (const a of accts) {
    if (late()) { out.push({ org_id: a.org_id, deferred: true }); continue; }
    const key = `SHIPHERO_PULL_AT_${a.org_id}`;
    const last = Number((await secret(key)) || 0);
    const from = new Date(full || !last ? Date.now() - 30 * 864e5 : last - 30 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
    const started = Date.now();
    const r: Record<string, unknown> = { org_id: a.org_id, from };
    let done = true;
    try { const o = await pullOrders(token, a, from); r.orders = o; done &&= o.complete; } catch (e) { done = false; r.orders_error = String((e as Error).message).slice(0, 300); }
    try { const p = await pullPurchaseOrders(token, a, from); r.purchase_orders = p; done &&= p.complete; } catch (e) { done = false; r.po_error = String((e as Error).message).slice(0, 300); }
    if (done) await setSecret(key, String(started));
    out.push(r);
  }
  return { results: out };
}

async function runSync(source: string, full = false) {
  deadline = Date.now() + 110_000;
  let token = await accessToken();
  if (!token) return { skipped: 'no_token' };
  const { data: accts } = await admin.from('shiphero_accounts').select('org_id, customer_account_id').eq('active', true);
  let pushed: unknown = null;
  try { pushed = await runPush(token, accts ?? []); } catch (e) {
    token = await accessToken(true);
    if (!token) return { error: 'ShipHero token no longer works' };
    pushed = { error: String((e as Error).message).slice(0, 300) };
  }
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
  const pulled = await runPull(token, accts ?? [], full).catch((e) => ({ error: String((e as Error).message).slice(0, 300) }));
  await admin.from('shiphero_outbox').delete().eq('status', 'done').lt('done_at', new Date(Date.now() - 30 * 864e5).toISOString());
  return { ok: true, pushed, results: out, applied: applied ?? null, apply_error: applyErr?.message ?? null, pulled };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method === 'GET') return photo(req);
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
    if (action === 'sync') return json(await runSync(viaCron ? 'cron' : 'manual', !!body.full));
    if (viaCron) return json({ error: 'cron can only sync' }, 400);
    if (action === 'status') {
      const hasToken = !!(await secret('SHIPHERO_REFRESH_TOKEN')) || !!(await secret('SHIPHERO_ACCESS_TOKEN'));
      const { data: runs } = await admin.from('shiphero_sync_log').select('org_id, source, status, rows, error, started_at, finished_at').order('id', { ascending: false }).limit(12);
      const { count } = await admin.from('shiphero_inventory').select('id', { count: 'exact', head: true });
      return json({ has_token: hasToken, inventory_rows: count ?? 0, runs: runs ?? [] });
    }
    if (action === 'outbox') {
      let q = admin.from('shiphero_outbox').select('id, org_id, kind, ref_id, status, tries, error, note, created_at, done_at').order('id', { ascending: false }).limit(50);
      if (body.org_id) q = q.eq('org_id', body.org_id);
      const { data } = await q;
      return json({ rows: data ?? [] });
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
