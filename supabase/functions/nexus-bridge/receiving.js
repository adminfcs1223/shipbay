// Guided receiving (Souled receiving transfer). Ported from Souled's guided.server.ts:
//   a fresh, authenticated Nexus read decides where guided pallets stand; counting goes only through the service-only trusted
//   booking function after Nexus verifies the pallet INBOUND in RECEIVING / OUTBOUND (RCV-OUT); signing and the final booking
//   declaration get their placements from a fresh read too — the browser can never assert a position.
// Registration into RCV-OUT uses ShipBay's existing zone path (wms_zone_begin → Nexus → wms_nexus_op_commit), so it keeps every
// existing safeguard: the movement switch, the floor check, the journal and its idempotency key, retry and out-of-sync handling.
import { request, ZONE } from './pallets.js';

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

/** Every pallet of one session with a fresh Nexus position. Fails closed. */
async function sessionFloor(ctx, sessionId) {
  let s; try { s = await ctx.user.rpc('rcv_session', { p_session: sessionId }); } catch (e) { return { ok: false, status: 404, message: plain(e, 'Receiving session not found.') }; }
  const pallets = s.pallets || [];
  try {
    const { asOf, at } = await observe(ctx.nx, pallets.map((p) => p.code));
    return { ok: true, asOf, session: s, pallets: pallets.map((p) => ({ ...at.get(String(p.code).toUpperCase()), spId: p.id, counted: !!p.countedAt, labelled: !!p.labelAckAt,
      held: Array.isArray(p.quarantine) && p.quarantine.length > 0 })) };
  } catch {
    return { ok: false, status: 503, message: 'Nexus could not verify where the pallets stand right now. Nothing is counted as put away.' };
  }
}

const actorOf = async (ctx) => { try { return await ctx.user.rpc('rcv_whoami', {}); } catch { return null; } };

export const receivingRoutes = [
  // Register one pallet of a session INBOUND in RCV-OUT (Souled: nexusRegisterInbound after guided_registration_target)
  { method: 'POST', match: /^\/rcv\/register$/, run: async (ctx) => {
    const sp = uuid(ctx.body.sp); if (!sp) return ctx.fail(400, 'bad_request', 'Pick the pallet.');
    let t; try { t = await ctx.user.rpc('rcv_registration_target', { p_sp: sp }); } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'ShipBay refused the request.')); }
    return request(ctx, 'wms_zone_begin', { p_psku: t.pallet, p_zone_status: 'inbound' }, { pallet: t.pallet, positions: [ZONE] });
  } },
  // Where every pallet of a session stands right now, from Nexus
  { method: 'GET', match: /^\/rcv\/floor$/, run: async (ctx) => {
    const id = uuid(ctx.query.get('session')); if (!id) return ctx.fail(400, 'bad_request', 'Which shipment?');
    const f = await sessionFloor(ctx, id);
    return f.ok ? ctx.send({ ok: true, asOf: f.asOf, pallets: f.pallets }) : ctx.fail(f.status, 'not_verified', f.message);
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
    const f = await sessionFloor(ctx, id); if (!f.ok) return ctx.fail(f.status, 'not_verified', 'Pallet locations can\'t be checked right now. Try again.');
    try {
      const r = await ctx.service.rpc('rcv_sign_completion_trusted', { p_actor: actor, p_session: id, p_key: String(ctx.body.key ?? ''), p_method: method,
        p_signature: method === 'drawn' ? String(ctx.body.signature ?? '') : null, p_note: method === 'staff_assisted' ? String(ctx.body.note ?? '') : null,
        p_placements: f.pallets.map((x) => ({ spId: x.spId, location: x.location })), p_verified_at: new Date().toISOString() });
      return ctx.send({ ok: true, ...r });
    } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'Not saved. Try again.')); }
  } },
  // Final shortages for a booking, ShipBay admin only (Souled: guidedFinalize, owner only)
  { method: 'POST', match: /^\/rcv\/finalize$/, run: async (ctx) => {
    const id = uuid(ctx.body.session); if (!id) return ctx.fail(400, 'bad_request', 'Shipment not found.');
    const actor = await actorOf(ctx); if (!actor) return ctx.fail(403, 'not_staff', 'Only a ShipBay admin can finalize this booking.');
    let s; try { s = await ctx.user.rpc('rcv_session', { p_session: id }); } catch { return ctx.fail(404, 'not_found', 'Shipment not found.'); }
    let all; try { all = await ctx.user.rpc('rcv_sessions_list', {}); } catch { return ctx.fail(409, 'refused_by_shipbay', 'Pallet progress could not be verified.'); }
    const same = (all || []).filter((x) => x.poId === s.poId).map((x) => x.id);
    const placements = [];
    for (const sid of same) { const f = await sessionFloor(ctx, sid); if (!f.ok) return ctx.fail(f.status, 'not_verified', f.message); for (const x of f.pallets) placements.push({ spId: x.spId, location: x.location }); }
    try {
      const r = await ctx.service.rpc('rcv_finalize_booking_trusted', { p_actor: actor, p_session: id, p_expected: ctx.body.expected ?? [], p_placements: placements,
        p_verified_at: new Date().toISOString(), p_note: String(ctx.body.note ?? '') });
      return ctx.send({ ok: true, result: r });
    } catch (e) { return ctx.fail(409, 'refused_by_shipbay', plain(e, 'Final discrepancies could not be recorded.')); }
  } },
];
