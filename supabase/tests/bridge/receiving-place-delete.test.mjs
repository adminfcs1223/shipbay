// Guided Place step (Souled's focused placement: /rcv/map, /rcv/place) and Pallets & Reconciliation delete/release orchestration
// (Souled pallet-delete.server.ts: /rcv/pallet-delete/*). Fake Nexus, fake database; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBridge } from '../../functions/nexus-bridge/core.js';
import { palletRoutes } from '../../functions/nexus-bridge/pallets.js';
import { receivingRoutes, destinationsOf } from '../../functions/nexus-bridge/receiving.js';

const ENV = { NEXUS_BRIDGE_MODE: 'production', SUPABASE_URL: 'https://poxlczzkpztmoiixyrth.supabase.co', NEXUS_PRODUCTION_READ_KEY: 'read', NEXUS_PRODUCTION_API_KEY: 'move', NEXUS_PALLET_MOVES: 'on' };
const OP = '66666666-6666-4666-8666-666666666666', PID = '77777777-7777-4777-8777-777777777777', ACTOR = '44444444-4444-4444-8444-444444444444';
const MAP = { ok: true, warehouse: 'HILLSBOROUGH', map_version: 5, positions: [
  { code: 'P-07', kind: 'pallet', x: 1 }, { code: 'P-08', kind: 'pallet', x: 2 }, { code: 'P-09', kind: 'pallet', x: 3 }, { code: 'STG-01', kind: 'staging', x: 4 },
  { code: 'RCV-OUT', kind: 'zone', x: null }, { code: 'RCV-DOCK', kind: 'dock', x: null }] };
const loc = (code, used, extra = {}) => ({ code, status: 'open', used, capacity: code.startsWith('STG') ? null : 1, free: code.startsWith('STG') ? null : 1 - used, ...extra });
const OCC = (where = 'RCV-OUT') => ({ ok: true, as_of: '2026-11-29T21:00:00Z', locations: [
  loc('P-07', 0), loc('P-08', 1, { occupants: [{ company: 'SOULED', pallets: 1 }] }), loc('P-09', where === 'P-09' ? 1 : 0, where === 'P-09' ? { your_pallets: ['SB-PAL-000112'] } : {}), loc('STG-01', 0),
  { code: 'RCV-OUT', status: 'open', used: where === 'RCV-OUT' ? 1 : 0, capacity: null, free: null, your_pallets: where === 'RCV-OUT' ? ['SB-PAL-000112'] : [], your_pallets_status: where === 'RCV-OUT' ? [{ pallet: 'SB-PAL-000112', zone_status: 'inbound' }] : [] },
  loc('RCV-DOCK', 0)] });

