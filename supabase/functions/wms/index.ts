// ShipBay WMS (2026-12-22, Derek): the floor screens on wms.shipbay3pl.com. ShipHero keeps the records; this function is the
// only door to it. Every stock change is one call here, written to wms_log first-class so it can be undone.
//   POST { action, ... }  with a staff sign-in (Authorization: Bearer <session>) or the internal test header.
// Actions: boot, locations, products, product, scan, codes_refresh, pos, receive, po_close, scan_out, put_back, move,
//          floor, drops, prep, to_prep, pack_log, product_save, kit_save, log, undo; rcv_* is guided receiving (receiving.ts)
// Packing (Derek, 2026-12-22): a carton is moved to a prep station (to_prep), and scanned there again to take it off stock (quick, mode prep_out).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { forkSession, sessionOf } from './fork.ts';
import { billingBoard } from './billing.ts';
import { todayBoard } from './today.ts';
import { receiving } from './receiving.ts';
import { photoFee, savePhoto } from './photo.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info, x-wms-test' };
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: cors });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
class Stop extends Error { constructor(msg: string, public extra: Record<string, unknown> = {}) { super(msg); } }

const WAREHOUSE = 'V2FyZWhvdXNlOjE1MTM3OQ==';
const TEST_ACCOUNT = btoa('Account:103494'); // "ShipBay Quotes": not a client, not synced to the dashboard. Admins only.
// Receiving rates. Vinyl Moon's agreement sets the pallet rate; everything else is Rate Card v3.
const RATES: Record<string, { pallet: number; carton: number; cartonMin: number }> = {
  [btoa('Account:103289')]: { pallet: 5, carton: 2.5, cartonMin: 10 },
  default: { pallet: 10, carton: 2.5, cartonMin: 10 },
};

