// Guided receiving routes (Souled transfer): a fresh Nexus read decides; the browser never asserts a position. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBridge } from '../../functions/nexus-bridge/core.js';
import { palletRoutes } from '../../functions/nexus-bridge/pallets.js';
import { receivingRoutes, observe } from '../../functions/nexus-bridge/receiving.js';

const ENV = { NEXUS_BRIDGE_MODE: 'production', SUPABASE_URL: 'https://poxlczzkpztmoiixyrth.supabase.co', NEXUS_PRODUCTION_READ_KEY: 'read', NEXUS_PRODUCTION_API_KEY: 'move', NEXUS_PALLET_MOVES: 'on' };
const SID = '11111111-1111-4111-8111-111111111111', SP1 = '22222222-2222-4222-8222-222222222222', SP2 = '33333333-3333-4333-8333-333333333333';
const ACTOR = '44444444-4444-4444-8444-444444444444';
const session = (over = {}) => ({ id: SID, poId: '55555555-5555-4555-8555-555555555555', pallets: [{ id: SP1, code: 'SB-PAL-000112', countedAt: null, labelAckAt: null }, { id: SP2, code: 'SB-PAL-000113', countedAt: '2026-11-29', labelAckAt: '2026-11-29' }], ...over });

function rig({ occupancy, sess = session(), nexusDown = false, refuse = null } = {}) {
  const calls = []; const sent = [];
  const userRpc = async (fn, args) => { calls.push(['user', fn, args]);
    if (fn === 'is_wms_staff') return true; if (fn === 'rcv_whoami') return ACTOR; if (fn === 'rcv_session') return sess; if (fn === 'rcv_floor_pallets') return [{ spId: SP1, deliveryId: SID, poId: '55555555-5555-4555-8555-555555555555', code: 'SB-PAL-000112', counted: false, labelled: false, held: false }, { spId: SP2, deliveryId: SID, poId: '55555555-5555-4555-8555-555555555555', code: 'SB-PAL-000113', counted: true, labelled: true, held: false }, { spId: 'x', deliveryId: 'other', poId: '55555555-5555-4555-8555-555555555555', code: 'SB-PAL-000200', counted: true, labelled: true, held: false }];
    if (fn === 'rcv_registration_target') { if (refuse) throw new Error(refuse); return { pallet: 'SB-PAL-000112', palletId: 'p1' }; }
    if (fn === 'wms_zone_begin') return { op: 'o1', kind: 'assign', pallet: args.p_psku, to: 'RCV-OUT', key: 'k1', by: 'Floor One', zone_status: args.p_zone_status };
    return null; };
  const svcRpc = async (fn, args) => { calls.push(['service', fn, args]); if (fn === 'wms_nexus_op_commit') return { psku: 'SB-PAL-000112', location: 'RCV-OUT' }; return { duplicate: false, fn }; };
  const fetchImpl = async (u, o) => { const path = new URL(u).pathname; sent.push({ path, method: o.method, body: o.body ? JSON.parse(o.body) : null });
    if (nexusDown) throw new Error('down');
    if (path.endsWith('/v1/map')) return new Response('{"ok":true,"warehouse":"HILLSBOROUGH"}', { status: 200 });
    if (path.endsWith('/v1/occupancy')) return new Response(JSON.stringify({ ok: true, as_of: '2026-11-29T21:00:00Z', locations: occupancy || [] }), { status: 200 });
    return new Response('{"ok":true}', { status: 200 }); };
  const bridge = makeBridge({ env: ENV, fetchImpl, db: { user: () => ({ rpc: userRpc }), service: { rpc: svcRpc } }, routes: [...palletRoutes, ...receivingRoutes] });
  const run = async (method, path, body) => { const r = await bridge(new Request(`https://x/functions/v1/nexus-bridge${path}`, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })); return { status: r.status, body: await r.json() }; };
  return { run, calls, sent };
}
const inZone = (status = 'inbound') => [{ code: 'RCV-OUT', your_pallets: ['SB-PAL-000112'], your_pallets_status: [{ pallet: 'SB-PAL-000112', zone_status: status }] }];

test('observe: ShipBay pallets with their position and, in the zone, their inbound/outbound status', async () => {
  const nx = { call: async () => ({ status: 200, body: { ok: true, locations: [...inZone('outbound'), { code: 'P-12', your_pallets: ['SB-PAL-000113'] }] } }) };
  const { at } = await observe(nx, ['sb-pal-000112', 'SB-PAL-000113', 'SB-PAL-000999']);
  assert.deepEqual(at.get('SB-PAL-000112'), { code: 'SB-PAL-000112', location: 'RCV-OUT', zoneStatus: 'outbound' });
  assert.deepEqual(at.get('SB-PAL-000113'), { code: 'SB-PAL-000113', location: 'P-12', zoneStatus: null });
  assert.deepEqual(at.get('SB-PAL-000999'), { code: 'SB-PAL-000999', location: null, zoneStatus: null });
  await assert.rejects(observe({ call: async () => ({ status: 0, body: { ok: false } }) }, ['x']));
});