function rig({ where = 'RCV-OUT', nexus = {}, open = [], guided = true, refuse = null, del = {} } = {}) {
  const calls = []; const sent = []; let at = where; const state = { deleted: false, released: false };
  const userRpc = async (fn, args) => { calls.push(['user', fn, args]);
    if (fn === 'is_wms_staff') return true;
    if (fn === 'rcv_floor_pallets') return guided ? [{ spId: 'sp', code: 'SB-PAL-000112', labelled: true, counted: true }] : [];
    if (fn === 'wms_nexus_ops_open') return open;
    if (fn === 'wms_move_begin') { if (refuse) throw new Error(`ERROR:  ${refuse}`); return { op: OP, kind: 'move', pallet: args.p_psku, from: 'RCV-OUT', to: args.p_location, key: 'k-move', by: 'Floor One' }; }
    if (fn === 'rcv_whoami') return ACTOR;
    if (fn === 'rcv_delete_pallet_status') return state.released ? { state: 'deleted' } : state.deleted ? { state: 'release_pending', code: 'SB-PAL-000112', nexusLocation: at } : { state: 'active', code: 'SB-PAL-000112' };
    if (fn === 'rcv_release_state') return { op: state.released ? { kind: 'release', state: 'done' } : null, location: state.released ? null : at };
    if (fn === 'wms_release_begin') return { op: 'rel-op', kind: 'release', pallet: args.p_psku, from: args.p_location, key: 'k-rel', by: 'Admin' };
    if (fn === 'rcv_confirm_release') { if (!state.released) throw new Error('ERROR:  Nexus has not confirmed the release yet.'); return { ok: true }; }
    return null; };
  const svcRpc = async (fn, args) => { calls.push(['service', fn, args]);
    if (fn === 'wms_nexus_ops_pending') return open.filter((o) => o.state === 'pending').map((o) => ({ op: o.op, kind: o.kind, pallet: o.pallet, to: o.to, from: o.from, key: 'k-orig', by: 'Floor One' }));
    if (fn === 'wms_nexus_op_commit') { if (args.p_op === 'rel-op') { state.released = true; at = null; } else at = 'P-07'; return { done: true }; }
    if (fn === 'rcv_delete_pallet_preview_trusted') return { units: 50, unitsReversed: 50, releaseNeeded: true, version: 'v1', nexus: args.p_nexus };
    if (fn === 'rcv_delete_pallet_trusted') { if (del.blocked) throw new Error(`ERROR:  ${del.blocked}`); if (args.p_version !== 'v1') throw new Error('ERROR:  This pallet changed since you reviewed it. Review it again.'); state.deleted = true; return { state: 'release_pending' }; }
    return null; };
  const fetchImpl = async (u, o) => { const path = new URL(u).pathname.replace(/^.*\/nexus/, ''); sent.push({ path, method: o.method, body: o.body ? JSON.parse(o.body) : null, idem: o.headers['idempotency-key'] || null });
    if (nexus.down) throw new Error('down');
    if (path === '/v1/map') return new Response(JSON.stringify(MAP), { status: 200 });
    if (path === '/v1/occupancy') return new Response(JSON.stringify(OCC(at)), { status: 200 });
    const answer = nexus[path] || [200, { ok: true }]; return new Response(JSON.stringify(answer[1]), { status: answer[0] }); };
  const bridge = makeBridge({ env: ENV, fetchImpl, db: { user: () => ({ rpc: userRpc }), service: { rpc: svcRpc } }, routes: [...palletRoutes, ...receivingRoutes] });
  const run = async (method, path, body) => { const r = await bridge(new Request(`https://x/functions/v1/nexus-bridge${path}`, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));
    return { status: r.status, body: await r.json() }; };
  return { run, calls, sent, state };
}
const posts = (r) => r.sent.filter((s) => s.method === 'POST');

test('destinations: open empty numbered positions with room, open empty staging, the zone first; never the dock or an occupied spot', () => {
  assert.deepEqual(destinationsOf(MAP, OCC('RCV-OUT')), ['RCV-OUT', 'P-07', 'P-09', 'STG-01']);
  assert.deepEqual(destinationsOf(MAP, OCC('P-09')), ['RCV-OUT', 'P-07', 'STG-01']);
});

test('map: one fresh map + occupancy read, with the floor the bridge is bound to; Nexus down → 503, nothing drawn', async () => {
  const r = rig(); const m = await r.run('GET', '/rcv/map');
  assert.equal(m.status, 200); assert.deepEqual(m.body.floor, { warehouse: 'HILLSBOROUGH', test: false }); assert.equal(m.body.map.map_version, 5); assert.equal(m.body.occupancy.locations.length, 6);
  const d = rig({ nexus: { down: true } }); const x = await d.run('GET', '/rcv/map'); assert.equal(x.status, 503);
});

