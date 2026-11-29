// Guided receiving (Souled transfer) in a real browser against an in-memory stand-in of ShipBay's rcv_* functions and the WMS
// bridge. No database, no Nexus. The stand-in keeps the same rules as the SQL for what the screens need to show.
//   OUT=/tmp/guided-e2e VITE_NEXUS_BRIDGE=on VITE_SUPABASE_URL=http://127.0.0.1:4652 VITE_SUPABASE_KEY=stub npx vite build --config test/guided-e2e/vite.config.js
//   BUILD=/tmp/guided-e2e PORT=4652 SHOTS=/tmp/guided-shots node test/guided-e2e/run.cjs
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path'); const http = require('http');
const BUILD = process.env.BUILD; const PORT = Number(process.env.PORT || 4652); const SHOTS = process.env.SHOTS || '/tmp/guided-shots';
let pass = 0, fail = 0; const ok = (c, w) => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); };
fs.mkdirSync(SHOTS, { recursive: true });

const B = { poId: '55555555-5555-4555-8555-555555555555', poNumber: 'VM-PO-77', orgId: 'vm', client: 'Vinyl Moon', supplier: 'Pressing Plant', status: 'expected', expectedAt: '2026-11-30',
  lines: [{ lineId: '66666666-6666-4666-8666-666666666661', sku: 'VM135-BLK', name: 'VM135 Black vinyl', itemRef: 'VM135-BLK', imageUrl: null, qtyOrdered: 600, qtyReceived: 0, qtyDamaged: 0 },
          { lineId: '66666666-6666-4666-8666-666666666662', sku: 'VM135-RED', name: 'VM135 Red vinyl', itemRef: 'VM135-RED', imageUrl: null, qtyOrdered: 200, qtyReceived: 0, qtyDamaged: 0 }] };
const sessions = new Map(); let seq = 200; const calls = [];
const uid = () => '7' + Math.random().toString(16).slice(2, 9).padEnd(7, '0') + '-7777-4777-8777-' + String(Date.now()).slice(-12).padStart(12, '0');
const view = (d) => ({ id: d.id, isDemo: false, orgId: 'vm', client: B.client, poId: B.poId, poNumber: B.poNumber, supplier: B.supplier, poStatus: 'expected', parcelId: null,
  deliveredAt: d.deliveredAt, palletCount: d.pallets.length, note: d.note, zoneConfirmedAt: d.zone, pausedAt: d.paused ? '2026-11-29T21:00:00Z' : null, pausedNote: d.paused,
  cancelled: null, poExists: true, signature: d.signature, finalReceiving: null, evidence: d.evidence, uploadFolder: `vm/receiving/${d.id}`,
  lines: B.lines.map((l) => ({ ...l, asin: null, casePack: null, qtyFinalMissing: 0, supplierItemNo: null })),
  pallets: d.pallets.map((p) => ({ id: p.id, palletId: p.pid, code: p.code, position: p.position, createdAt: d.deliveredAt, status: 'open', held: false, registerRequestId: p.id,
    nexusLocation: p.loc, nexusUpdatedAt: null, movement: null, inspection: p.inspection, inspectedAt: p.inspection ? d.deliveredAt : null, counts: p.counts, quarantine: p.quarantine,
    countNote: null, countedAt: p.counts ? '2026-11-29T21:10:00Z' : null, receiptId: null, labelAckAt: p.label, photoCount: 0, items: p.items })) });
