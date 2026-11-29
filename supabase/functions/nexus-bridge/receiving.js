// Guided receiving (Souled receiving transfer). Ported from Souled's guided.server.ts:
//   a fresh, authenticated Nexus read decides where guided pallets stand; counting goes only through the service-only trusted
//   booking function after Nexus verifies the pallet INBOUND in RECEIVING / OUTBOUND (RCV-OUT); signing and the final booking
//   declaration get their placements from a fresh read too — the browser can never assert a position.
// Registration into RCV-OUT uses ShipBay's existing zone path (wms_zone_begin → Nexus → wms_nexus_op_commit), so it keeps every
// existing safeguard: the movement switch, the floor check, the journal and its idempotency key, retry and out-of-sync handling.
import { request, ready, send, ZONE } from './pallets.js';

const uuid = (v) => (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null);
const plain = (e, fallback) => String(e?.message || fallback).replace(/^.*?ERROR:\s*/, '').slice(0, 300);

/** One fresh occupancy read for the given ShipBay pallet ids. Throws when Nexus cannot answer. */
export async function observe(nx, codes) {
  const o = await nx.call('GET', '/v1/occupancy');
  if (o.status !== 200 || !o.body || o.body.ok === false) throw new Error('nexus_no_answer');
  const at = new Map();
  const want = new Set(codes.map((c) => String(c).toUpperCase()));
  for (const l of o.body.locations || []) {
    const status = new Map((l.your_pallets_status || []).map((x) => [String(x.pallet).toUpperCase(), x.zone_status || null]));
    for (const p of l.your_pallets || []) {
      const id = String(p).toUpperCase(); if (!want.has(id)) continue;
      at.set(id, { code: id, location: l.code, zoneStatus: l.code === ZONE ? status.get(id) ?? null : null });
    }
  }
  for (const id of want) if (!at.has(id)) at.set(id, { code: id, location: null, zoneStatus: null });
  return { asOf: o.body.as_of || new Date().toISOString(), at };
}

/** Souled guidedFloor: every guided pallet (optionally of some bookings) with a fresh Nexus position. Fails closed. */
async function guidedFloor(ctx, poIds) {
  let rows; try { rows = await ctx.user.rpc('rcv_floor_pallets', { p_inbound: poIds }); } catch { return { ok: false, status: 409, message: 'Guided receiving records could not be loaded.' }; }
  try {
    const { asOf, at } = await observe(ctx.nx, (rows || []).map((p) => p.code));
    return { ok: true, asOf, pallets: (rows || []).map((p) => ({ ...at.get(String(p.code).toUpperCase()), spId: p.spId, deliveryId: p.deliveryId, poId: p.poId,
      labelled: !!p.labelled, counted: !!p.counted, held: !!p.held })) };
  } catch {
    return { ok: false, status: 503, message: 'Nexus could not verify where the pallets stand right now. Nothing is counted as put away.' };
  }
}
const uuids = (v) => (v === null || v === undefined ? null : Array.isArray(v) && v.length <= 200 && v.every((x) => uuid(x)) ? v : undefined);

const actorOf = async (ctx) => { try { return await ctx.user.rpc('rcv_whoami', {}); } catch { return null; } };

