// ShipStation import against a fake ShipStation and a real Postgres behind PostgREST (REST_URL). See the PR for the setup.
import { PostgrestClient } from 'npm:@supabase/postgrest-js@2';
import { fromZone, syncShipStation, toPacific } from '../../functions/_shared/shipstation_orders.ts';

const db: any = new PostgrestClient(Deno.env.get('REST_URL')!);
const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`); };
const pt = (iso: string) => toPacific(Date.parse(iso)) + '.0000000';

const orders = new Map<number, any>(); let shipments: any[] = []; let clock = Date.parse('2026-12-31T15:00:00Z'); let calls = 0; let limitNext = false; const methods = new Set<string>();
const order = (id: number, no: string, st: string, items: any[], x: any = {}) => orders.set(id, { orderId: id, orderNumber: no, orderStatus: st, orderDate: pt('2026-12-30T18:00:00Z'), modifyDate: pt(new Date(clock).toISOString()), items, shipTo: { name: 'Pat Q', street1: '1 A St', city: 'X', state: 'NJ', postalCode: '08844', country: 'US' }, ...x, advancedOptions: { warehouseId: x.wh ?? 11 } });
const it = (sku: string, quantity = 1) => ({ sku, name: sku, quantity, adjustment: false });
const fake: typeof fetch = (u, init) => {
  calls++; methods.add(init?.method ?? 'GET');
  if (limitNext) { limitNext = false; return Promise.resolve(new Response('{}', { status: 429, headers: { 'X-Rate-Limit-Reset': '5' } })); }
  const url = new URL(String(u)); const q = url.searchParams; const size = Number(q.get('pageSize') ?? 100); const page = Number(q.get('page') ?? 1);
  const cut = (k: string, rows: any[]) => Response.json({ [k]: rows.slice((page - 1) * size, page * size), pages: Math.max(1, Math.ceil(rows.length / size)) });
  if (url.pathname === '/warehouses') return Promise.resolve(Response.json([{ warehouseId: 11, warehouseName: 'ShipBay NJ' }, { warehouseId: 22, warehouseName: 'KRV' }]));
  const one = url.pathname.match(/^\/orders\/(\d+)$/); if (one) return Promise.resolve(Response.json(orders.get(Number(one[1]))));
  if (url.pathname === '/orders') {
    let r = [...orders.values()]; const s = q.get('orderStatus'); const m = q.get('modifyDateStart');
    if (s) r = r.filter((o) => o.orderStatus === s); if (m) r = r.filter((o) => o.modifyDate >= m);
    return Promise.resolve(cut('orders', q.get('sortBy') ? r.sort((a, b) => a.modifyDate.localeCompare(b.modifyDate)) : r));
  }
  let r = shipments; const c = q.get('createDateStart'); const v = q.get('voidDateStart');
  if (c) r = r.filter((s) => s.createDate >= c).sort((a, b) => a.createDate.localeCompare(b.createDate)); if (v) r = r.filter((s) => s.voidDate && s.voidDate >= v);
  return Promise.resolve(cut('shipments', r));
};
const label = (id: number, orderId: number) => shipments.push({ shipmentId: id, orderId, carrierCode: 'stamps_com', serviceCode: 'usps_media_mail', trackingNumber: `94${id}`, shipDate: '2026-12-31', createDate: pt(new Date(clock).toISOString()), voided: false, voidDate: null });
const run = async (budgetMs = 90_000) => {
  clock += 120_000;
  const { data: i } = await db.from('integrations').select('*').single();
  return syncShipStation(i, { api_key: ' k ', api_secret: 's' }, { db, fetch: fake, now: () => clock, sleep: (ms) => { clock += ms; return Promise.resolve(); }, budgetMs });
};
const get = async (id: number) => (await db.from('orders').select('*, order_lines(sku, qty, sku_id), shipments(tracking, carrier)').eq('shipstation_order_id', id).maybeSingle()).data;

Deno.test('time zones', () => {
  eq(fromZone('2026-12-30T10:00:00.000'), '2026-12-30T18:00:00.000Z', 'winter');
  eq(fromZone('2026-07-01T10:00:00'), '2026-07-01T17:00:00.000Z', 'summer');
  eq(toPacific(Date.parse('2026-12-30T18:00:00Z')), '2026-12-30T10:00:00', 'back');
});

Deno.test('import', async () => {
  order(1, '244635', 'awaiting_shipment', [it('volume136')], { modifyDate: '2026-12-01T10:00:00.000' });
  order(2, 'OLD', 'shipped', [it('volume136')], { shipDate: '2026-12-28', modifyDate: pt('2026-12-30T20:00:00Z') });
  order(3, 'KRV1', 'awaiting_shipment', [it('volume136')], { wh: 22 });
  order(4, 'BULK', 'on_hold', [it('VMClub2027-vip', 50), { ...it('disc'), adjustment: true }, it('mystery', 2)]);
  order(5, 'NEWSHIP', 'shipped', [it('volume136')], { shipDate: '2026-12-31', shipTo: { name: 'B', country: 'PL' } }); label(900, 5);
  const before = calls; const a = await run();
  eq([a.added, a.before_start, a.complete, a.tracking], [3, 1, true, 1], 'first run'); if (calls - before > 12) throw new Error('too many calls');
  const o1 = await get(1); eq([o1.status, o1.placed_at.slice(0, 13), o1.order_lines[0].sku_id !== null], ['new', '2026-12-30T18', true], 'open order');
  eq(await get(2), null, 'already logged by hand'); eq(await get(3), null, 'KRV order stays out');
  const o4 = await get(4); eq([o4.status, o4.total_units, o4.order_lines.length, o4.order_lines.find((l: any) => l.sku === 'mystery').sku_id], ['on_hold', 52, 2, null], 'bulk order');
  const o5 = await get(5); eq([o5.status, o5.shipped_at.slice(0, 13), o5.is_international, o5.shipments[0].tracking, o5.shipments[0].carrier], ['shipped', '2026-12-31T17', true, '94900', 'usps'], 'shipped order');
  const b = await run(); eq([b.added, b.updated, b.tracking], [0, 0, 0], 'second run changes nothing');

  // shipped, then the label is voided without ShipStation touching modifyDate
  order(1, '244635', 'shipped', [it('volume136')], { shipDate: '2026-12-31' }); label(901, 1); await run(); eq((await get(1)).status, 'shipped', 'ships');
  const keep = orders.get(1).modifyDate; order(1, '244635', 'awaiting_shipment', [it('volume136')]); orders.get(1).modifyDate = keep;
  clock += 3600_000; const s = shipments.find((x) => x.shipmentId === 901); s.voided = true; s.voidDate = pt(new Date(clock).toISOString());
  const v = await run(); const o = await get(1); eq([v.voided, o.status, o.shipped_at, o.shipments.length], [1, 'new', null, 0], 'void reopens');
  // items edited; sent to KRV; cancelled
  order(1, '244635', 'awaiting_shipment', [it('volume136', 3)]); order(4, 'BULK', 'on_hold', [it('volume136')], { wh: 22 }); await run();
  const e = await get(1); eq([e.total_units, e.order_lines.length, e.order_lines[0].qty], [3, 1, 3], 'edited items'); eq((await get(4)).status, 'cancelled', 'moved away');
});

Deno.test('a 3,600-order drop, cut short, rate limited, all with one timestamp', async () => {
  clock += 600_000; const t = pt(new Date(clock).toISOString());
  for (let i = 0; i < 3600; i++) order(10_000 + i, `D${i}`, 'awaiting_shipment', [it('volume136')], { modifyDate: t });
  limitNext = true; let n = 0; let r: any;
  const real = Date.now(); do { r = await run(90_000); n++; } while (!r.complete && n < 5);
  eq([r.complete, (await db.from('orders').select('id', { count: 'exact', head: true }).like('order_number', 'D%')).count], [true, 3600], 'whole drop'); console.log('import ms', Date.now() - real);
  clock += 3600_000; const t2 = pt(new Date(clock).toISOString());
  for (let i = 0; i < 3600; i++) { order(10_000 + i, `D${i}`, 'shipped', [it('volume136')], { modifyDate: t2, shipDate: '2026-12-31' }); label(20_000 + i, 10_000 + i); }
  const t0 = Date.now(); r = await run(); console.log('ship ms', Date.now() - t0);
  eq([r.updated, r.tracking, (await db.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'shipped').like('order_number', 'D%')).count], [3600, 3600, 3600], 'drop ships');
  // no time at all: keeps its place and finishes next time
  order(77_777, 'LATE', 'awaiting_shipment', [it('volume136')]); r = await run(-1); eq(r.complete, false, 'cut short'); r = await run(); eq([r.complete, (await get(77_777)).status], [true, 'new'], 'picked up after');
  const dup = await db.from('order_lines').select('id', { count: 'exact', head: true }); console.log('lines', dup.count); eq([...methods], ['GET'], 'read-only on ShipStation');
});