test('register: ShipBay checks the session first, then the existing zone path sends INBOUND to Nexus and records the answer', async () => {
  const r = rig(); const res = await r.run('POST', '/rcv/register', { sp: SP1 });
  assert.equal(res.status, 200); assert.equal(res.body.ok, true);
  const post = r.sent.find((s) => s.method === 'POST'); assert.equal(post.path.endsWith('/v1/pallets/assign'), true);
  assert.deepEqual(post.body, { pallet: 'SB-PAL-000112', to: 'RCV-OUT', zone_status: 'inbound', confirmed_by: 'Floor One' });
  assert.ok(r.calls.some(([, fn]) => fn === 'wms_nexus_op_commit'));
  const no = rig({ refuse: 'Confirm the pallets are in RECEIVING / OUTBOUND first' }); const nr = await no.run('POST', '/rcv/register', { sp: SP1 });
  assert.equal(nr.status, 409); assert.match(nr.body.message, /Confirm the pallets/); assert.equal(no.sent.length, 0, 'nothing sent to Nexus');
});

test('book: counted only after a fresh Nexus read shows the pallet INBOUND in RCV-OUT; the trusted function gets the verified zone', async () => {
  const ok = rig({ occupancy: inZone('inbound') });
  const res = await ok.run('POST', '/rcv/book', { session: SID, sp: SP1, lines: [{ lineId: 'l1', loose: 5 }], wrong: [], note: '', date: '2026-11-29' });
  assert.equal(res.status, 200);
  const t = ok.calls.find(([, fn]) => fn === 'rcv_book_pallet_trusted'); assert.equal(t[0], 'service');
  assert.equal(t[2].p_actor, ACTOR); assert.equal(t[2].p_verified_zone, 'RCV-OUT:inbound');
  for (const [occ, words] of [[inZone('outbound'), /RCV-OUT \(outbound\), not INBOUND/], [[{ code: 'P-12', your_pallets: ['SB-PAL-000112'] }], /at P-12, not INBOUND/], [[], /unregistered, not INBOUND/]]) {
    const r = rig({ occupancy: occ }); const x = await r.run('POST', '/rcv/book', { session: SID, sp: SP1, lines: [], date: '2026-11-29' });
    assert.equal(x.status, 409); assert.match(x.body.message, words); assert.match(x.body.message, /Nothing was saved/);
    assert.ok(!r.calls.some(([, fn]) => fn === 'rcv_book_pallet_trusted'));
  }
  const down = rig({ nexusDown: true }); const d = await down.run('POST', '/rcv/book', { session: SID, sp: SP1, lines: [], date: '2026-11-29' });
  assert.equal(d.status, 503); assert.match(d.body.message, /could not verify/); assert.ok(!down.calls.some(([, fn]) => fn === 'rcv_book_pallet_trusted'));
  // an already counted pallet goes through without a read (the database answers duplicate)
  const dup = rig({ nexusDown: true }); const dd = await dup.run('POST', '/rcv/book', { session: SID, sp: SP2, lines: [], date: '2026-11-29' });
  assert.equal(dd.status, 200); assert.equal(dup.calls.find(([, fn]) => fn === 'rcv_book_pallet_trusted')[2].p_verified_zone, null);
});

test('sign and finalize: placements come only from the fresh read; Nexus down means nothing is signed', async () => {
  const r = rig({ occupancy: [{ code: 'P-05', your_pallets: ['SB-PAL-000112'] }, { code: 'STG-01', your_pallets: ['SB-PAL-000113'] }] });
  const s = await r.run('POST', '/rcv/sign', { session: SID, key: 'sign-key-123', method: 'drawn', signature: 'M1 1 L2 2', placements: [{ spId: SP1, location: 'P-01' }] });
  assert.equal(s.status, 200);
  const sc = r.calls.find(([, fn]) => fn === 'rcv_sign_completion_trusted');
  assert.deepEqual(sc[2].p_placements, [{ spId: SP1, location: 'P-05' }, { spId: SP2, location: 'STG-01' }], 'the browser\'s placements are ignored');
  assert.equal(sc[2].p_note, null); assert.equal(sc[2].p_signature, 'M1 1 L2 2');
  const down = rig({ nexusDown: true }); const sd = await down.run('POST', '/rcv/sign', { session: SID, key: 'sign-key-123', method: 'drawn', signature: 'M1 1 L2 2' });
  assert.equal(sd.status, 503); assert.ok(!down.calls.some(([, fn]) => fn === 'rcv_sign_completion_trusted'));
  const f = await r.run('POST', '/rcv/finalize', { session: SID, expected: [], note: 'supplier closed the order' });
  assert.equal(f.status, 200); assert.equal(r.calls.find(([, fn]) => fn === 'rcv_finalize_booking_trusted')[2].p_placements.length, 3, 'finalize checks every session of the booking');
  const fl = await r.run('POST', '/rcv/floor', { poIds: ['55555555-5555-4555-8555-555555555555'] });
  assert.equal(fl.body.ok, true); assert.deepEqual(fl.body.pallets.map((p) => p.location), ['P-05', 'STG-01', null]);
  const bad = await r.run('POST', '/rcv/floor', { poIds: ['not-a-uuid'] }); assert.equal(bad.status, 400);
  const dn = rig({ nexusDown: true }); const fd = await dn.run('POST', '/rcv/floor', { poIds: null }); assert.equal(fd.body.ok, false); assert.match(fd.body.message, /Nothing is counted as put away/);
});

test('body size: receiving routes take a drawn signature; every other route keeps the 4 KB limit', async () => {
  const r = rig({ occupancy: [] });
  const big = 'M1 1 ' + 'L2 2 '.repeat(20000);
  const s = await r.run('POST', '/rcv/sign', { session: SID, key: 'sign-key-123', method: 'drawn', signature: big });
  assert.notEqual(s.body.error, 'bad_request');
  const p = await r.run('POST', '/putaway', { psku: 'SB-PAL-000112', location: 'P-01', pad: 'x'.repeat(5000) });
  assert.equal(p.status, 400); assert.match(p.body.message, /too large/);
});