// ---------- Pallets & Reconciliation: Souled pallet-delete.server.ts (delete pallet / shipment, journaled release) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRY_DELAYS = [1500, 4000];
/** Souled authoritative(): ShipBay's own pallet id, where Nexus has it right now; null when Nexus cannot be read (the database then refuses). */
async function authoritative(ctx, code) {
  try { const o = (await observe(ctx.nx, [code])).at.get(String(code).toUpperCase()); return { current: o ? o.location : null }; } catch { return null; }
}
/** Souled finishPalletRelease: release a deleted pallet's position through ShipBay's journaled release, then record the confirmation. */
export async function finishPalletRelease(ctx, palletId) {
  let s; try { s = await ctx.user.rpc('rcv_delete_pallet_status', { p_pallet: palletId }); } catch (e) { return { state: 'error', message: plain(e, 'The request could not be completed.') }; }
  if (s.state === 'gone' || s.state === 'deleted') return { state: 'deleted', message: 'Pallet deleted.' };
  if (s.state !== 'release_pending') return { state: 'error', message: 'This pallet has not been deleted.' };
  const pending = (message, retryable = false) => ({ state: 'release_pending', location: s.nexusLocation ?? null, message, ...(retryable ? { retryable } : {}) });
  const confirm = async () => {
    try { await ctx.user.rpc('rcv_confirm_release', { p_pallet: palletId, p_key: `del-release:${palletId}` }); }
    catch (e) { return pending(plain(e, 'Nexus has not confirmed the release yet.')); }
    return { state: 'deleted', message: `${s.code ?? 'Pallet'} deleted. Location released${s.nexusLocation ? `: ${s.nexusLocation}` : ''}.` };
  };
  let st; try { st = await ctx.user.rpc('rcv_release_state', { p_pallet: palletId }); } catch { return pending('The floor status could not be read.', true); }
  const look = await authoritative(ctx, s.code); if (!look) return pending('Nexus could not be reached. The release will be retried.', true);
  const op = st && st.op ? st.op : null;
  if (op && op.kind === 'release' && op.state === 'done' && look.current === null && !st.location) return confirm();
  if (op && ['pending', 'out_of_sync'].includes(op.state) && op.kind !== 'release') return pending('Another floor movement for this pallet must be settled on the warehouse map first.');
  if (op && op.state === 'out_of_sync') return pending('The floor release needs a warehouse review before it can finish.');
  if (look.current === null) return pending('Nexus no longer shows this pallet on the floor, but no release was recorded. Ask the warehouse lead to review it.');
  const stop = await ready(ctx, { pallet: s.code, positions: [look.current] });
  if (stop) return pending('The release could not be sent to Nexus right now.', true);
  let begun; try { begun = await ctx.user.rpc('wms_release_begin', { p_psku: s.code, p_location: look.current, p_reason: 'emptied_and_removed', p_confirmed: true }); }
  catch (e) { return pending(plain(e, 'ShipBay refused the release.')); }
  const r = await send(ctx, begun);
  if (r.body.ok) return confirm();
  if (r.body.pending || r.status === 503) return pending("Nexus hasn't confirmed the release yet. It will be retried with the same request.", true);
  return pending('Nexus refused the release. The pallet stays listed until its location is cleared.');
}
async function releaseWithRetry(ctx, palletId) {
  let f = await finishPalletRelease(ctx, palletId);
  for (const ms of RETRY_DELAYS) { if (f.state !== 'release_pending' || !f.retryable) break; await sleep(ctx.retryDelay ?? ms); f = await finishPalletRelease(ctx, palletId); }
  return f;
}
async function shipmentNexus(ctx, sessionId) {
  let list; try { list = await ctx.user.rpc('rcv_shipments', {}); } catch { return null; }
  const sh = (list || []).find((x) => x.id === sessionId); if (!sh) return null;
  const live = sh.pallets.filter((p) => !p.voided);
  try { const { at } = await observe(ctx.nx, live.map((p) => p.code)); return Object.fromEntries(live.map((p) => [p.id, at.get(String(p.code).toUpperCase())?.location ?? null])); } catch { return null; }
}
const blockedOrChanged = (e) => { const m = plain(e, 'The request could not be completed.'); return /changed since|Review it again/i.test(m) ? { state: 'changed', message: m } : { state: 'blocked', message: m }; };


// ---------- Place step: Souled's focused placement (live-pallets.tsx guided branch + nexus.functions nexusPlace) ----------
const PLACED = /^(P-(0[1-9]|[1-5][0-9]|6[0-6])|STG-0[12])$/;
/** Souled movementDestinations (lib/nexus/production-map.ts), from one fresh map + occupancy read: open, empty numbered positions
 *  with free room, open empty staging spots, and the shared zone first when open. The dock is never a destination. */