const refuse = (send, msg) => send(400, { code: 'P0001', message: msg });
function rpc(fn, a, send) {
  calls.push(fn);
  const d = a.p_session ? sessions.get(a.p_session) : null;
  switch (fn) {
    case 'rcv_open_bookings': return send(200, [B]);
    case 'rcv_sessions_list': return send(200, [...sessions.values()].map((x) => ({ id: x.id, poId: B.poId, poNumber: B.poNumber, supplier: B.supplier, deliveredAt: x.deliveredAt, palletCount: x.pallets.length,
      paused: !!x.paused, counted: x.pallets.filter((p) => p.counts).length, placed: x.pallets.filter((p) => p.label && p.loc && p.loc !== 'RCV-OUT').length, signed: !!x.signature, poExists: true, parcelId: null })));
    case 'rcv_po_closed_sessions': return send(200, { closed: 0, lastClosedAt: null });
    case 'rcv_start_arrival': {
      for (const x of sessions.values()) if (x.key === a.p_client_key) return send(200, { deliveryId: x.id, duplicate: true });
      if (!(a.p_pallet_count >= 1 && a.p_pallet_count <= 50)) return refuse(send, 'Enter how many pallets physically arrived (1–50)');
      const id = uid(); const s = { id, key: a.p_client_key, deliveredAt: '2026-11-29T21:00:00Z', note: a.p_note || '', zone: null, paused: null, evidence: [], signature: null,
        pallets: Array.from({ length: a.p_pallet_count }, (_, i) => ({ id: uid(), pid: uid(), code: `SB-PAL-000${++seq}`, position: i + 1, loc: null, inspection: null, counts: null, quarantine: null, label: null, items: [] })) };
      sessions.set(id, s); return send(200, { deliveryId: id, duplicate: false });
    }
    case 'rcv_session': return d ? send(200, view(d)) : send(404, { message: 'Receiving session not found' });
    case 'rcv_confirm_zone': d.zone = d.zone || '2026-11-29T21:01:00Z'; return send(200, view(d));
    case 'rcv_pause': d.paused = (a.p_note || '').trim() || null; return send(200, view(d));
    case 'rcv_save_delivery_inspection': for (const p of d.pallets) if (!p.inspection && !p.counts) p.inspection = { ...a.p_inspection, scope: 'delivery' }; return send(200, view(d));
    case 'rcv_ack_label': { for (const x of sessions.values()) for (const p of x.pallets) if (p.id === a.p_sp) { if (!p.counts) return refuse(send, 'Count this pallet before labelling it'); p.label = p.label || '2026-11-29T21:12:00Z'; return send(200, view(x)); } return send(404, {}); }
    case 'rcv_attach_photo': return send(200, { id: a.p_photo, lineId: a.p_line, kind: a.p_kind });
    default: return send(404, { message: `no stand-in for ${fn}` });
  }
}
const MAP = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'map-v4.json'), 'utf8'));
const placeCalls = []; const PLACE_PLAN = ['no_answer', 'location_full'];   // pallet 1: no answer, then Confirm Placement; pallet 2: spot taken, then another spot
function occupancy() {
  const now = Date.now(); const mine = (code) => [...sessions.values()].flatMap((x) => x.pallets.filter((p) => p.loc === code).map((p) => p.code));
  return { ok: true, warehouse: 'HILLSBOROUGH-TEST', test: true, occupancy_state: MAP.occupancy_state, as_of: new Date(now).toISOString(),
    locations: MAP.positions.map((q) => { const own = mine(q.code); const other = q.code === 'P-05' ? 1 : 0; const used = own.length + other;
      return { code: q.code, kind: q.kind, zone: q.zone, status: q.status, capacity: q.capacity, used, free: q.capacity === null ? null : q.capacity - used, updated_at: new Date(now - 1000).toISOString(),
        occupants: [...(own.length ? [{ company: 'SHIPBAY', pallets: own.length }] : []), ...(other ? [{ company: 'SOULED', pallets: 1 }] : [])], your_pallets: own }; }) };
}
const sessionsLabel = () => [...sessions.values()][0]?.pallets[0]?.label;
const spOf = (sp) => { for (const x of sessions.values()) for (const p of x.pallets) if (p.id === sp) return [x, p]; return [null, null]; };
function bridge(route, body, send) {
  calls.push('bridge:' + route);
  if (route === '/status') return send(200, { ok: true, connection: 'staging', pallet_moves: true, floor: 'HILLSBOROUGH' });
  if (route === '/pending') return send(200, { ok: true, open: [] });
  if (route === '/reconcile') return send(403, { ok: false, error: 'not_admin' });
  if (route === '/floor') return send(200, { ok: true, warehouse: 'HILLSBOROUGH', moves_enabled: true, layout: { grid: { cols: 5, rows: 4, top_rows: 1 }, blocks: [] }, landmarks: [],
    positions: [{ code: 'P-07', kind: 'pallet', block: 'inbound', status: 'open', capacity: 1, x: 4, y: 1 }, { code: 'P-08', kind: 'pallet', block: 'inbound', status: 'open', capacity: 1, x: 5, y: 1 }, { code: 'RCV-OUT', kind: 'zone', status: 'open' }],
    locations: ['P-07', 'P-08', 'RCV-OUT'].map((code) => { const mine = [...sessions.values()].flatMap((x) => x.pallets.filter((p) => p.loc === code).map((p) => p.code));
      return code === 'RCV-OUT' ? { code, kind: 'zone', status: 'open', occupants: [], your_pallets: mine, your_pallets_status: mine.map((pallet) => ({ pallet, zone_status: 'inbound' })) }
        : { code, kind: 'pallet', status: 'open', capacity: 1, used: mine.length, free: 1 - mine.length, occupants: mine.length ? [{ company: 'SHIPBAY', pallets: 1 }] : [], your_pallets: mine }; }) });
  // Souled's focused Place step: the pinned Nexus test-floor map (v4 fixture, byte for byte) + a synthetic occupancy built from it.
  if (route === '/rcv/map') return send(200, { ok: true, floor: { warehouse: 'HILLSBOROUGH-TEST', test: true }, map: MAP, occupancy: occupancy() });
  if (route === '/rcv/place') {
    const p = [...sessions.values()].flatMap((x) => x.pallets).find((q) => q.code === body.pallet); if (!p) return send(404, { ok: false, message: 'Pallet not found' });
    if (body.mode === 'status') return send(200, { ok: true, result: { ok: true, state: 'status', current: p.loc || null, currentZoneStatus: p.loc === 'RCV-OUT' ? 'inbound' : null,
      destinations: occupancy().locations.filter((l) => l.status === 'open' && l.used === 0 && /^(P-|STG-)/.test(l.code)).map((l) => l.code), legacy: false,
      operation: p.op ? { id: p.op.id, state: 'uncertain', to: p.op.to, action: 'move' } : null } });
    if (body.mode === 'submit') { placeCalls.push(`${p.code}>${body.to}`);
      if (PLACE_PLAN.length) { const next = PLACE_PLAN.shift();
        if (next === 'no_answer') { p.op = { id: '00000000-0000-4000-8000-0000000000a1', to: body.to }; return send(200, { ok: true, result: { ok: true, state: 'operation', operation: { state: 'uncertain' } } }); }
        return send(200, { ok: true, result: { ok: true, state: 'operation', operation: { state: 'refused', code: next } } }); }
      p.loc = body.to; return send(200, { ok: true, result: { ok: true, state: 'operation', operation: { state: 'applied' } } }); }
    if (body.mode === 'retry') { placeCalls.push(`${p.code} retry ${body.requestId}`); if (!p.op || p.op.id !== body.requestId) return send(200, { ok: true, result: { ok: true, state: 'operation', operation: { state: 'refused', code: 'not_outstanding' } } });
      p.loc = p.op.to; p.op = null; return send(200, { ok: true, result: { ok: true, state: 'operation', operation: { state: 'applied' } } }); }
  }
  if (route === '/rcv/register') { const [, p] = spOf(body.sp); p.loc = 'RCV-OUT'; return send(200, { ok: true, psku: p.code, location: 'RCV-OUT' }); }
  if (route === '/rcv/floor') return send(200, { ok: true, asOf: new Date().toISOString(), pallets: [...sessions.values()].flatMap((x) => x.pallets.map((p) => ({ code: p.code, location: p.loc,
    zoneStatus: p.loc === 'RCV-OUT' ? 'inbound' : null, spId: p.id, deliveryId: x.id, poId: B.poId, labelled: !!p.label, counted: !!p.counts, held: false }))) });
  if (route === '/rcv/book') { const [x, p] = spOf(body.sp); if (p.counts) return send(200, { ok: true, session: { ...view(x), duplicate: true } });
    if (p.loc !== 'RCV-OUT') return send(409, { ok: false, message: `Nexus shows ${p.code} unregistered, not INBOUND in RECEIVING / OUTBOUND. Nothing was saved.` });
    p.counts = body.lines.map((l) => { const nom = (l.groups || []).reduce((s, g) => s + g.cases * g.perCase, 0) + (l.loose || 0); const phys = nom - (l.missing || 0); const good = phys - (l.damaged || 0);
      const line = B.lines.find((y) => y.lineId === l.lineId); const open = line.qtyOrdered - line.qtyReceived - line.qtyDamaged; const bd = Math.min(l.damaged || 0, open); const bg = Math.min(good, open - bd);
      line.qtyReceived += bg; line.qtyDamaged += bd; return { lineId: l.lineId, groups: l.groups || [], loose: l.loose || 0, nominal: nom, counted: phys, good: bg, damaged: bd, missing: l.missing || 0, extra: good - bg + (l.damaged || 0) - bd, outstandingBefore: open, note: l.note || '' }; });
    p.quarantine = []; p.items = p.counts.filter((c) => c.good).map((c) => ({ item_ref: B.lines.find((y) => y.lineId === c.lineId).sku, quantity: c.good }));
    return send(200, { ok: true, session: { ...view(x), duplicate: false } }); }
  if (route === '/move') { for (const x of sessions.values()) for (const p of x.pallets) if (p.code === body.psku) { const from = p.loc; p.loc = body.location; return send(200, { ok: true, psku: p.code, location: body.location, from }); } return send(404, { ok: false, message: 'Pallet not found' }); }
  if (route === '/rcv/sign') { const x = sessions.get(body.session); x.signature = { signedAt: '2026-11-29T21:20:00Z', method: body.method }; return send(200, { ok: true, duplicate: false }); }
  return send(404, { ok: false, message: `no stand-in for ${route}` });
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = decodeURIComponent(u.pathname); let raw = '';
  req.on('data', (c) => { raw += c; }); req.on('end', () => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(b)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const body = raw ? JSON.parse(raw || '{}') : {};
    if (p === '/rest/v1/rpc/wms_brands') return send(200, [{ id: 'vm', name: 'Vinyl Moon' }]);
    if (p === '/rest/v1/wms_pallets') { const ids = (u.searchParams.get('psku') || '').replace(/^in\.\(|\)$/g, '').split(',').map((x) => x.replace(/"/g, ''));
      const rows = []; for (const x of sessions.values()) for (const q of x.pallets) if (ids.includes(q.code)) rows.push({ id: q.pid, psku: q.code, org_id: 'vm', status: q.loc ? 'stored' : 'open', held: false, item_name: 'VM135', units_total: null });
      return send(200, rows); }
    if (p.startsWith('/rest/v1/rpc/')) return rpc(p.slice(13), body, send);
    if (p.startsWith('/functions/v1/nexus-bridge')) return bridge(p.replace('/functions/v1/nexus-bridge', ''), body, send);
    if (p.startsWith('/storage/v1/')) return send(200, { Key: p });
    if (p.startsWith('/auth/v1/')) return send(200, {});
    const f = path.join(BUILD, p === '/' ? 'guided.html' : p); if (!f.startsWith(BUILD) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
});

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' });
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const missing = []; page.on('response', (r) => { if (r.status() === 404) missing.push(new URL(r.url()).pathname); });
  let n = 0; const shot = async (name) => page.screenshot({ path: path.join(SHOTS, `${String(++n).padStart(2, '0')}-${name}.png`) });
  const step = async (name, fn) => { try { await fn(); await page.waitForTimeout(350); await shot(name); } catch (e) { ok(false, `${name}: ${String(e.message).split('\n')[0]}`); await shot(`${name}-error`); } };
  await page.goto(`http://127.0.0.1:${PORT}/#guided`); await page.waitForTimeout(1200);
  await step('start', async () => { ok(await page.getByText('VM-PO-77').first().isVisible(), 'start: the open ShipBay booking is listed'); });
  const root = page.getByTestId('guided-receiving');
  const bg = await root.evaluate((e) => getComputedStyle(e).backgroundColor); ok(!!bg, `scoped receiving surface (${bg})`);
  await step('booking', async () => { await page.getByText('VM-PO-77').first().click(); });
  await step('arrival-filled', async () => { const box = page.locator('input[inputmode="numeric"], input[type="number"]').first(); await box.fill('2'); });
  await step('arrival-recorded', async () => { await page.getByRole('button', { name: /record arrival|start|continue/i }).first().click(); await page.waitForTimeout(800);
    ok(calls.includes('rcv_start_arrival'), 'arrival: rcv_start_arrival called'); ok([...sessions.values()][0]?.pallets.length === 2, 'arrival: 2 SB-PAL pallets'); });
  const dump = async (k) => fs.writeFileSync(path.join(SHOTS, `dom-${k}.txt`), await page.locator('body').innerText());
  await step('zone-confirmed', async () => { await page.getByRole('button', { name: 'Pallets Moved to Receiving' }).click(); await page.waitForTimeout(2500);
    ok(calls.filter((c) => c === 'bridge:/rcv/register').length === 2, 'register: both pallets registered INBOUND in RCV-OUT through the bridge'); });
  await dump('after-register');
  await step('inspect', async () => { await page.waitForTimeout(500); });
  await dump('inspect');
  await step('inspected', async () => { await page.getByRole('button', { name: 'No Damage' }).click(); await page.waitForTimeout(1200); });
  await dump('count');
  await step('counted-entry', async () => { const n = page.locator('section input').filter({ hasNot: page.locator('[type=hidden]') });
    await n.nth(0).fill('10'); await n.nth(1).fill('30'); await page.waitForTimeout(300);
    ok(/Total Units\s*300/.test(await page.locator('body').innerText()), 'count: 10 cases × 30 = 300 total units'); });
  await step('damage-question', async () => { await page.getByRole('button', { name: 'Complete Pallet' }).click(); await page.waitForTimeout(600); });
  await step('no-damage', async () => { await page.getByRole('button', { name: 'No', exact: true }).click(); await page.waitForTimeout(800); });
  await dump('after-no-damage');
  await step('saved', async () => { await page.getByRole('button', { name: 'Save Pallet' }).click(); await page.waitForTimeout(2500);
    ok(calls.includes('bridge:/rcv/book'), 'count: saved through the bridge /rcv/book'); const blk = B.lines[0]; ok(blk.qtyReceived === 300, `booking line received 300 (${blk.qtyReceived})`); });
  await dump('label');
  ok(await page.getByRole('button', { name: 'Label Attached' }).isDisabled(), 'label: Label Attached stays off until the label is opened');
  await step('print-preview', async () => { await page.getByRole('button', { name: 'Print Label' }).click(); await page.waitForTimeout(800); });
  await dump('preview');
  await step('label-opened', async () => { const pop = page.waitForEvent('popup', { timeout: 8000 }).catch(() => null);
    await page.getByRole('button', { name: /Open printable PDF/i }).first().click(); const w = await pop; await page.waitForTimeout(2500);
    ok(!!w, 'label: the printable label opens in its own window'); if (w) await w.close().catch(() => {});
    const close = page.getByRole('button', { name: /close|done/i }).first(); if (await close.isVisible().catch(() => false)) await close.click(); await page.waitForTimeout(400); });
  await step('label-attached', async () => { await page.getByRole('button', { name: 'Label Attached' }).click(); await page.waitForTimeout(1500);
    ok(!!sessionsLabel(), 'label: acknowledged after the label was opened'); });
  await dump('place');
  ok(await page.locator('[data-code="P-05"]').getAttribute('data-state') === 'souled', 'place: the focused map shows P-05 held by another company (Souled)');
  ok(await page.getByRole('button', { name: 'Place Pallet' }).isDisabled(), 'place: Place Pallet stays off until a spot is chosen');
  await step('place-target', async () => { await page.locator('[data-code="P-07"]').click(); await page.waitForTimeout(500); });
  await dump('place-target');
  await step('place-confirm-dialog', async () => { await page.getByRole('button', { name: 'Place Pallet' }).click(); await page.waitForTimeout(400);
    ok(await page.getByRole('button', { name: 'Confirm', exact: true }).isDisabled(), 'place: Confirm stays off until "Spot clear · Pallet placed" is ticked'); });
  await dump('place-dialog');
  await step('place-no-answer', async () => { await page.getByText('Spot clear · Pallet placed').click(); await page.getByRole('button', { name: 'Confirm', exact: true }).click(); await page.waitForTimeout(1500);
    ok(await page.getByText('Not confirmed yet. Leave the pallet there and tap Confirm Placement.').isVisible(), 'place: no answer from Nexus → Souled\'s "Not confirmed yet" notice'); });
  await dump('place-uncertain');
  await step('placed', async () => { await page.getByRole('button', { name: 'Confirm Placement' }).click(); await page.waitForTimeout(400);
    await page.getByText('Spot clear · Pallet placed').click(); await page.getByRole('button', { name: 'Confirm', exact: true }).click(); await page.waitForTimeout(600);
    ok(await page.getByText('Pallet Placed').isVisible().catch(() => false), 'place: success confirmation shown'); await page.waitForTimeout(2200);
    ok([...sessions.values()][0].pallets[0].loc === 'P-07' && placeCalls.some((c) => / retry /.test(c)), 'place: Confirm Placement re-sent the same request and placed RCV-OUT → P-07'); });
  await dump('after-place');
  // pallet 2: the red vinyl, 4 × 50, the same steps, placed at P-08
  await step('p2-product', async () => { await page.getByText('VM135 Red vinyl').first().click(); await page.waitForTimeout(400);
    const n = page.locator('section input'); await n.nth(0).fill('4'); await n.nth(1).fill('50'); await page.waitForTimeout(300); });
  await step('p2-saved', async () => { await page.getByRole('button', { name: 'Complete Pallet' }).click(); await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'No', exact: true }).click(); await page.waitForTimeout(600); await page.getByRole('button', { name: 'Save Pallet' }).click(); await page.waitForTimeout(2000);
    ok(B.lines[1].qtyReceived === 200, `pallet 2: red line received 200 (${B.lines[1].qtyReceived})`); });
  await step('p2-labelled', async () => { await page.getByRole('button', { name: 'Print Label' }).click(); await page.waitForTimeout(600);
    const pop = page.waitForEvent('popup', { timeout: 8000 }).catch(() => null); await page.getByRole('button', { name: /Open printable PDF/i }).first().click(); const w = await pop; await page.waitForTimeout(2500); if (w) await w.close().catch(() => {});
    const close = page.getByRole('button', { name: /close/i }).first(); if (await close.isVisible().catch(() => false)) await close.click(); await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Label Attached' }).click(); await page.waitForTimeout(1500); });
  await step('p2-taken', async () => { await page.locator('[data-code="P-08"]').click(); await page.waitForTimeout(400); await page.getByRole('button', { name: 'Place Pallet' }).click(); await page.waitForTimeout(300);
    await page.getByText('Spot clear · Pallet placed').click(); await page.getByRole('button', { name: 'Confirm', exact: true }).click(); await page.waitForTimeout(1500);
    ok(await page.getByText('That spot is taken. Choose another spot.').isVisible(), 'place: Nexus location_full → "That spot is taken. Choose another spot."'); });
  await dump('place-taken');
  await step('p2-placed', async () => { await page.locator('[data-code="P-09"]').click(); await page.waitForTimeout(400); await page.getByRole('button', { name: 'Place Pallet' }).click(); await page.waitForTimeout(300);
    await page.getByText('Spot clear · Pallet placed').click(); await page.getByRole('button', { name: 'Confirm', exact: true }).click(); await page.waitForTimeout(3200);
    ok([...sessions.values()][0].pallets[1].loc === 'P-09', 'pallet 2 placed at P-09 after choosing another spot'); });
  await dump('complete');
  ok(await page.getByRole('button', { name: 'Shipment Completed' }).isDisabled().catch(() => true), 'complete: nothing is signed without a signature');
  await step('signed-drawn', async () => { const c = page.getByRole('img', { name: 'Signature area' }); const b = await c.boundingBox();
    await page.mouse.move(b.x + 30, b.y + b.height / 2); await page.mouse.down(); for (let i = 1; i <= 20; i++) await page.mouse.move(b.x + 30 + i * 15, b.y + b.height / 2 + Math.sin(i) * 20); await page.mouse.up();
    await page.waitForTimeout(300); await page.getByRole('button', { name: 'Shipment Completed' }).click(); await page.waitForTimeout(2000);
    ok([...sessions.values()][0].signature?.method === 'drawn', 'complete: drawn signature sent through /rcv/sign'); });
  await dump('signed');
  ok(missing.every((m) => /favicon/.test(m)), `no missing requests (${[...new Set(missing)].join(', ')})`);
  ok(errors.length === 0, `no page errors (${errors.slice(0, 3).join(' | ')})`);
  console.log(`\n${pass} passed, ${fail} failed · screenshots in ${SHOTS}`); await browser.close(); server.close(); process.exit(fail ? 1 : 0);
})();