test('place status: where Nexus has the pallet now, its zone status, destinations, the outstanding request in Souled words, legacy flag', async () => {
  const r = rig({ open: [{ op: OP, kind: 'move', pallet: 'SB-PAL-000112', to: 'P-07', from: 'RCV-OUT', state: 'pending' }] });
  const s = (await r.run('POST', '/rcv/place', { mode: 'status', pallet: 'sb-pal-000112' })).body.result;
  assert.equal(s.current, 'RCV-OUT'); assert.equal(s.currentZoneStatus, 'inbound'); assert.equal(s.legacy, false);
  assert.deepEqual(s.destinations, ['RCV-OUT', 'P-07', 'P-09', 'STG-01']);
  assert.deepEqual(s.operation, { id: OP, state: 'uncertain', to: 'P-07', action: 'move' });
  const review = rig({ open: [{ op: OP, kind: 'move', pallet: 'SB-PAL-000112', to: 'P-07', state: 'out_of_sync' }] });
  assert.equal((await review.run('POST', '/rcv/place', { mode: 'status', pallet: 'SB-PAL-000112' })).body.result.operation.state, 'review');
  const legacy = rig({ guided: false }); assert.equal((await legacy.run('POST', '/rcv/place', { mode: 'status', pallet: 'SB-PAL-000112' })).body.result.legacy, true);
  assert.equal(posts(r).length, 0, 'a status read sends nothing to Nexus');
});

test('place submit: ShipBay journal first, then Nexus move with the empty-position confirmation, then ShipBay records it', async () => {
  const r = rig(); const res = await r.run('POST', '/rcv/place', { mode: 'submit', pallet: 'SB-PAL-000112', to: 'P-07' });
  assert.deepEqual(res.body.result, { ok: true, state: 'operation', operation: { state: 'applied' } });
  const p = posts(r); assert.equal(p.length, 1); assert.equal(p[0].path, '/v1/pallets/move'); assert.equal(p[0].idem, 'k-move');
  assert.deepEqual(p[0].body, { pallet: 'SB-PAL-000112', to: 'P-07', from: 'RCV-OUT', confirmed_empty: true, confirmed_by: 'Floor One' });
  assert.ok(r.calls.some(([w, fn]) => w === 'service' && fn === 'wms_nexus_op_commit'));
});

test('place submit: refusals and lost answers map to Souled floor outcomes; ShipBay refusals never reach Nexus', async () => {
  const full = rig({ nexus: { '/v1/pallets/move': [409, { ok: false, error: 'location_full' }] } });
  assert.deepEqual((await full.run('POST', '/rcv/place', { mode: 'submit', pallet: 'SB-PAL-000112', to: 'P-07' })).body.result.operation, { state: 'refused', code: 'location_full' });
  assert.ok(full.calls.some(([, fn, a]) => fn === 'wms_nexus_op_note' && a.p_state === 'refused'));
  const lost = rig({ nexus: { '/v1/pallets/move': [503, { ok: false, error: 'unavailable' }] } });
  assert.equal((await lost.run('POST', '/rcv/place', { mode: 'submit', pallet: 'SB-PAL-000112', to: 'P-07' })).body.result.operation.state, 'uncertain');
  assert.ok(lost.calls.some(([, fn, a]) => fn === 'wms_nexus_op_note' && a.p_state === 'pending'));
  const gate = rig({ refuse: 'Finish inspection, counting and the label for this pallet in guided receiving before it leaves RECEIVING / OUTBOUND.' });
  const g = (await gate.run('POST', '/rcv/place', { mode: 'submit', pallet: 'SB-PAL-000112', to: 'P-07' })).body.result.operation;
  assert.equal(g.state, 'refused'); assert.match(g.message, /^Finish inspection/); assert.equal(posts(gate).length, 0);
  for (const to of ['RCV-OUT', 'RCV-DOCK', 'P-67', '']) { const x = rig(); const res = await x.run('POST', '/rcv/place', { mode: 'submit', pallet: 'SB-PAL-000112', to });
    assert.equal(res.status, 400); assert.equal(x.calls.filter(([, fn]) => fn === 'wms_move_begin').length, 0); }
});

