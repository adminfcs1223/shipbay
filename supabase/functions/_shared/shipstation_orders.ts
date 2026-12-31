// ShipStation (API V1) -> dashboard orders. Pure mapping plus the sync itself; the HTTP entry point is shipstation-sync.
// Read-only on ShipStation's side: nothing here changes an order, a label or a setting there.

export type Creds = { api_key: string; api_secret: string };
type Row = Record<string, any>;

// Everything ShipBay shipped through Dec 29, 2026 was entered by hand (Vol. 135, Vol. 136, pick and packs), so finished
// orders from before this day are left out. Open orders come in whatever their age.
export const IMPORT_FROM = '2026-12-30';
export const SHIP_FROM = /shipbay/i; // the account also ships from KRV; only ShipBay's own Ship From locations are ours

const PT = 'America/Los_Angeles';
const partsIn = (ms: number, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
};
// ShipStation sends and expects Pacific wall-clock times with no zone on them.
export const toPacific = (ms: number) => partsIn(ms, PT);
export function fromZone(s: string | null | undefined, tz = PT): string | null {
  if (!s) return null;
  const wall = Date.parse(`${String(s).slice(0, 19)}Z`);
  if (Number.isNaN(wall)) return null;
  let t = wall;
  for (let i = 0; i < 2; i++) t += wall - Date.parse(`${partsIn(t, tz)}Z`);
  return new Date(t).toISOString();
}

export function mapStatus(s: string): { status: string; hold_reason: string | null } {
  switch (s) {
    case 'shipped': return { status: 'shipped', hold_reason: null };
    case 'cancelled': return { status: 'cancelled', hold_reason: null };
    case 'on_hold': return { status: 'on_hold', hold_reason: 'On hold in ShipStation' };
    case 'awaiting_payment': return { status: 'on_hold', hold_reason: 'Awaiting payment' };
    case 'rejected_fulfillment': return { status: 'on_hold', hold_reason: 'Rejected by the fulfillment provider' };
    default: return { status: 'new', hold_reason: null }; // awaiting_shipment, pending_fulfillment
  }
}

export const linesOf = (o: Row) => (o.items ?? []).filter((i: Row) => !i.adjustment && Number(i.quantity) > 0)
  .map((i: Row) => ({ sku: String(i.sku ?? '').trim(), name: String(i.name ?? i.sku ?? 'Item'), qty: Number(i.quantity) }));
const signature = (o: Row) => JSON.stringify(linesOf(o).map((l: Row) => [l.sku, l.name, l.qty]));

export function mapOrder(orgId: string, o: Row) {
  const st = mapStatus(o.orderStatus); const a = o.shipTo ?? {}; const lines = linesOf(o);
  return {
    org_id: orgId, shipstation_order_id: o.orderId, order_number: String(o.orderNumber ?? o.orderId),
    channel: 'shipstation', source: 'shipstation', marketplace: 'ShipStation', ...st,
    customer_name: a.name ?? null, customer_email: o.customerEmail ?? null,
    ship_to: { name: a.name, company: a.company, address1: a.street1, address2: a.street2, city: a.city, province: a.state, zip: a.postalCode, country: a.country, phone: a.phone },
    is_international: !!a.country && a.country !== 'US',
    shipping_method: o.serviceCode ?? o.requestedShippingService ?? null,
    placed_at: fromZone(o.orderDate) ?? fromZone(o.createDate) ?? new Date().toISOString(),
    // shipDate is a day, not a time: noon Eastern keeps it on that day.
    shipped_at: st.status === 'shipped' ? fromZone(`${String(o.shipDate ?? o.modifyDate).slice(0, 10)}T12:00:00`, 'America/New_York') : null,
    ship_by: o.shipByDate ? String(o.shipByDate).slice(0, 10) : null,
    total_units: lines.reduce((t: number, l: Row) => t + l.qty, 0),
    raw: { modifyDate: o.modifyDate, orderStatus: o.orderStatus, storeId: o.advancedOptions?.storeId ?? null, lines: signature(o) },
  };
}

