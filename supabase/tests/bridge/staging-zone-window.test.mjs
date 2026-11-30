// Staging movement window and the shared Receiving / Outbound zone (RCV-OUT).
// Found on the hosted test site 2026-11-30: guided receiving registers each pallet INBOUND in RCV-OUT, but the staging window
// could not name RCV-OUT (only P-nn / STG-nn were readable), so every registration stopped before Nexus with 503 and stayed
// waiting. The fix lets RCV-OUT be listed by name; it is still covered only when listed. Nothing else about the window changes.
import test from 'node:test'; import assert from 'node:assert/strict';
import { moveAuthorization, readMoveWindow } from '../../functions/nexus-bridge/core.js';

const T = Date.parse('2026-11-30T00:40:00Z'); const now = () => T; const at = (min) => new Date(T + min * 60000).toISOString();
const env = (extra) => ({ NEXUS_BRIDGE_MODE: 'staging', NEXUS_PALLET_MOVES: 'on', NEXUS_MOVES_UNTIL: at(30), ...extra });

test('RCV-OUT listed by name: a registration into the zone is covered (early check and the check before the request)', () => {
  const e = env({ NEXUS_MOVES_POSITIONS: 'RCV-OUT,P-50' });
  assert.equal(readMoveWindow(e).problem, null);
  assert.equal(moveAuthorization(e, now, { pallet: 'SB-PAL-000145', positions: ['RCV-OUT'], floorCodesOnly: true }), null);
  assert.equal(moveAuthorization(e, now, { pallet: 'SB-PAL-000145', positions: ['RCV-OUT', null] }), null);
  assert.equal(moveAuthorization(e, now, { pallet: 'SB-PAL-000145', positions: ['P-50', 'RCV-OUT'] }), null);   // put-away out of the zone
});

test('RCV-OUT not listed: still refused before Nexus, exactly as before', () => {
  const r = moveAuthorization(env({ NEXUS_MOVES_POSITIONS: 'P-50' }), now, { pallet: 'SB-PAL-000145', positions: ['RCV-OUT'] });
  assert.equal(r.status, 503); assert.equal(r.error, 'move_out_of_scope'); assert.match(r.message, /RCV-OUT is not covered/);
});

test('the window rules themselves are unchanged: expired, too far ahead, unknown codes, repeats', () => {
  assert.equal(moveAuthorization(env({ NEXUS_MOVES_UNTIL: at(-1), NEXUS_MOVES_POSITIONS: 'RCV-OUT' }), now, { positions: ['RCV-OUT'] }).error, 'move_window_closed');
  assert.equal(moveAuthorization(env({ NEXUS_MOVES_UNTIL: at(61), NEXUS_MOVES_POSITIONS: 'RCV-OUT' }), now, { positions: ['RCV-OUT'] }).error, 'move_not_authorized');
  for (const bad of ['RCV-IN', 'RCV-OUT,RCV-OUT', 'LOC-P-50', 'rcv out']) assert.equal(readMoveWindow(env({ NEXUS_MOVES_POSITIONS: bad })).positions, null, bad);
});

test('the optional pallet list accepts ShipBay pallet codes (SB-PAL-nnnnnn) as well as PSKU-nnnnnn, and still limits writes to them', () => {
  const e = env({ NEXUS_MOVES_POSITIONS: 'RCV-OUT', NEXUS_MOVES_PALLETS: 'SB-PAL-000145,PSKU-000001' });
  assert.equal(readMoveWindow(e).problem, null);
  assert.equal(moveAuthorization(e, now, { pallet: 'SB-PAL-000145', positions: ['RCV-OUT'] }), null);
  assert.equal(moveAuthorization(e, now, { pallet: 'SB-PAL-000146', positions: ['RCV-OUT'] }).error, 'move_out_of_scope');
  assert.equal(readMoveWindow(env({ NEXUS_MOVES_POSITIONS: 'RCV-OUT', NEXUS_MOVES_PALLETS: 'pallet 145' })).problem, 'the movement authorization pallet list is not readable');
});

test('production mode is untouched: RCV-OUT and numbered positions only, no window', () => {
  assert.equal(moveAuthorization({ NEXUS_BRIDGE_MODE: 'production' }, now, { positions: ['RCV-OUT'] }), null);
  assert.equal(moveAuthorization({ NEXUS_BRIDGE_MODE: 'production' }, now, { positions: ['DOCK-1'] }).error, 'move_out_of_scope');
});