async function secret(key: string): Promise<string> {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return (data?.value as string) || Deno.env.get(key) || '';
}
async function setSecret(key: string, value: string) { await admin.from('platform_secrets').upsert({ key, value, updated_at: new Date().toISOString() }); }
async function accessToken(force = false): Promise<string> {
  const refresh = await secret('SHIPHERO_REFRESH_TOKEN');
  const tok = await secret('SHIPHERO_ACCESS_TOKEN');
  if (!refresh) { if (!tok) throw new Stop('ShipHero is not connected.'); return tok; }
  const exp = Number((await secret('SHIPHERO_ACCESS_EXPIRES_AT')) || 0);
  if (!force && tok && exp > Date.now() + 3600_000) return tok;
  const r = await fetch('https://public-api.shiphero.com/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Stop(`ShipHero did not accept the saved sign-in (${r.status}).`);
  await setSecret('SHIPHERO_ACCESS_TOKEN', j.access_token);
  await setSecret('SHIPHERO_ACCESS_EXPIRES_AT', String(Date.now() + (j.expires_in ?? 2419200) * 1000));
  return j.access_token;
}
let TOKEN = '';
// One ShipHero call. Waits and retries when ShipHero says it is out of credits; any other error stops with its message.
async function sh(query: string, variables: Record<string, unknown> = {}, soft = false): Promise<any> {
  if (!TOKEN) TOKEN = await accessToken();
  for (let i = 0; i < 4; i++) {
    const r = await fetch('https://public-api.shiphero.com/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query, variables }) });
    if (r.status === 401 && i === 0) { TOKEN = await accessToken(true); continue; }
    const j = await r.json().catch(() => ({}));
    const e = j.errors?.[0];
    if (e && (e.code === 30 || /not enough credits|throttl/i.test(e.message || ''))) { await sleep(Math.min(8000, 1500 * (i + 1))); continue; }
    if (e) { if (soft) return { __error: e.message as string, ...(j.data || {}) }; throw new Stop(`ShipHero: ${e.message}`); }
    return j.data;
  }
  throw new Stop('ShipHero is busy. Try again in a few seconds.');
}

type Who = { id: string | null; name: string; admin: boolean; station?: boolean; email?: string; person?: string | null; role?: string; can?: string[] | null };
// On a prep station the person whose PIN opened the screen is who did it, and their role says what they may do (station_roles, set
// under Admin settings, Prep stations). Every other login may do everything here.
const CAN_SAY: Record<string, string> = { receive: 'receive deliveries', scan: 'scan cartons out or put them back', pack: 'log packed boxes', move: 'move stock', close: 'close a delivery', products: 'change products, kits or carton codes' };
const NEEDS: Record<string, string> = { receive: 'receive', scan_out: 'scan', put_back: 'scan', move: 'move', pack_log: 'pack', po_close: 'close', product_save: 'products', kit_save: 'products', codes_refresh: 'products', to_prep: 'pack', prep_out: 'pack', photo_save: 'receive' };
const PREP = /^prep station \d+$/i;
const allowed = (who: Who, perm: string) => !who.can || who.can.includes(perm);
const mine = (who: Who, l: any) => (who.person ? l.person_id === who.person : !l.person_id && l.user_id === who.id);
async function whoIs(req: Request): Promise<Who> {
  const t = req.headers.get('x-wms-test');
  if (t) { if (t === await secret('WEBHOOK_SECRET')) return { id: null, name: 'System test', admin: true }; throw new Stop('Not allowed.'); }
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data } = await admin.auth.getUser(jwt);
  if (!data?.user) throw new Stop('Sign in again.', { signin: true });
  const { data: p } = await admin.from('profiles').select('role, full_name, email, active').eq('id', data.user.id).maybeSingle();
  if (!p || p.active === false || !['shipbay_admin', 'shipbay_staff', 'wms_employee', 'prep_station'].includes(p.role)) throw new Stop('This sign-in is not for the warehouse.', { signin: true });
  const station = p.role === 'prep_station';
  if (station) {
    const { data: c, error } = await admin.rpc('station_who', { p_user: data.user.id, p_session: sessionOf(jwt) });
    if (error || !c) throw new Stop('The screen is locked. Enter the PIN, then do that again.', { locked: true });
    return { id: data.user.id, name: c.person, admin: false, station, email: data.user.email, person: c.person_id, role: c.role, can: c.can || [] };
  }
  return { id: data.user.id, name: p.full_name || p.email || 'Staff', admin: p.role === 'shipbay_admin', station, email: data.user.email };
}
async function accounts(who: Who) {
  const { data } = await admin.from('shiphero_accounts').select('org_id, customer_account_id, name, active, orgs(name)').eq('active', true);
  const list = (data || []).map((a: any) => ({ id: a.customer_account_id as string, name: (a.orgs?.name || a.name) as string, org_id: a.org_id as string | null, test: false }));
  list.sort((a, b) => a.name.localeCompare(b.name));
  if (who.admin) list.push({ id: TEST_ACCOUNT, name: 'Test bench', org_id: null, test: true });
  return list;
}

const P_FIELDS = `id sku name barcode kit tags images { src } cases { case_barcode case_quantity } kit_components { sku quantity }
  warehouse_products { on_hand available allocated backorder locations(first: 40) { edges { node { quantity location_id location { name pickable } } } } }`;
function shape(p: any) {
  if (!p) return null;
  const wp = (p.warehouse_products || [])[0] || {};
  const locs = ((wp.locations?.edges || []) as any[]).map((e) => ({ id: e.node.location_id, name: e.node.location?.name, qty: e.node.quantity })).filter((l) => l.qty !== 0).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { sku: p.sku, name: p.name, barcode: p.barcode, kit: !!p.kit, tags: p.tags || [], image: p.images?.[0]?.src || null, on_hand: locs.length ? locs.reduce((t, l) => t + l.qty, 0) : (wp.on_hand ?? 0), sellable: wp.on_hand ?? 0, available: wp.available ?? 0, backorder: wp.backorder ?? 0,
    cases: (p.cases || []).map((c: any) => ({ barcode: c.case_barcode, qty: c.case_quantity })), parts: (p.kit_components || []).map((k: any) => ({ sku: k.sku, qty: k.quantity })), locations: locs };
}
async function product(account: string, sku: string) {
  const d = await sh(`query($c: String, $s: String) { product(customer_account_id: $c, sku: $s) { data { ${P_FIELDS} } } }`, { c: account, s: sku }, true);
  const p = shape(d?.product?.data);
  if (p) await saveCodes(account, [p]);
  return p;
}
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();
async function saveCodes(account: string, ps: { sku: string; barcode?: string | null; cases?: { barcode: string; qty: number }[] }[]) {
  const rows: any[] = []; const seen = new Set<string>();
  const add = (code: unknown, sku: string, qty: number, kind: string) => { const c = norm(code); if (!c || seen.has(c)) return; seen.add(c); rows.push({ account, code: c, sku, qty, kind, updated_at: new Date().toISOString() }); };
  for (const p of ps) { for (const c of p.cases || []) add(c.barcode, p.sku, c.qty, 'case'); }
  for (const p of ps) { add(p.barcode, p.sku, 1, 'unit'); add(p.sku, p.sku, 1, 'unit'); }
  if (rows.length) await admin.from('wms_codes').upsert(rows, { onConflict: 'account,code' });
  // a carton code that was taken off a product in ShipHero is dropped here too
  for (const p of ps) { const keep = new Set((p.cases || []).map((c) => norm(c.barcode))); const { data } = await admin.from('wms_codes').select('code').eq('account', account).eq('sku', p.sku).eq('kind', 'case'); const gone = (data || []).map((r: any) => r.code).filter((c: string) => !keep.has(c)); if (gone.length) await admin.from('wms_codes').delete().eq('account', account).eq('sku', p.sku).in('code', gone); }
}
async function codesRefresh(account: string) {
  let after: string | null = null; let n = 0;
  for (let page = 0; page < 30; page++) {
    const d: any = await sh(`query($c: String, $a: String) { products(customer_account_id: $c) { data(first: 100, after: $a) { pageInfo { hasNextPage endCursor } edges { node { sku barcode cases { case_barcode case_quantity } } } } } }`, { c: account, a: after });
    const es = d.products.data.edges as any[];
    await saveCodesBulk(account, es.map((e) => ({ sku: e.node.sku, barcode: e.node.barcode, cases: (e.node.cases || []).map((c: any) => ({ barcode: c.case_barcode, qty: c.case_quantity })) })));
    n += es.length;
    if (!d.products.data.pageInfo.hasNextPage) break; after = d.products.data.pageInfo.endCursor;
  }
  return n;
}
async function saveCodesBulk(account: string, ps: { sku: string; barcode?: string | null; cases?: { barcode: string; qty: number }[] }[]) {
  const rows: any[] = []; const seen = new Set<string>();
  const add = (code: unknown, sku: string, qty: number, kind: string) => { const c = norm(code); if (!c || seen.has(c)) return; seen.add(c); rows.push({ account, code: c, sku, qty, kind, updated_at: new Date().toISOString() }); };
  for (const p of ps) for (const c of p.cases || []) add(c.barcode, p.sku, c.qty, 'case');
  for (const p of ps) { add(p.barcode, p.sku, 1, 'unit'); add(p.sku, p.sku, 1, 'unit'); }
  for (let i = 0; i < rows.length; i += 500) await admin.from('wms_codes').upsert(rows.slice(i, i + 500), { onConflict: 'account,code' });
}
async function allLocations() {
  const out: { id: string; name: string }[] = []; let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const d: any = await sh(`query($w: String, $a: String) { locations(warehouse_id: $w) { data(first: 200, after: $a) { pageInfo { hasNextPage endCursor } edges { node { id name } } } } }`, { w: WAREHOUSE, a: after });
    for (const e of d.locations.data.edges) out.push({ id: e.node.id, name: e.node.name });
    if (!d.locations.data.pageInfo.hasNextPage) break; after = d.locations.data.pageInfo.endCursor;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
// Everything ShipHero holds, by location, for every live client: the Floor screen. One call per client.
async function floor(acts: { id: string; name: string; org_id: string | null; test: boolean }[]) {
  const live = acts.filter((a) => !a.test && a.org_id);
  const parts = await Promise.all(live.map(async (a) => {
    const rows: { sku: string; qty: number; location_id: string; location: string }[] = []; let after: string | null = null;
    for (let page = 0; page < 10; page++) {
      const d: any = await sh(`query($c: String, $w: String, $a: String) { item_locations(customer_account_id: $c, warehouse_id: $w, has_inventory: true) { data(first: 100, after: $a) { pageInfo { hasNextPage endCursor } edges { node { sku quantity location_id location { name } } } } } }`, { c: a.id, w: WAREHOUSE, a: after });
      for (const e of d.item_locations.data.edges) if (e.node.quantity) rows.push({ sku: e.node.sku, qty: e.node.quantity, location_id: e.node.location_id, location: e.node.location?.name || '' });
      if (!d.item_locations.data.pageInfo.hasNextPage) break; after = d.item_locations.data.pageInfo.endCursor;
    }
    const skus = [...new Set(rows.map((r) => r.sku))]; if (!skus.length) return [];
    const [{ data: names }, { data: codes }] = await Promise.all([
      admin.from('shiphero_inventory').select('sku, name, image_url').eq('org_id', a.org_id).in('sku', skus),
      admin.from('wms_codes').select('sku, qty').eq('account', a.id).eq('kind', 'case').in('sku', skus)]);
    return rows.map((r) => { const n = (names || []).find((x: any) => norm(x.sku) === norm(r.sku)); const cs = [...new Set((codes || []).filter((x: any) => norm(x.sku) === norm(r.sku)).map((x: any) => x.qty as number))];
      return { ...r, account: a.id, client: a.name, name: n?.name || r.sku, image: n?.image_url || null, per_carton: cs.length === 1 ? cs[0] : null }; });
  }));
  return parts.flat();
}
async function locationByName(name: string) {
  const d = await sh(`query($w: String, $n: String) { locations(warehouse_id: $w, name: $n) { data(first: 2) { edges { node { id name } } } } }`, { w: WAREHOUSE, n: name }, true);
  const n = d?.locations?.data?.edges?.[0]?.node;
  return n && norm(n.name) === norm(name) ? { id: n.id as string, name: n.name as string } : null;
}

const INV = (op: string) => `mutation($data: UpdateInventoryInput!) { ${op}(data: $data) { request_id warehouse_product { sku on_hand } } }`;
async function invChange(op: 'inventory_add' | 'inventory_remove', account: string, sku: string, qty: number, location_id: string, reason: string) {
  const d = await sh(INV(op), { data: { customer_account_id: account, sku, warehouse_id: WAREHOUSE, quantity: qty, location_id, reason } });
  return d[op].warehouse_product.on_hand as number;
}
async function transfer(account: string, sku: string, qty: number, from: string, to: string, reason: string) {
  await sh(`mutation($data: TransferInventoryInput!) { inventory_transfer(data: $data) { request_id ok } }`, { data: { customer_account_id: account, sku, warehouse_id: WAREHOUSE, quantity: qty, location_from_id: from, location_to_id: to, reason } });
}
const PO_FIELDS = `id legacy_id po_number fulfillment_status po_date tracking_number po_note line_items(first: 50) { edges { node { id sku product_name quantity quantity_received } } }`;
const poShape = (n: any) => ({ id: n.id, page_id: n.legacy_id, number: n.po_number, status: n.fulfillment_status, date: n.po_date, tracking: n.tracking_number, note: n.po_note,
  lines: (n.line_items?.edges || []).map((e: any) => ({ id: e.node.id, sku: e.node.sku, name: e.node.product_name, expected: e.node.quantity, received: e.node.quantity_received })) });
async function poGet(id: string) { const d = await sh(`query($id: String!) { purchase_order(id: $id) { data { ${PO_FIELDS} } } }`, { id }); return poShape(d.purchase_order.data); }
async function poBump(po_id: string, sku: string, delta: number) {
  const d = await sh(`mutation($data: UpdatePurchaseOrderInput!) { purchase_order_update(data: $data) { request_id purchase_order { ${PO_FIELDS} } } }`, { data: { po_id, line_items: [{ sku, quantity_received: delta }] } });
  return poShape(d.purchase_order_update.purchase_order);
}

// The log row is written before ShipHero is called and marked done after, so a repeat of the same key never runs twice.
async function begin(who: Who, key: string | undefined, row: Record<string, unknown>) {
  if (!key) throw new Stop('Missing request key.');
  const { data: old } = await admin.from('wms_log').select('*').eq('request_key', key).maybeSingle();
  if (old) { if (old.status === 'done') return { repeat: old }; throw new Stop('That scan did not finish last time. Check the count before scanning it again.', { log: old }); }
  const { data, error } = await admin.from('wms_log').insert({ ...row, request_key: key, user_id: who.id, user_name: who.name, person_id: who.person || null, status: 'started' }).select('*').single();
  if (error) throw new Stop(error.message);
  return { row: data };
}
const done = async (id: number, detail: Record<string, unknown> = {}) => { const { data } = await admin.from('wms_log').update({ status: 'done', detail }).eq('id', id).select('*').single(); return data; };
const failed = async (id: number, msg: string) => { await admin.from('wms_log').update({ status: 'failed', detail: { error: msg } }).eq('id', id); };
async function run(who: Who, key: string | undefined, row: Record<string, unknown>, work: () => Promise<Record<string, unknown>>) {
  const b = await begin(who, key, row);
  if (b.repeat) return { log: b.repeat, repeat: true, ...(b.repeat.detail || {}) };
  try { const detail = await work(); return { log: await done(b.row.id, detail), ...detail }; }
  catch (e) { await failed(b.row.id, (e as Error).message); throw e; }
}
const posInt = (v: unknown, what = 'Quantity') => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) throw new Stop(`${what} must be a whole number above 0.`); return n; };