test('place retry: Confirm Placement re-sends the outstanding request with its original key; never another pallet\'s request', async () => {
  const open = [{ op: OP, kind: 'move', pallet: 'SB-PAL-000112', to: 'P-07', from: 'RCV-OUT', state: 'pending' }];
  const r = rig({ open }); const res = await r.run('POST', '/rcv/place', { mode: 'retry', pallet: 'SB-PAL-000112', requestId: OP });
  assert.equal(res.body.result.operation.state, 'applied'); const p = posts(r); assert.equal(p.length, 1); assert.equal(p[0].idem, 'k-orig');
  assert.equal(r.calls.filter(([, fn]) => fn === 'wms_move_begin').length, 0, 'no new journal row');
  const other = rig({ open }); const o = await other.run('POST', '/rcv/place', { mode: 'retry', pallet: 'SB-PAL-000999', requestId: OP });
  assert.deepEqual(o.body.result.operation, { state: 'refused', code: 'not_outstanding' }); assert.equal(posts(other).length, 0);
  const review = rig({ open: [{ ...open[0], state: 'out_of_sync' }] }); const v = await review.run('POST', '/rcv/place', { mode: 'retry', pallet: 'SB-PAL-000112', requestId: OP });
  assert.equal(v.body.result.operation.state, 'review'); assert.equal(posts(review).length, 0);
});

test('delete pallet: preview carries the fresh Nexus position; confirm deletes, releases through the journal and records the release', async () => {
  const r = rig({ where: 'P-09' }); const pv = await r.run('POST', '/rcv/pallet-delete/preview', { pallet: PID });
  assert.equal(pv.status, 200); assert.deepEqual(pv.body.preview.nexus, { current: 'P-09' });
  const c = await r.run('POST', '/rcv/pallet-delete/confirm', { pallet: PID, version: 'v1', key: 'del-key' });
  assert.equal(c.body.result.state, 'deleted'); assert.match(c.body.result.message, /Location released: P-09/);
  const rel = posts(r).find((s) => s.path === '/v1/pallets/release'); assert.deepEqual(rel.body, { pallet: 'SB-PAL-000112', from: 'P-09' }); assert.equal(rel.idem, 'k-rel');
  assert.ok(r.calls.some(([, fn, a]) => fn === 'rcv_confirm_release' && a.p_key === `del-release:${PID}`));
});

test('delete pallet: a changed pallet or a blocker stops before anything is sent; a release Nexus refuses stays pending', async () => {
  const changed = rig(); const c = await changed.run('POST', '/rcv/pallet-delete/confirm', { pallet: PID, version: 'stale', key: 'k' });
  assert.equal(c.body.result.state, 'changed'); assert.equal(posts(changed).length, 0);
  const blocked = rig({ del: { blocked: 'Cannot Delete — 100 units on this pallet are not linked to a receipt on record. Review Stock Attribution.' } });
  const b = await blocked.run('POST', '/rcv/pallet-delete/confirm', { pallet: PID, version: 'v1', key: 'k' });
  assert.equal(b.body.result.state, 'blocked'); assert.match(b.body.result.message, /not linked to a receipt/); assert.equal(posts(blocked).length, 0);
  const refused = rig({ where: 'P-09', nexus: { '/v1/pallets/release': [409, { ok: false, error: 'not_at_location' }] } });
  const x = await refused.run('POST', '/rcv/pallet-delete/confirm', { pallet: PID, version: 'v1', key: 'k' });
  assert.equal(x.body.result.state, 'release_pending'); assert.match(x.body.result.message, /refused the release/);
  assert.ok(!refused.calls.some(([, fn]) => fn === 'rcv_confirm_release'), 'no release recorded without Nexus');
});

test('delete pallet: Nexus unreadable at preview → the database gets no position (it refuses); bad ids are refused', async () => {
  const down = rig({ nexus: { down: true } }); const pv = await down.run('POST', '/rcv/pallet-delete/preview', { pallet: PID });
  assert.equal(down.calls.find(([, fn]) => fn === 'rcv_delete_pallet_preview_trusted')[2].p_nexus, null);
  const bad = rig(); assert.equal((await bad.run('POST', '/rcv/pallet-delete/confirm', { pallet: 'x' })).status, 400);
  assert.equal(pv.status, 200);
});