const TRACK: Record<string, (t: string) => string> = {
  usps: (t) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${t}`,
  ups: (t) => `https://www.ups.com/track?tracknum=${t}`,
  fedex: (t) => `https://www.fedex.com/fedextrack/?trknbr=${t}`,
};
const carrierOf = (code: string) => (/usps|stamps/i.test(code) ? 'usps' : /ups/i.test(code) ? 'ups' : /fedex/i.test(code) ? 'fedex' : code);

export type Deps = { db: any; fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<unknown>; budgetMs?: number };
export type Integration = { id: string; org_id: string; meta: Row | null };
const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const ok = <T>(r: { data: T; error: any }): T => { if (r.error) throw new Error(r.error.message ?? String(r.error)); return r.data; };

export async function syncShipStation(integ: Integration, creds: Creds, deps: Deps) {
  const { db } = deps; const now = deps.now ?? Date.now; const get = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const started = now(); const deadline = started + (deps.budgetMs ?? 90_000);
  const auth = `Basic ${btoa(`${creds.api_key.trim()}:${creds.api_secret.trim()}`)}`;
  const org = integ.org_id; const meta: Row = { ...(integ.meta ?? {}) };
  const out = { added: 0, updated: 0, unchanged: 0, tracking: 0, voided: 0, other_warehouse: 0, before_start: 0, complete: false };
  class OutOfTime extends Error {}
  const from = String(meta.import_from ?? IMPORT_FROM);
  const since0 = fromZone(`${from}T00:00:00`, 'America/New_York')!;
  const marks: Row = { ...(meta.marks ?? {}) };

  async function api(path: string, q: Row = {}) {
    for (;;) {
      if (now() > deadline) throw new OutOfTime();
      const r = await get(`https://ssapi.shipstation.com${path}?${new URLSearchParams(q)}`, { headers: { Authorization: auth } });
      if (r.status === 429) {
        const wait = (Number(r.headers.get('X-Rate-Limit-Reset')) || 20) * 1000 + 500;
        if (now() + wait > deadline) throw new OutOfTime();
        await sleep(wait); continue;
      }
      if (r.status === 401) throw new Error('ShipStation did not accept the saved API key. It may have expired; connect it again.');
      if (!r.ok) throw new Error(`ShipStation returned HTTP ${r.status}`);
      return r.json();
    }
  }
  // Reads everything dated on or after a point, oldest first. It restarts from the last date seen instead of asking for
  // page 2, because an order edited meanwhile moves to the end and would push another one off the next page unseen.
  // The point is kept after every page, so a run that is cut short carries on from there.
  async function walk(name: string, path: string, key: string, startParam: string, dateField: string, q: Row, each: (rows: Row[]) => Promise<void>) {
    let at = Date.parse(marks[name] ?? since0); let page = 1;
    for (;;) {
      const rows: Row[] = (await api(path, { ...q, [startParam]: toPacific(at), page, pageSize: 500 }))[key] ?? [];
      await each(rows);
      if (rows.length < 500) break;
      const last = Date.parse(fromZone(rows.at(-1)![dateField]) ?? '');
      if (last > at) { at = last; page = 1; marks[name] = new Date(at).toISOString(); } else page++;
    }
    marks[name] = new Date(started - 10 * 60_000).toISOString(); // a little overlap for clock differences
  }

  // Which Ship From locations are ours. With none, stop rather than pull another warehouse's orders.
  let all: Row[];
  try { all = await api('/warehouses'); } catch (e) { if (e instanceof OutOfTime) return out; throw e; } // rate limited: next run
  const ours = new Set(all.filter((w) => SHIP_FROM.test(w.warehouseName ?? '')).map((w) => w.warehouseId));
  if (!ours.size) throw new Error('No Ship From location named ShipBay in this ShipStation account, so nothing was imported.');

  const skuRows: Row[] = [];
  for (let i = 0; ; i += 1000) {
    const page = ok<Row[]>(await db.from('skus').select('id, sku').eq('org_id', org).order('id').range(i, i + 999));
    skuRows.push(...page); if (page.length < 1000) break;
  }
  const skus = new Map(skuRows.map((s) => [String(s.sku).toLowerCase(), s.id]));
  const lineRows = (orderId: string, o: Row) => linesOf(o).map((l: Row) => ({ order_id: orderId, sku_id: skus.get(l.sku.toLowerCase()) ?? null, sku: l.sku || null, name: l.name, qty: l.qty }));

  async function save(list: Row[]) {
    for (const part of chunk(list, 200)) {
      const ids = part.map((o) => o.orderId);
      const known = new Map(ok<Row[]>(await db.from('orders').select('id, status, hold_reason, shipped_at, raw, shipstation_order_id').eq('org_id', org).in('shipstation_order_id', ids)).map((r) => [Number(r.shipstation_order_id), r]));
      const fresh: Row[] = []; const relined: [string, Row][] = [];
      const patches = new Map<string, { patch: Row; ids: any[] }>();
      for (const o of part) {
        const ex = known.get(o.orderId); const mine = ours.has(o.advancedOptions?.warehouseId);
        const row = mapOrder(org, o);
        if (!ex) {
          if (!mine) { out.other_warehouse++; continue; }
          if (row.status === 'cancelled' || (row.status === 'shipped' && String(o.shipDate ?? '').slice(0, 10) < from)) { out.before_start++; continue; }
          fresh.push(o); continue;
        }
        // Sent to another warehouse after we had it: it leaves our open list.
        const want = mine ? { status: row.status, hold_reason: row.hold_reason, shipped_at: row.shipped_at } : { status: 'cancelled', hold_reason: 'Moved to another warehouse in ShipStation', shipped_at: null };
        const sameShip = (ex.shipped_at ? Date.parse(ex.shipped_at) : 0) === (want.shipped_at ? Date.parse(want.shipped_at) : 0);
        if (ex.status !== want.status || (ex.hold_reason ?? null) !== want.hold_reason || !sameShip) {
          const k = JSON.stringify(want); const g = patches.get(k) ?? { patch: want as Row, ids: [] as any[] }; g.ids.push(ex.id); patches.set(k, g); out.updated++;
        } else if (ex.raw?.modifyDate === o.modifyDate) { out.unchanged++; continue; }
        if (ex.raw?.modifyDate !== o.modifyDate) relined.push([ex.id, o]);
      }
      if (fresh.length) {
        const ins = ok<Row[]>(await db.from('orders').upsert(fresh.map((o) => mapOrder(org, o)), { onConflict: 'org_id,shipstation_order_id', ignoreDuplicates: true }).select('id, shipstation_order_id'));
        const src = new Map(fresh.map((o) => [o.orderId, o]));
        for (const c of chunk(ins.flatMap((r) => lineRows(r.id, src.get(Number(r.shipstation_order_id))!)), 500)) {
          const { error } = await db.from('order_lines').insert(c);
          if (error) { await db.from('orders').delete().in('id', ins.map((r) => r.id)); throw new Error(error.message); } // the next run adds them again, whole
        }
        out.added += ins.length;
      }
      for (const g of patches.values()) ok(await db.from('orders').update(g.patch).in('id', g.ids));
      // Edited in ShipStation: refresh the details, and the items only when they changed.
      for (const c of chunk(relined, 10)) await Promise.all(c.map(async ([id, o]) => {
        const row = mapOrder(org, o); const ex = known.get(o.orderId)!;
        if (ex.raw?.lines !== row.raw.lines) {
          ok(await db.from('order_lines').delete().eq('order_id', id));
          const l = lineRows(id, o); if (l.length) ok(await db.from('order_lines').insert(l));
        }
        const { status: _s, hold_reason: _h, shipped_at: _d, org_id: _o, shipstation_order_id: _i, ...rest } = row;
        ok(await db.from('orders').update(rest).eq('id', id));
      }));
    }
  }

  const refetch = async (orderId: number) => save([await api(`/orders/${orderId}`)]);
  async function labels(rows: Row[]) {
    for (const part of chunk(rows.filter((s) => !s.voided), 200)) {
      const orders = new Map(ok<Row[]>(await db.from('orders').select('id, status, shipstation_order_id').eq('org_id', org).in('shipstation_order_id', part.map((s) => s.orderId))).map((r) => [Number(r.shipstation_order_id), r]));
      const have = new Set(ok<Row[]>(await db.from('shipments').select('provider_ref').eq('org_id', org).eq('provider', 'shipstation').in('provider_ref', part.map((s) => String(s.shipmentId)))).map((r) => r.provider_ref));
      const add = part.filter((s) => orders.has(s.orderId) && !have.has(String(s.shipmentId))).map((s) => {
        const c = carrierOf(s.carrierCode ?? '');
        return { org_id: org, order_id: orders.get(s.orderId)!.id, provider: 'shipstation', provider_ref: String(s.shipmentId), label_source: 'other', carrier: c || null, service: s.serviceCode ?? null, tracking: s.trackingNumber ?? null, tracking_url: s.trackingNumber && TRACK[c] ? TRACK[c](s.trackingNumber) : null, shipped_at: fromZone(`${String(s.shipDate).slice(0, 10)}T12:00:00`, 'America/New_York') };
      });
      if (add.length) { ok(await db.from('shipments').insert(add)); out.tracking += add.length; }
    }
  }
  async function voids(rows: Row[]) {
    for (const part of chunk(rows, 200)) {
      const mine = new Map(ok<Row[]>(await db.from('shipments').select('id, provider_ref').eq('org_id', org).eq('provider', 'shipstation').in('provider_ref', part.map((s) => String(s.shipmentId)))).map((r) => [r.provider_ref, r.id]));
      for (const s of part.filter((x) => mine.has(String(x.shipmentId)))) {
        await refetch(s.orderId); // the order goes back to open if ShipStation says so
        ok(await db.from('shipments').delete().eq('id', mine.get(String(s.shipmentId)))); out.voided++;
      }
    }
  }

  try {
    if (!meta.opened) { // first run: every open order, whatever its age
      for (const orderStatus of ['awaiting_shipment', 'on_hold', 'awaiting_payment', 'pending_fulfillment']) {
        for (let page = 1; ; page++) { const d = await api('/orders', { orderStatus, page, pageSize: 500 }); await save(d.orders ?? []); if (page >= (d.pages ?? 1)) break; }
      }
      meta.opened = true;
    }
    await walk('orders', '/orders', 'orders', 'modifyDateStart', 'modifyDate', { sortBy: 'ModifyDate', sortDir: 'ASC' }, save);
    await walk('labels', '/shipments', 'shipments', 'createDateStart', 'createDate', { sortBy: 'CreateDate', sortDir: 'ASC' }, labels);
    const voidFrom = Date.parse(marks.voids ?? since0);
    for (let page = 1; ; page++) { const d = await api('/shipments', { voidDateStart: toPacific(voidFrom), page, pageSize: 500 }); await voids(d.shipments ?? []); if (page >= (d.pages ?? 1)) break; }
    marks.voids = new Date(started - 10 * 60_000).toISOString();
    out.complete = true;
  } catch (e) {
    if (!(e instanceof OutOfTime)) throw e;
  }
  meta.marks = marks; meta.last_run = { at: new Date(started).toISOString(), ...out };
  if (out.complete) meta.synced_at = meta.last_run.at;
  ok(await db.from('integrations').update({ status: 'connected', error: null, meta }).eq('id', integ.id).in('status', ['connected', 'error']));
  return out;
}