async function drops(account: string) {
  const { data: ds } = await admin.from('wms_drops').select('*').eq('account', account).eq('active', true).order('id');
  const { data: logs } = await admin.from('wms_log').select('drop_id, qty').eq('account', account).eq('action', 'pack').eq('status', 'done').is('undone_at', null);
  const packed: Record<number, number> = {};
  for (const l of logs || []) packed[l.drop_id] = (packed[l.drop_id] || 0) + l.qty;
  const out = [];
  for (const d of ds || []) {
    const kit = await product(account, d.sku);
    const parts = await Promise.all((kit?.parts || []).map(async (k: any) => { const p = await product(account, k.sku); return { sku: k.sku, name: p?.name || k.sku, per: k.qty, on_hand: p?.on_hand ?? 0, image: p?.image || null }; }));
    out.push({ id: d.id, label: d.label, order_number: d.order_number, sku: d.sku, qty: d.qty, packed: packed[d.id] || 0, parts });
  }
  return out;
}

async function handle(req: Request): Promise<Response> {
  const who = await whoIs(req);
  const b = await req.json().catch(() => ({}));
  const perm = String(b.action).startsWith('rcv_') ? 'receive' : NEEDS[b.action === 'quick' ? String(b.mode) : b.action];
  if (perm && !allowed(who, perm)) throw new Stop(`${who.role === 'manager' ? 'A warehouse manager' : 'A packer'} cannot ${CAN_SAY[perm]} on this station.`, { not_allowed: true });
  if (b.action === 'session_fork') return json(await forkSession(admin, who));
  const acts = await accounts(who);
  const need = () => { const a = acts.find((x) => x.id === b.account); if (!a) throw new Stop('Pick a client.'); return a; };
  if (String(b.action).startsWith('rcv_')) return json(await receiving({ admin, who, a: need(), b, warehouse: WAREHOUSE, sh, product, poGet, poBump, invChange, run, posInt, norm, secret, stop: (m, x) => new Stop(m, x), canProducts: allowed(who, 'products') }));
  switch (b.action) {
    case 'boot': return json({ ok: true, user: who.name, admin: who.admin, station: !!who.station, person: who.person || null, role: who.role || null, can: who.can || null, clients: acts.map(({ id, name, test }) => { const f = photoFee(id, test); return { id, name, test, photo: who.station ? { on: f.on, why: f.why } : f }; }) });
    case 'billing': { // the dashboard's Admin, Billing. Admins only.
      if (!who.admin) throw new Stop('Only shipbay admins can see billing.');
      const live = acts.filter((a) => !a.test && a.org_id); const { data: orgs } = await admin.from('orgs').select('id, name, slug, status').order('name');
      const linked = new Set(live.map((a) => a.org_id));
      return json({ ok: true, at: new Date().toISOString(), clients: await billingBoard((q, v) => sh(q, v), live), not_linked: (orgs || []).filter((o: any) => !linked.has(o.id) && ['active', 'onboarding'].includes(o.status) && !/demo/i.test(o.slug || o.name)).map((o: any) => ({ id: o.id, name: o.name })) });
    }
    case 'today': { // the dashboard's Home, warehouse board. Office logins only.
      if (who.station) throw new Stop('Not on a prep station.');
      return json(await todayBoard((q, v) => sh(q, v), admin, acts.filter((x) => !x.test && x.org_id)));
    }
    case 'photo_save': return json(await savePhoto({ admin, who, a: need(), b, warehouse: WAREHOUSE, sh, product, run, stop: (m) => new Stop(m) }));
    case 'locations': return json({ ok: true, locations: await allLocations() });
    case 'floor': { const [locations, items] = await Promise.all([allLocations(), floor(acts)]); return json({ ok: true, locations, items, at: new Date().toISOString() }); }
    case 'products': {
      const a = need();
      if (a.org_id) {
        const { data } = await admin.from('shiphero_inventory').select('sku, name, on_hand, image_url').eq('org_id', a.org_id).order('sku');
        const { data: cs } = await admin.from('wms_codes').select('sku, code, qty').eq('account', a.id).eq('kind', 'case');
        const by: Record<string, { barcode: string; qty: number }[]> = {};
        for (const c of cs || []) (by[c.sku] ||= []).push({ barcode: c.code, qty: c.qty });
        return json({ ok: true, products: (data || []).map((r: any) => ({ sku: r.sku, name: r.name, on_hand: r.on_hand, image: r.image_url, cases: by[r.sku] || [] })) });
      }
      const d = await sh(`query($c: String) { products(customer_account_id: $c) { data(first: 100) { edges { node { sku name images { src } cases { case_barcode case_quantity } warehouse_products { on_hand } } } } } }`, { c: a.id });
      return json({ ok: true, products: d.products.data.edges.map((e: any) => ({ sku: e.node.sku, name: e.node.name, on_hand: e.node.warehouse_products?.[0]?.on_hand ?? 0, image: e.node.images?.[0]?.src || null, cases: (e.node.cases || []).map((c: any) => ({ barcode: c.case_barcode, qty: c.case_quantity })) })) });
    }
    case 'product': { const a = need(); const p = await product(a.id, String(b.sku || '')); if (!p) throw new Stop('No product with that SKU.'); return json({ ok: true, product: p }); }
    case 'codes_refresh': { const a = need(); return json({ ok: true, products: await codesRefresh(a.id) }); }
    case 'scan': {
      const a = need(); const code = String(b.code || '').trim(); if (!code) throw new Stop('Nothing scanned.');
      let { data: hit } = await admin.from('wms_codes').select('sku, qty, kind').eq('account', a.id).eq('code', norm(code)).maybeSingle();
      let p = hit ? await product(a.id, hit.sku) : await product(a.id, code);
      if (hit && !p) { await admin.from('wms_codes').delete().eq('account', a.id).eq('code', norm(code)); hit = null; }
      if (p) {
        // the live product is the truth for carton quantities: a stale saved code is corrected here
        const c = p.cases.find((x: any) => norm(x.barcode) === norm(code));
        if (!c && norm(code) !== norm(p.sku) && norm(code) !== norm(p.barcode)) { await admin.from('wms_codes').delete().eq('account', a.id).eq('code', norm(code)); throw new Stop(`"${code}" is no longer a carton code for ${p.sku}.`, { unknown: true }); }
        return json({ ok: true, kind: c ? 'case' : 'unit', qty: c ? c.qty : 1, code, product: p });
      }
      const loc = await locationByName(code);
      if (loc) return json({ ok: true, kind: 'location', location: loc });
      throw new Stop(`"${code}" is not a carton, a product or a shelf for ${a.name}.`, { unknown: true });
    }
    case 'quick': {
      // One scan, one call: work out what the code is and, when nothing is unclear, make the change straight away.
      const a = need(); const code = String(b.code || '').trim(); const prepOut = b.mode === 'prep_out'; const mode = prepOut ? 'scan_out' : String(b.mode || ''); if (!code) throw new Stop('Nothing scanned.');
      if (!['receive', 'scan_out', 'put_back'].includes(mode)) throw new Stop('Unknown scan mode.');
      const { data: hit } = await admin.from('wms_codes').select('sku, qty, kind').eq('account', a.id).eq('code', norm(code)).maybeSingle();
      let p: any = null; let sku = hit?.sku as string; let n = (hit?.qty as number) || 1; let kind = (hit?.kind as string) || 'unit';
      if (!hit) {
        const [pp, loc] = await Promise.all([product(a.id, code), locationByName(code)]);
        if (!pp && loc) return json({ ok: true, kind: 'location', location: loc });
        if (!pp) throw new Stop(`"${code}" is not a carton, a product or a shelf for ${a.name}.`, { unknown: true });
        p = pp; sku = pp.sku; const c = pp.cases.find((x: any) => norm(x.barcode) === norm(code)); n = c ? c.qty : 1; kind = c ? 'case' : 'unit';
      }
      const typed = Number(b.qty) > 0; if (typed) n = posInt(b.qty);
      const shelf = b.shelf?.id ? { id: String(b.shelf.id), name: String(b.shelf.name || '') } : null;
      if (prepOut && !PREP.test(shelf?.name || '')) throw new Stop('Cartons are scanned out at a prep station.');
      if (mode === 'receive') {
        if (!b.po_id) throw new Stop('Pick the delivery first.');
        if (!shelf) return json({ ok: false, need_shelf: true, error: 'Scan the shelf first.' });
        const po = await poGet(b.po_id); const line = po.lines.find((l: any) => norm(l.sku) === norm(sku));
        if (po.status !== 'pending') throw new Stop(`${po.number} is ${po.status}. Reopen it in ShipHero to receive more.`);
        if (!line) throw new Stop(`${sku} is not on ${po.number}. It expects: ${po.lines.map((l: any) => l.sku).join(', ')}.`, { wrong_po: true });
        if (line.received + n > line.expected && !b.force) return json({ ok: false, over: true, sku: line.sku, expected: line.expected, received: line.received, qty: n, error: `That would make ${line.received + n} of ${line.expected}.` });
        let after = po;
        const r = await run(who, b.key, { account: a.id, action: 'receive', sku: line.sku, qty: n, location: shelf.name, location_id: shelf.id, po_id: b.po_id, ref: po.number, code }, async () => {
          after = await poBump(b.po_id, line.sku, n);
          try { await invChange('inventory_add', a.id, line.sku, n, shelf.id, `Received on ${po.number} (WMS, ${who.name})`); }
          catch (e) { await poBump(b.po_id, line.sku, -n); throw e; }
          const l2 = after.lines.find((l: any) => norm(l.sku) === norm(sku));
          return { received: l2?.received, expected: l2?.expected };
        });
        if (r.repeat) after = await poGet(b.po_id);
        return json({ ok: true, kind, qty: n, sku: line.sku, name: line.name, location: shelf, ...r, po: after });
      }
      p ||= await product(a.id, sku);
      const live = p?.cases.find((x: any) => norm(x.barcode) === norm(code));
      if (!p || (kind === 'case' && !live)) { await admin.from('wms_codes').delete().eq('account', a.id).eq('code', norm(code)); throw new Stop(`"${code}" is no longer a carton code${p ? ` for ${p.sku}` : ''}.`, { unknown: true }); }
      if (live && !typed) n = live.qty; // the live carton quantity wins over a saved one
      const here = p.locations.filter((l: any) => l.qty > 0); const out = mode === 'scan_out'; let loc: any = null;
      if (out) {
        if (!here.length) throw new Stop(`No ${p.name} in stock. ShipHero shows none on any shelf.`, { empty: true });
        loc = (shelf && here.find((l: any) => l.id === shelf.id)) || (here.length === 1 && !shelf ? here[0] : null);
        if (!loc) return json({ ok: false, choose: here, qty: n, product: p, error: shelf ? `None of it is on ${shelf.name}.` : 'Which shelf?' });
        if (loc.qty < n) throw new Stop(`${loc.name} only has ${loc.qty} of ${p.name}. It cannot give ${n}.`, { short: true });
      } else {
        loc = shelf || (here.length === 1 ? here[0] : null);
        if (!loc) return json({ ok: false, choose: here.length ? here : null, qty: n, product: p, error: 'Which shelf?' });
      }
      const r = await run(who, b.key, { account: a.id, action: mode, sku: p.sku, qty: n, location: loc.name, location_id: loc.id, code, ref: b.note || (prepOut ? 'Packing' : null) }, async () => { await invChange(out ? 'inventory_remove' : 'inventory_add', a.id, p.sku, n, loc.id, `${prepOut ? 'Used for packing' : out ? 'Carton scanned out' : 'Put back'} (WMS, ${who.name})${b.note ? `: ${b.note}` : ''}`); return {}; });
      if (!r.repeat) { const d = out ? -n : n; const locs = p.locations.map((l: any) => (l.id === loc.id ? { ...l, qty: l.qty + d } : l)); if (!locs.some((l: any) => l.id === loc.id)) locs.push({ id: loc.id, name: loc.name, qty: n }); p = { ...p, locations: locs.filter((l: any) => l.qty !== 0), on_hand: p.on_hand + d }; }
      return json({ ok: true, kind, qty: n, location: { id: loc.id, name: loc.name }, product: p, ...r });
    }
    case 'pos': {
      const a = need();
      const d = await sh(`query($c: String, $s: String) { purchase_orders(customer_account_id: $c, fulfillment_status: $s) { data(first: 40) { edges { node { ${PO_FIELDS} } } } } }`, { c: a.id, s: b.closed ? 'closed' : 'pending' });
      const pos = d.purchase_orders.data.edges.map((e: any) => poShape(e.node)).sort((x: any, y: any) => String(y.date || '').localeCompare(String(x.date || '')));
      if (b.codes) { const skus = [...new Set(pos.flatMap((p: any) => p.lines.map((l: any) => l.sku as string)))].slice(0, 15); await Promise.all(skus.map((s) => product(a.id, s as string).catch(() => null))); } // fresh carton codes for what is about to be received
      return json({ ok: true, pos });
    }
    case 'receive': {
      const a = need(); const qty = posInt(b.qty); const sku = String(b.sku || '');
      if (!b.po_id || !b.location_id) throw new Stop('Pick the delivery and the shelf first.');
      const po = await poGet(b.po_id); const line = po.lines.find((l: any) => norm(l.sku) === norm(sku));
      if (po.status !== 'pending') throw new Stop(`${po.number} is ${po.status}. Reopen it in ShipHero to receive more.`);
      if (!line) throw new Stop(`${sku} is not on ${po.number}.`, { wrong_po: true });
      if (line.received + qty > line.expected && !b.force) return json({ ok: false, over: true, expected: line.expected, received: line.received, qty, error: `That would make ${line.received + qty} of ${line.expected}.` });
      const r = await run(who, b.key, { account: a.id, action: 'receive', sku: line.sku, qty, location: b.location || null, location_id: b.location_id, po_id: b.po_id, ref: po.number, code: b.code || null }, async () => {
        const after = await poBump(b.po_id, line.sku, qty);
        let on_hand: number;
        try { on_hand = await invChange('inventory_add', a.id, line.sku, qty, b.location_id, `Received on ${po.number} (WMS, ${who.name})`); }
        catch (e) { await poBump(b.po_id, line.sku, -qty); throw e; }
        const l2 = after.lines.find((l: any) => norm(l.sku) === norm(sku));
        return { on_hand, received: l2?.received, expected: l2?.expected };
      });
      return json({ ok: true, ...r, po: await poGet(b.po_id), product: await product(a.id, line.sku) });
    }
    case 'po_close': {
      const a = need(); if (!b.po_id) throw new Stop('Pick the delivery.');
      const po = await poGet(b.po_id);
      const cartons = Math.max(0, Math.round(Number(b.cartons) || 0)), pallets = Math.max(0, Math.round(Number(b.pallets) || 0));
      const rate = RATES[a.id] || RATES.default; const charges: { name: string; units: number; rate: number }[] = [];
      if (b.bill && !a.test) {
        if (pallets) charges.push({ name: 'Receiving per pallet', units: pallets, rate: rate.pallet });
        if (cartons) charges.push(cartons * rate.carton < rate.cartonMin ? { name: 'Receiving per carton (shipment minimum)', units: 1, rate: rate.cartonMin } : { name: 'Receiving per carton', units: cartons, rate: rate.carton });
      }
      const r = await run(who, b.key, { account: a.id, action: 'po_close', po_id: b.po_id, ref: po.number, qty: po.lines.reduce((s: number, l: any) => s + l.received, 0) }, async () => {
        if (po.status !== 'closed') await sh(`mutation($data: SetPurchaseOrderFulfillmentStatusInput!) { purchase_order_set_fulfillment_status(data: $data) { request_id } }`, { data: { po_id: b.po_id, status: 'closed' } });
        const units = po.lines.reduce((s: number, l: any) => s + l.received, 0);
        for (const c of charges) await sh(`mutation($data: AddBillAdHocChargeInput!) { bill_add_ad_hoc_charge(data: $data) { request_id } }`, { data: { customer_account_id: a.id, warehouse_id: WAREHOUSE, name: c.name, description: `${po.number}: ${pallets ? `${pallets} pallet${pallets > 1 ? 's' : ''}` : ''}${pallets && cartons ? ', ' : ''}${cartons ? `${cartons} carton${cartons > 1 ? 's' : ''}` : ''}, ${units} units`, occurred_at: new Date().toISOString(), labor_unit_id: 'TGFib3JVbml0OjQ=', unit_amount: c.units, rate: c.rate } });
        return { charges, total: charges.reduce((s, c) => s + c.units * c.rate, 0) };
      });
      return json({ ok: true, ...r });
    }
    case 'scan_out': case 'put_back': {
      const a = need(); const qty = posInt(b.qty); const sku = String(b.sku || ''); if (!sku || !b.location_id) throw new Stop('Scan the shelf and the carton.');
      const out = b.action === 'scan_out';
      if (out) { const p = await product(a.id, sku); const l = p?.locations.find((x: any) => x.id === b.location_id); if (!l || l.qty < qty) throw new Stop(`${b.location || 'That shelf'} only has ${l?.qty ?? 0} of ${sku}. It cannot give ${qty}.`, { short: true }); }
      const r = await run(who, b.key, { account: a.id, action: b.action, sku, qty, location: b.location || null, location_id: b.location_id, code: b.code || null, ref: b.note || null }, async () => ({
        on_hand: await invChange(out ? 'inventory_remove' : 'inventory_add', a.id, sku, qty, b.location_id, `${out ? 'Carton scanned out' : 'Put back'} (WMS, ${who.name})${b.note ? `: ${b.note}` : ''}`) }));
      return json({ ok: true, ...r, product: await product(a.id, sku) });
    }
    case 'prep': { // what stands at each prep station for this client
      const a = need(); const st = (await allLocations()).filter((l) => PREP.test(l.name));
      const items = (await floor([{ ...a, org_id: a.org_id || '00000000-0000-0000-0000-000000000000', test: false }])).filter((i) => PREP.test(i.location));
      return json({ ok: true, stations: st, items });
    }
    case 'to_prep': case 'move': {
      const a = need(); const qty = posInt(b.qty); const sku = String(b.sku || '');
      if (!sku || !b.from_id || !b.to_id || b.from_id === b.to_id) throw new Stop('Pick two different shelves.');
      if (b.action === 'to_prep' && !PREP.test(String(b.to || ''))) throw new Stop('Scan the prep station.');
      if (b.action === 'to_prep') { const t = await locationByName(String(b.to)); if (t?.id !== b.to_id) throw new Stop('Scan the prep station.'); }
      const r = await run(who, b.key, { account: a.id, action: 'move', sku, qty, location: `${b.from || ''} > ${b.to || ''}`, location_id: b.from_id, to_location_id: b.to_id, code: b.code || null, ref: b.action === 'to_prep' ? 'Packing' : null }, async () => { await transfer(a.id, sku, qty, b.from_id, b.to_id, `Moved (WMS, ${who.name})`); return {}; });
      return json({ ok: true, ...r, product: await product(a.id, sku) });
    }
    case 'drops': { const a = need(); return json({ ok: true, drops: await drops(a.id) }); }
    case 'pack_log': {
      const a = need(); const qty = posInt(b.qty, 'Boxes');
      const { data: d } = await admin.from('wms_drops').select('*').eq('id', b.drop_id).eq('account', a.id).maybeSingle(); if (!d) throw new Stop('Pick the drop.');
      const r = await run(who, b.key, { account: a.id, action: 'pack', sku: d.sku, qty, drop_id: d.id, ref: b.note || d.order_number }, async () => ({}));
      return json({ ok: true, ...r, drops: await drops(a.id) });
    }
    case 'product_save': {
      const a = need(); const sku = String(b.sku || '').trim(); if (!sku) throw new Stop('Give the product a SKU.');
      const cases = ((b.cases || []) as any[]).map((c) => ({ case_barcode: String(c.barcode || '').trim(), case_quantity: posInt(c.qty, 'Carton quantity') })).filter((c) => c.case_barcode);
      let p = await product(a.id, sku);
      if (!p) { if (!b.name) throw new Stop('Give the new product a name.'); await sh(`mutation($data: CreateProductInput!) { product_create(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku, name: String(b.name), warehouse_products: [{ warehouse_id: WAREHOUSE, on_hand: 0 }] } }); }
      else if (b.name && b.name !== p.name) await sh(`mutation($data: UpdateProductInput!) { product_update(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku: p.sku, name: String(b.name) } });
      if (b.cases && (cases.length || (p?.cases || []).length)) {
        if (!cases.length) throw new Stop('ShipHero keeps at least one carton code once a product has one. Change it instead of removing it.');
        await sh(`mutation($data: UpdateProductInput!) { product_update(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku: p?.sku || sku, cases } });
      }
      p = await product(a.id, sku);
      if (a.org_id && p?.cases[0]) await admin.from('skus').update({ units_per_case: p.cases[0].qty }).eq('org_id', a.org_id).ilike('sku', sku);
      await admin.from('wms_log').insert({ account: a.id, action: 'product_save', sku, user_id: who.id, user_name: who.name, person_id: who.person || null, status: 'done', request_key: crypto.randomUUID(), detail: { cases } });
      return json({ ok: true, product: p });
    }
    case 'kit_save': {
      const a = need(); const sku = String(b.sku || '').trim(); const parts = ((b.parts || []) as any[]).map((c) => ({ sku: String(c.sku || '').trim(), quantity: posInt(c.qty, 'Part quantity') })).filter((c) => c.sku);
      if (!sku || !parts.length) throw new Stop('A kit needs a SKU and at least one part.');
      for (const c of parts) if (!(await product(a.id, c.sku))) throw new Stop(`No product ${c.sku} to put in the kit.`);
      if (!(await product(a.id, sku))) { if (!b.name) throw new Stop('Give the new kit a name.'); await sh(`mutation($data: CreateProductInput!) { product_create(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku, name: String(b.name), kit: true, warehouse_products: [{ warehouse_id: WAREHOUSE, on_hand: 0 }] } }); }
      await sh(`mutation($data: BuildKitInput!) { kit_build(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku, kit_build: false, components: parts } });
      await admin.from('wms_log').insert({ account: a.id, action: 'kit_save', sku, user_id: who.id, user_name: who.name, person_id: who.person || null, status: 'done', request_key: crypto.randomUUID(), detail: { parts } });
      return json({ ok: true, product: await product(a.id, sku) });
    }
    case 'log': {
      const a = need();
      const { data } = await admin.from('wms_log').select('id, at, user_id, person_id, user_name, action, sku, qty, location, ref, status, undone_at, detail').eq('account', a.id).in('action', ['receive', 'scan_out', 'put_back', 'move', 'pack', 'po_close']).order('id', { ascending: false }).limit(Math.min(200, Number(b.limit) || 40));
      return json({ ok: true, log: (data || []).map(({ user_id, person_id, ...l }: any) => ({ ...l, can_undo: allowed(who, 'undo_any') || mine(who, { user_id, person_id }) })) });
    }
    case 'undo': {
      const a = need();
      const { data: l } = await admin.from('wms_log').select('*').eq('id', b.log_id).eq('account', a.id).maybeSingle();
      if (!l || l.status !== 'done') throw new Stop('Nothing to undo there.'); if (l.undone_at) throw new Stop('Already undone.');
      if (!allowed(who, 'undo_any') && !mine(who, l)) throw new Stop(`${l.user_name || 'Someone else'} did that. You can undo your own scans.`);
      if (l.action === 'receive') { const { data: c } = await admin.from('wms_receival_cartons').select('receival_id, wms_receivals(status)').eq('log_id', l.id).limit(1); if ((c?.[0] as any)?.wms_receivals?.status === 'done') throw new Stop('That receival is complete and the client was told. Correct the stock under Move / scan out instead.'); }
      const why = `Undo of WMS entry ${l.id} (${who.name})`;
      if (l.action === 'receive') { await invChange('inventory_remove', a.id, l.sku, l.qty, l.location_id, why); if (!l.detail?.not_on_delivery) await poBump(l.po_id, l.sku, -l.qty); await admin.from('wms_receival_cartons').update({ put_key: null, stored_at: null, location: null, location_id: null, log_id: null }).eq('log_id', l.id); }
      else if (l.action === 'scan_out') await invChange('inventory_add', a.id, l.sku, l.qty, l.location_id, why);
      else if (l.action === 'put_back') await invChange('inventory_remove', a.id, l.sku, l.qty, l.location_id, why);
      else if (l.action === 'move') await transfer(a.id, l.sku, l.qty, l.to_location_id, l.location_id, why);
      else if (l.action !== 'pack') throw new Stop('That entry cannot be undone here.');
      await admin.from('wms_log').update({ undone_at: new Date().toISOString(), undone_by: who.name }).eq('id', l.id);
      return json({ ok: true, undone: l.id, product: l.sku && l.action !== 'pack' ? await product(a.id, l.sku) : null });
    }
    default: throw new Stop('Unknown action.');
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
  try { return await handle(req); }
  catch (e) { const s = e instanceof Stop; if (!s) console.error(e); return json({ ok: false, error: (e as Error).message || 'Something went wrong.', ...(s ? (e as Stop).extra : {}) }, s ? 200 : 500); }
});