export function destinationsOf(map, occupancy) {
  const kinds = new Map((map.positions || []).map((p) => [p.code, p.kind]));
  const drawn = (map.positions || []).filter((p) => p.x !== null && p.x !== undefined).map((p) => p.code);
  const open = new Set((occupancy.locations || []).filter((l) => {
    if (l.status !== 'open' || l.used !== 0) return false;
    const k = kinds.get(l.code);
    if (k === 'staging') return l.capacity === null && l.free === null;
    return k === 'pallet' && l.free !== null && l.free > 0;
  }).map((l) => l.code));
  const codes = drawn.filter((c) => open.has(c));
  if ((occupancy.locations || []).some((l) => l.code === ZONE && l.status === 'open')) codes.unshift(ZONE);
  return codes;
}
// ShipBay's journal states in Souled's words: pending = sent or not sent, no answer (Confirm Placement re-sends the same key);
// out_of_sync = Nexus holds it and ShipBay could not record it (needs a manager).
const opState = (s) => (s === 'pending' ? 'uncertain' : s === 'out_of_sync' ? 'review' : s);
const outcome = (r) => (r.body.ok ? { state: 'applied' } : r.body.error === 'out_of_sync' ? { state: 'review' }
  : r.body.pending || r.body.waiting ? { state: 'uncertain' } : { state: 'refused', code: r.body.error || 'refused' });
async function placeStatus(ctx, code) {
  let rows; try { rows = await ctx.user.rpc('rcv_floor_pallets', { p_inbound: null }); } catch { return { ok: false, message: 'Guided receiving records could not be loaded.' }; }
  const guidedRow = (rows || []).find((p) => String(p.code).toUpperCase() === code);
  const [m, o] = await Promise.all([ctx.nx.call('GET', '/v1/map'), ctx.nx.call('GET', '/v1/occupancy')]);
  if (m.status !== 200 || o.status !== 200 || !m.body || !o.body || m.body.ok === false || o.body.ok === false) return { ok: false, message: 'Nexus could not be checked. Nothing was changed.' };
  let current = null, zoneStatus = null;
  for (const l of o.body.locations || []) {
    if (!(l.your_pallets || []).some((x) => String(x).toUpperCase() === code)) continue;
    current = l.code; if (l.code === ZONE) zoneStatus = ((l.your_pallets_status || []).find((x) => String(x.pallet).toUpperCase() === code) || {}).zone_status || null;
  }
  let open = []; try { open = (await ctx.user.rpc('wms_nexus_ops_open', {})) || []; } catch { /* no journal access: no outstanding request shown */ }
  const op = open.filter((x) => String(x.pallet).toUpperCase() === code).pop() || null;
  return { ok: true, state: 'status', current, currentZoneStatus: zoneStatus, destinations: destinationsOf(m.body, o.body), legacy: !guidedRow,
    operation: op ? { id: op.op, state: opState(op.state), to: op.to || null, action: op.kind } : null };
}

export const receivingRoutes = [
  // Souled productionWarehouseMap: the Nexus map and occupancy, read fresh with ShipBay's key; parsed in the browser by Souled's pinned parser.
  { method: 'GET', match: /^\/rcv\/map$/, run: async (ctx) => {
    const [m, o] = await Promise.all([ctx.nx.call('GET', '/v1/map'), ctx.nx.call('GET', '/v1/occupancy')]);
    if (m.status !== 200 || o.status !== 200) return ctx.fail(m.status === 0 || o.status === 0 ? 503 : 502, 'nexus_no_answer', 'Current Nexus occupancy is unavailable. Refresh the map to try again.');
    return ctx.send({ ok: true, floor: { warehouse: ctx.cfg.floor, test: ctx.cfg.mode !== 'production' }, map: m.body, occupancy: o.body });
  } },
  // Souled nexusPlace for the guided Place step: status | submit (RCV-OUT → numbered or staging position) | retry of the outstanding request.
  // ShipBay's journaled move underneath (wms_move_begin → Nexus → wms_nexus_op_commit); the journal's guided gate decides what may move.
  { method: 'POST', match: /^\/rcv\/place$/, run: async (ctx) => {
    const code = String(ctx.body.pallet || '').trim().toUpperCase(); if (!/^[A-Z0-9._:-]{1,64}$/.test(code)) return ctx.fail(400, 'bad_request', 'Scan the pallet label.');
    const mode = ctx.body.mode;
    if (mode === 'status') return ctx.send({ ok: true, result: await placeStatus(ctx, code) });
    if (mode === 'submit') {
      const to = String(ctx.body.to || '').trim().toUpperCase(); if (!PLACED.test(to)) return ctx.fail(400, 'bad_request', 'Choose an open numbered position (P-01 to P-66) or staging spot.');
      const stop = await ready(ctx, { pallet: code, positions: [to] }); if (stop) return stop;
      let op; try { op = await ctx.user.rpc('wms_move_begin', { p_psku: code, p_location: to }); }
      catch (e) { return ctx.send({ ok: true, result: { ok: true, state: 'operation', operation: { state: 'refused', code: 'refused_by_shipbay', message: plain(e, 'ShipBay refused the request.') } } }); }
      return ctx.send({ ok: true, result: { ok: true, state: 'operation', operation: outcome(await send(ctx, op)) } });
    }
    if (mode === 'retry') {
      const id = uuid(ctx.body.requestId); if (!id) return ctx.fail(400, 'bad_request', 'No request to confirm.');
      let open = []; try { open = (await ctx.user.rpc('wms_nexus_ops_open', {})) || []; } catch { /* below */ }
      const mine = open.find((x) => x.op === id && String(x.pallet).toUpperCase() === code);
      if (!mine) return ctx.send({ ok: true, result: { ok: true, state: 'operation', operation: { state: 'refused', code: 'not_outstanding' } } });
      if (mine.state === 'out_of_sync') return ctx.send({ ok: true, result: { ok: true, state: 'operation', operation: { state: 'review' } } });
      const stop = await ready(ctx, { pallet: code, positions: [mine.to, mine.from] }); if (stop) return stop;
      const op = ((await ctx.service.rpc('wms_nexus_ops_pending', {})) || []).find((x) => x.op === id);
      if (!op) return ctx.send({ ok: true, result: { ok: true, state: 'operation', operation: { state: 'refused', code: 'not_outstanding' } } });
      return ctx.send({ ok: true, result: { ok: true, state: 'operation', operation: outcome(await send(ctx, op)) } });
    }
    return ctx.fail(400, 'bad_request', 'Unknown placement request.');
  } },
  { method: 'POST', match: /^\/rcv\/pallet-delete\/preview$/, run: async (ctx) => {
    const id = uuid(ctx.body.pallet); if (!id) return ctx.fail(400, 'bad_request', 'Choose a pallet.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Only the owner can delete pallets.');
    let s; try { s = await ctx.user.rpc('rcv_delete_pallet_status', { p_pallet: id }); } catch (e) { return ctx.fail(403, 'not_owner', plain(e, 'Only the owner can delete pallets.')); }
    try { return ctx.send({ ok: true, preview: await ctx.service.rpc('rcv_delete_pallet_preview_trusted', { p_actor: actor, p_pallet: id, p_nexus: s.code ? await authoritative(ctx, s.code) : null }) }); }
    catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'The preview could not be prepared.')); }
  } },
  { method: 'POST', match: /^\/rcv\/pallet-delete\/confirm$/, run: async (ctx) => {
    const id = uuid(ctx.body.pallet); if (!id) return ctx.fail(400, 'bad_request', 'Choose a pallet.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Only the owner can delete pallets.');
    if (ctx.body.alreadyPending !== true) {
      let s; try { s = await ctx.user.rpc('rcv_delete_pallet_status', { p_pallet: id }); } catch (e) { return ctx.send({ ok: true, result: { state: 'blocked', message: plain(e, 'Only the owner can delete pallets.') } }); }
      try {
        const r = await ctx.service.rpc('rcv_delete_pallet_trusted', { p_actor: actor, p_pallet: id, p_version: String(ctx.body.version ?? ''), p_key: String(ctx.body.key ?? ''), p_nexus: s.code ? await authoritative(ctx, s.code) : null });
        if (r.state === 'deleted') return ctx.send({ ok: true, result: { state: 'deleted', message: 'Pallet deleted.' } });
      } catch (e) { return ctx.send({ ok: true, result: blockedOrChanged(e) }); }
    }
    return ctx.send({ ok: true, result: await releaseWithRetry(ctx, id) });
  } },
  { method: 'POST', match: /^\/rcv\/pallet-delete\/finish$/, run: async (ctx) => {
    const id = uuid(ctx.body.pallet); if (!id) return ctx.fail(400, 'bad_request', 'Choose a pallet.');
    return ctx.send({ ok: true, result: await finishPalletRelease(ctx, id) });
  } },
  { method: 'POST', match: /^\/rcv\/pallet-delete\/resume$/, run: async (ctx) => {
    let list; try { list = await ctx.user.rpc('rcv_pending_deletes', {}); } catch { return ctx.send({ ok: true, resumed: 0, deleted: 0 }); }
    const ids = (list || []).map((x) => x.palletId).slice(0, 10); let deleted = 0;
    for (const id of ids) { try { if ((await finishPalletRelease(ctx, id)).state === 'deleted') deleted++; } catch { /* stays pending; the next open retries it */ } }
    return ctx.send({ ok: true, resumed: ids.length, deleted });
  } },
  { method: 'POST', match: /^\/rcv\/shipment-delete\/preview$/, run: async (ctx) => {
    const id = uuid(ctx.body.session); if (!id) return ctx.fail(400, 'bad_request', 'Shipment not found.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Only the owner can delete shipments.');
    try { return ctx.send({ ok: true, preview: await ctx.service.rpc('rcv_delete_shipment_preview_trusted', { p_actor: actor, p_session: id, p_nexus: await shipmentNexus(ctx, id) }) }); }
    catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'The preview could not be prepared.')); }
  } },
  { method: 'POST', match: /^\/rcv\/shipment-delete\/confirm$/, run: async (ctx) => {
    const id = uuid(ctx.body.session); if (!id) return ctx.fail(400, 'bad_request', 'Shipment not found.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Only the owner can delete shipments.');
    let res; try { res = await ctx.service.rpc('rcv_delete_shipment_trusted', { p_actor: actor, p_session: id, p_version: String(ctx.body.version ?? ''), p_key: String(ctx.body.key ?? ''), p_nexus: await shipmentNexus(ctx, id) }); }
    catch (e) { return ctx.send({ ok: true, result: blockedOrChanged(e) }); }
    const rev = res.unitsReversed ? ` ${res.unitsReversed} units reversed.` : '';
    if (res.state === 'deleted') return ctx.send({ ok: true, result: { state: 'deleted', message: `Shipment deleted.${rev}` } });
    const pending = [];
    for (const pid of res.palletIds || []) {
      let f; try { f = await releaseWithRetry(ctx, pid); } catch { f = { state: 'release_pending', message: 'The floor release could not be completed right now.' }; }
      if (f.state !== 'deleted') pending.push({ palletId: pid, message: f.message });
    }
    if (!pending.length) return ctx.send({ ok: true, result: { state: 'deleted', message: `Shipment deleted. Every floor location was released.${rev}` } });
    return ctx.send({ ok: true, result: { state: 'release_pending', location: null, pending,
      message: `Shipment cancelled and stock reversed.${rev} ${pending.length} pallet location${pending.length === 1 ? ' is' : 's are'} still waiting for Nexus; ${pending.length === 1 ? 'it' : 'they'} will be retried.` } });
  } },
  // Register one pallet of a session INBOUND in RCV-OUT (Souled: nexusRegisterInbound after guided_registration_target)
  { method: 'POST', match: /^\/rcv\/register$/, run: async (ctx) => {
    const sp = uuid(ctx.body.sp); if (!sp) return ctx.fail(400, 'bad_request', 'Pick the pallet.');
    let t; try { t = await ctx.user.rpc('rcv_registration_target', { p_sp: sp }); } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'ShipBay refused the request.')); }
    return request(ctx, 'wms_zone_begin', { p_psku: t.pallet, p_zone_status: 'inbound' }, { pallet: t.pallet, positions: [ZONE] });
  } },
  // Where the guided pallets stand right now, from Nexus (Souled: guidedFloorFn). The answer is ok:false, never an error page.
  { method: 'POST', match: /^\/rcv\/floor$/, run: async (ctx) => {
    const ids = uuids(ctx.body.poIds); if (ids === undefined) return ctx.fail(400, 'bad_request', 'Invalid PO list');
    const f = await guidedFloor(ctx, ids);
    return ctx.send(f.ok ? f : { ok: false, message: f.message });
  } },
  // Count one pallet (Souled: guidedBook)
  { method: 'POST', match: /^\/rcv\/book$/, run: async (ctx) => {
    const sp = uuid(ctx.body.sp); if (!sp) return ctx.fail(400, 'bad_request', 'Pallet not found in this receiving session.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Warehouse access denied.');
    let s; try { s = await ctx.user.rpc('rcv_session', { p_session: uuid(ctx.body.session) }); } catch { return ctx.fail(404, 'not_found', 'Pallet not found in this receiving session.'); }
    const p = (s.pallets || []).find((x) => x.id === sp); if (!p) return ctx.fail(404, 'not_found', 'Pallet not found in this receiving session.');
    let verified = null;
    if (!p.countedAt) {
      try {
        const o = (await observe(ctx.nx, [p.code])).at.get(String(p.code).toUpperCase());
        if (o?.location !== ZONE || o.zoneStatus !== 'inbound')
          return ctx.fail(409, 'not_verified', `Nexus shows ${p.code} ${o?.location ? `at ${o.location}${o.zoneStatus ? ` (${o.zoneStatus})` : ''}` : 'unregistered'}, not INBOUND in RECEIVING / OUTBOUND. Nothing was saved.`);
        verified = 'RCV-OUT:inbound';
      } catch { return ctx.fail(503, 'nexus_no_answer', 'Nexus could not verify this pallet in RECEIVING / OUTBOUND. Nothing was saved — try again.'); }
    }
    try {
      const r = await ctx.service.rpc('rcv_book_pallet_trusted', { p_actor: actor, p_verified_zone: verified, p_sp: sp, p_lines: ctx.body.lines ?? [], p_wrong: ctx.body.wrong ?? [],
        p_note: String(ctx.body.note ?? ''), p_receipt_date: String(ctx.body.date ?? '') });
      return ctx.send({ ok: true, session: r });
    } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'The pallet could not be saved.')); }
  } },
  // Signed completion (Souled: guidedSign)
  { method: 'POST', match: /^\/rcv\/sign$/, run: async (ctx) => {
    const id = uuid(ctx.body.session); if (!id) return ctx.fail(400, 'bad_request', 'Shipment not found.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Warehouse access denied.');
    const method = ctx.body.method === 'drawn' || ctx.body.method === 'staff_assisted' ? ctx.body.method : null; if (!method) return ctx.fail(400, 'bad_request', 'Malformed request.');
    let s; try { s = await ctx.user.rpc('rcv_session', { p_session: id }); } catch { return ctx.fail(404, 'not_found', 'Shipment not found.'); }
    const f = await guidedFloor(ctx, [s.poId]); if (!f.ok) return ctx.fail(f.status, 'not_verified', 'Pallet locations can\'t be checked right now. Try again.');
    try {
      const r = await ctx.service.rpc('rcv_sign_completion_trusted', { p_actor: actor, p_session: id, p_key: String(ctx.body.key ?? ''), p_method: method,
        p_signature: method === 'drawn' ? String(ctx.body.signature ?? '') : null, p_note: method === 'staff_assisted' ? String(ctx.body.note ?? '') : null,
        p_placements: f.pallets.filter((x) => x.deliveryId === id).map((x) => ({ spId: x.spId, location: x.location })), p_verified_at: new Date().toISOString() });
      return ctx.send({ ok: true, ...r });
    } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'Not saved. Try again.')); }
  } },
  // Final shortages for a booking, ShipBay admin only (Souled: guidedFinalize, owner only)
  { method: 'POST', match: /^\/rcv\/finalize$/, run: async (ctx) => {
    const id = uuid(ctx.body.session); if (!id) return ctx.fail(400, 'bad_request', 'Shipment not found.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Only a ShipBay admin can finalize this booking.');
    let s; try { s = await ctx.user.rpc('rcv_session', { p_session: id }); } catch { return ctx.fail(404, 'not_found', 'Shipment not found.'); }
    const f = await guidedFloor(ctx, [s.poId]); if (!f.ok) return ctx.fail(f.status, 'not_verified', f.message);
    const placements = f.pallets.map((x) => ({ spId: x.spId, location: x.location }));
    try {
      const r = await ctx.service.rpc('rcv_finalize_booking_trusted', { p_actor: actor, p_session: id, p_expected: ctx.body.expected ?? [], p_placements: placements,
        p_verified_at: new Date().toISOString(), p_note: String(ctx.body.note ?? '') });
      return ctx.send({ ok: true, result: r });
    } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'Final discrepancies could not be recorded.')); }
  } },
];
