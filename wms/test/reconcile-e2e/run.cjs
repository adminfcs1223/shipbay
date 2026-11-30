// Pallets & Reconciliation (Souled transfer) in a real browser against a stand-in that answers with responses recorded from ShipBay's
// rcv_* functions on the isolated dev database (fixtures/dev-snapshot.json) and the WMS bridge delete routes. No database, no Nexus.
//   OUT=/tmp/reconcile-e2e VITE_NEXUS_BRIDGE=on VITE_SUPABASE_URL=http://127.0.0.1:4662 VITE_SUPABASE_KEY=stub npx vite build --config test/reconcile-e2e/vite.config.js
//   BUILD=/tmp/reconcile-e2e PORT=4662 SHOTS=/tmp/reconcile-shots node test/reconcile-e2e/run.cjs
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path'); const http = require('http');
const BUILD = process.env.BUILD; const PORT = Number(process.env.PORT || 4662); const SHOTS = process.env.SHOTS || '/tmp/reconcile-shots';
let pass = 0, fail = 0; const ok = (c, w) => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); };
fs.mkdirSync(SHOTS, { recursive: true });
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'dev-snapshot.json'), 'utf8'));
const ID = FX.ids; const calls = []; const bridgeCalls = [];
const st = { unreceived: false, deletedP2: false, shipmentDeleted: false, resolved: new Map(), history: [] };
const clone = (x) => JSON.parse(JSON.stringify(x));
function pallets() {
  const list = clone(st.unreceived ? FX.palletsAfterUnreceive : FX.pallets);
  for (const p of list) if (p.id === ID.p2 && st.deletedP2) { p.voidedAt = '2026-11-29T23:00:00Z'; p.physical = 'void'; p.status = 'void'; p.items = []; }
  return list;
}
function scope() {
  const s = clone(FX.scopePallet1);
  if (st.unreceived) for (const r of s.receipts) { r.reversedAt = '2026-11-29T22:59:00Z'; r.seq = 1; }
  return s;
}
function rpc(fn, a, send) {
  calls.push([fn, a]);
  switch (fn) {
    case 'rcv_pallets': return send(200, pallets());
    case 'rcv_history': return send(200, st.history);
    case 'rcv_shipments': return send(200, st.shipmentDeleted ? FX.shipments.map((s) => ({ ...s, status: 'cancelled', cancelReason: 'Deleted by an administrator', pallets: s.pallets.map((p) => ({ ...p, voided: true })) })) : FX.shipments);
    case 'rcv_scope_overview': return send(200, { ...scope(), scope: a.p_scope, ref: a.p_ref });
    case 'rcv_po_lines': return send(200, FX.poLines);
    case 'rcv_preview_correction': return send(200, { changed: false, blockers: [], lines: (a.p_lines || []).map(() => ({ stockDelta: 0 })) });
    case 'rcv_needs_resolution_page': return send(200, FX.needsResolution);
    case 'rcv_pending_deletes': return send(200, []);
    case 'rcv_unreceive': st.unreceived = true; st.history = clone(FX.historyAfter); return send(200, FX.unreceive);
    case 'rcv_discrepancies_list': return send(200, FX.discrepancies.map((d) => (st.resolved.has(d.id) ? { ...d, status: 'resolved', resolution: st.resolved.get(d.id), resolvedAt: '2026-11-29T23:05:00Z' } : d))
      .filter((d) => !a.p_open_only || d.status === 'open'));
    case 'rcv_resolve_discrepancy': if (String(a.p_resolution || '').trim().length < 3) return send(400, { code: '22023', message: 'Say how it was resolved' }); st.resolved.set(a.p_id, a.p_resolution); return send(200, { id: a.p_id, status: 'resolved' });
    case 'rcv_legacy_review': return send(200, FX.legacyReview);
    case 'rcv_attribution_review': return send(200, FX.attributionLegacy);
    case 'rcv_attribution_reconcile': return send(200, { state: 'recorded' });
    default: return send(404, { message: `no stand-in for ${fn}` });
  }
}
function bridge(route, body, send) {
  bridgeCalls.push([route, body]);
  if (route === '/rcv/pallet-delete/resume') return send(200, { ok: true, resumed: 0, deleted: 0 });
  if (route === '/rcv/pallet-delete/preview') return send(200, { ok: true, preview: body.pallet === ID.legacy ? FX.deletePreviewLegacy : FX.deletePreviewP2 });
  if (route === '/rcv/pallet-delete/confirm') {
    if (body.pallet !== ID.p2 || body.version !== FX.deletePreviewP2.version || !/^del-/.test(body.key)) return send(200, { ok: true, result: { state: 'blocked', message: 'unexpected request' } });
    st.deletedP2 = true; return send(200, { ok: true, result: { state: 'deleted', message: 'SB-PAL-000139 deleted. Location released: RCV-OUT.' } }); }
  if (route === '/rcv/shipment-delete/preview') return send(200, { ok: true, preview: FX.shipmentPreview });
  if (route === '/rcv/shipment-delete/confirm') {
    if (body.version !== FX.shipmentPreview.version || !/^del-[0-9a-f-]{36}$/.test(body.key)) return send(200, { ok: true, result: { state: 'blocked', message: 'unexpected request' } });
    st.shipmentDeleted = true; return send(200, { ok: true, result: { state: 'deleted', message: 'Shipment deleted. 78 units reversed; locations released.' } }); }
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
    if (p === '/rest/v1/skus') return send(200, [{ sku: 'SYN-LP-001', barcode: '000000000011', name: 'Synthetic LP, Black', image_url: null }, { sku: 'SYN-LP-002', barcode: null, name: 'Synthetic LP, Clear', image_url: null }]);
    if (p === '/rest/v1/inbound_shipments') return send(200, [{ id: ID.booking, reference: 'SYN-PO-1001', orgs: { name: 'Synthetic Records' } }, { id: '093b7cac-98a3-4b14-8e8d-284e44175b76', reference: 'SYN-PO-1003', orgs: { name: 'Synthetic Records' } }]);
    if (p.startsWith('/rest/v1/rpc/')) return rpc(p.slice(13), body, send);
    if (p.startsWith('/functions/v1/nexus-bridge')) return bridge(p.replace('/functions/v1/nexus-bridge', ''), body, send);
    if (p.startsWith('/storage/v1/')) return send(200, {});
    if (p.startsWith('/auth/v1/')) return send(200, {});
    const f = path.join(BUILD, p === '/' ? 'reconcile.html' : p); if (!f.startsWith(BUILD) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
});
(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; const missing = [];
  page.on('pageerror', (e) => errors.push(String(e))); page.on('response', (r) => { if (r.status() === 404) missing.push(new URL(r.url()).pathname); });
  let n = 0; const shot = async (name) => { await page.screenshot({ path: path.join(SHOTS, `${String(++n).padStart(2, '0')}-${name}.png`), fullPage: true }); };
  const step = async (name, fn) => { try { await fn(); await shot(name); } catch (e) { ok(false, `${name}: ${String(e.message).split('\n')[0]}`); await shot(`${name}-error`).catch(() => {}); } };
  const row = (code) => page.getByTestId(`manage-pallet-${code}`);
  await page.goto(`http://127.0.0.1:${PORT}/`); await page.waitForTimeout(1500);
  await step('open', async () => {
    for (const t of ['Active Pallets', 'Corrections', 'History']) ok(await page.getByRole('tab', { name: t }).isVisible(), `tabs: ${t}`);
    ok(await row('SB-PAL-000138').isVisible() && await row('SB-PAL-000139').isVisible(), 'active pallets: the guided pallets are listed');
    ok(await row('PSKU-000001').isVisible() && await row('PSKU-000104').isVisible() && await row('PSKU-000105').isVisible(), 'active pallets: earlier (legacy) pallets of every client are listed too');
    ok((await row('SB-PAL-000138').innerText()).includes('P-12'), 'active pallets: the Nexus position is shown');
    const cs = await row('SB-PAL-000138').evaluate((li) => { const c = getComputedStyle(li); const v = getComputedStyle(li).getPropertyValue('--color-border'); return { border: c.borderTopColor, mb: c.marginBottom, mt: c.marginTop, inScope: !!li.closest('.sb-rcv'), v, ul: li.parentElement.className }; });
    console.log('     style probe', JSON.stringify(cs));
    ok(cs.border !== 'rgb(0, 0, 0)', `visual: card borders use the theme border colour (${cs.border})`);
  });
  await step('legacy-delete-blocked', async () => {
    await row('PSKU-000001').getByRole('button', { name: 'Delete Pallet' }).click(); await page.waitForTimeout(800);
    const d = page.getByTestId('delete-dialog');
    ok((await d.innerText()).includes('not linked to a receipt on record'), 'legacy pallet: Delete is refused with the attribution blocker');
    ok(!(await d.getByRole('button', { name: /Confirm Delete/ }).count()), 'legacy pallet: no Confirm Delete button');
    await d.getByRole('button', { name: 'Review Stock Attribution' }).click(); await page.waitForTimeout(800);
  });
  await step('attribution', async () => {
    const t = await page.locator('[role=dialog]').last().innerText();
    ok(/Booking\s*SYN-PO-1001/.test(t) && /Unidentified\s*100 units/.test(t) && /Not from guided receiving/.test(t), 'stock attribution: booking evidence, 100 unidentified units, not from guided receiving');
    ok(/No pallet history or same-transaction batch on record names this stock/.test(t), 'stock attribution: proposes no link');
    await page.keyboard.press('Escape'); await page.waitForTimeout(300); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok(!bridgeCalls.some(([r]) => r === '/rcv/pallet-delete/confirm'), 'legacy pallet: nothing was sent to delete it');
  });
  await step('correct-dialog-fits', async () => {
    // found on the hosted test site 2026-11-30: at ~1040px the footer's three buttons ran off the dialog and Confirm was clipped
    await page.setViewportSize({ width: 1040, height: 900 }); await page.waitForTimeout(300);
    await row('SB-PAL-000138').getByRole('button', { name: 'Correct Pallet' }).click(); await page.waitForTimeout(900);
    const d = page.getByTestId('correct-dialog');
    const m = await d.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, btn: (() => { const b = [...el.querySelectorAll('button')].find((x) => /Confirm correction/.test(x.textContent)); if (!b) return null; const r = b.getBoundingClientRect(), o = el.getBoundingClientRect(); return { right: r.right, boxRight: o.right }; })() }));
    console.log('     correct dialog', JSON.stringify(m));
    ok(m.sw <= m.cw + 1, `correct dialog: nothing runs off the side at 1040px (scrollWidth ${m.sw} ≤ clientWidth ${m.cw})`);
    ok(!!m.btn && m.btn.right <= m.btn.boxRight + 1, 'correct dialog: Confirm correction is fully inside the dialog');
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await page.setViewportSize({ width: 1100, height: 900 }); await page.waitForTimeout(300);
  });
  await step('delete-pallet-preview', async () => {
    await row('SB-PAL-000139').getByRole('button', { name: 'Delete Pallet' }).click(); await page.waitForTimeout(800);
    const t = await page.getByTestId('delete-dialog').innerText();
    ok(/Delete SB-PAL-000139\?/.test(t) && /50 units/.test(t) && /RCV-OUT/.test(t) && /released automatically/.test(t), 'delete pallet (click 1): summary with stock reversed, location and automatic release');
  });
  await step('delete-pallet-confirm', async () => {
    await page.getByTestId('delete-dialog').getByRole('button', { name: 'Confirm Delete' }).click(); await page.waitForTimeout(1200);
    ok((await page.getByTestId('delete-dialog').innerText()).includes('SB-PAL-000139 deleted. Location released: RCV-OUT.'), 'delete pallet (click 2): deleted, location released');
    const c = bridgeCalls.find(([r]) => r === '/rcv/pallet-delete/confirm'); ok(!!c && c[1].version === FX.deletePreviewP2.version, 'delete pallet: confirmed with the preview\'s version and a request key');
    await page.getByTestId('delete-dialog').getByRole('button', { name: 'Done' }).click(); await page.waitForTimeout(800);
    ok(!(await row('SB-PAL-000139').count()), 'delete pallet: the pallet leaves Active Pallets');
  });
  await step('reverse-scope', async () => {
    await row('SB-PAL-000138').getByRole('button', { name: 'Reconcile Receipt' }).click(); await page.waitForTimeout(1000);
    ok(await page.getByText('Signed — signature kept').isVisible(), 'reconcile receipt: the signed delivery shows its signature is kept');
    await page.getByRole('checkbox', { name: 'Include in PO reversal' }).first().click(); await page.waitForTimeout(200);
    await page.getByRole('button', { name: /Reverse PO — 1 selected receipt/ }).click(); await page.waitForTimeout(600);
    const t = await page.locator('[role=dialog]').last().innerText();
    ok(/−28/.test(t) && /0 damaged and 2 missing/.test(t) && /SB-PAL-000138 at P-12/.test(t), 'reverse receipt: −28 sellable, 2 missing never in stock, pallet still on the floor at P-12');
    ok(await page.getByRole('button', { name: 'Confirm reversal' }).isDisabled(), 'reverse receipt: Confirm stays off without a reason');
  });
  await step('reverse-confirm', async () => {
    await page.locator('[role=dialog] textarea, [role=dialog] input').last().fill('counted against the wrong booking'); await page.waitForTimeout(200);
    await page.getByRole('button', { name: 'Confirm reversal' }).click(); await page.waitForTimeout(1200);
    ok(await page.getByText(/Receipt reversed\. Still physically placed: SB-PAL-000138 at P-12/).isVisible(), 'reverse receipt: done; position kept until a confirmed removal');
    const c = calls.find(([f]) => f === 'rcv_unreceive'); ok(!!c && c[1].p_scope === 'po' && c[1].p_ref === ID.booking && c[1].p_seqs[0] === 0, 'reverse receipt: sent with the receipt\'s correction sequence');
    await page.getByRole('button', { name: 'Done' }).click(); await page.waitForTimeout(500);
    await page.getByRole('button', { name: '← Back' }).click(); await page.waitForTimeout(800);
  });
  await step('history', async () => {
    await page.getByRole('tab', { name: 'History' }).click(); await page.waitForTimeout(900);
    const t = await page.getByRole('tabpanel').innerText();
    ok(/Receipt Reversed: −28 Units/.test(t) && /SB-PAL-000138/.test(t) && /Test Admin \(synthetic\)/.test(t), 'history: the reversal is listed with who did it');
    await page.getByRole('tabpanel').getByText('Details').first().click(); await page.waitForTimeout(300);
    ok(/counted against the wrong booking/.test(await page.getByRole('tabpanel').innerText()), 'history: details show the reason');
  });
  await step('delete-shipment', async () => {
    await page.getByRole('tab', { name: 'Corrections' }).click(); await page.waitForTimeout(900);
    await page.getByRole('tabpanel').getByRole('button', { name: 'Delete Shipment' }).first().click(); await page.waitForTimeout(900);
    const d = page.locator('[role=dialog]').last(); const t = await d.innerText();
    ok(/Delete Shipment\?/.test(t) && /SB-PAL-000138/.test(t) && /SB-PAL-000139/.test(t), 'delete shipment (click 1): every pallet of the shipment is listed');
    await d.getByRole('button', { name: /Confirm Delete/ }).click(); await page.waitForTimeout(1200);
    ok(/Shipment deleted/.test(await page.locator('[role=dialog]').last().innerText()), 'delete shipment (click 2): deleted');
    const c = bridgeCalls.find(([r]) => r === '/rcv/shipment-delete/confirm'); ok(!!c && c[1].session === ID.session, 'delete shipment: confirmed for this receiving session');
    await page.keyboard.press('Escape'); await page.waitForTimeout(500); await page.keyboard.press('Escape'); await page.waitForTimeout(600);
    ok(await page.getByRole('button', { name: 'Pallets & Reconciliation' }).isVisible(), 'the sheet closes to the Reconciliation page (Souled: Receiving page button)');
  });
  await step('discrepancies', async () => {
    const s = page.getByTestId('discrepancies'); await s.scrollIntoViewIfNeeded();
    const t = await s.innerText(); ok(/Missing/.test(t) && /SYN-LP-001/.test(t) && /SB-PAL-000138/.test(t) && /SYN-PO-1001/.test(t), 'discrepancies: the missing units are listed with booking, product and pallet');
    await s.getByRole('button', { name: 'Resolve' }).click(); await page.waitForTimeout(400);
    ok(await page.getByRole('button', { name: 'Save' }).isDisabled(), 'discrepancies: Save stays off without a resolution');
    await page.getByLabel('How it was resolved').fill('Supplier confirmed short shipment; credit requested'); await page.getByRole('button', { name: 'Save' }).click(); await page.waitForTimeout(1000);
    ok(/Nothing here/.test(await s.innerText()), 'discrepancies: resolved record leaves the open list');
  });
  await step('earlier-receiving', async () => {
    const s = page.getByTestId('earlier-receiving'); await s.scrollIntoViewIfNeeded(); const t = await s.innerText();
    ok(/SYN-PO-1001/.test(t) && /Partially received/.test(t) && /earlier 205/.test(t) && /guided 28/.test(t), 'earlier receiving: booking classified from evidence, earlier and guided units shown apart');
    ok(/SYN-PO-1002/.test(t) && /Received/.test(t), 'earlier receiving: a booking received before guided receiving is classified received');
  });
  ok(!calls.some(([f]) => /delete|void/.test(f) && f !== 'rcv_pending_deletes'), 'no direct database delete calls from the screen (deletes go through the bridge)');
  ok(missing.every((m) => /favicon/.test(m)), `no missing requests (${[...new Set(missing)].join(', ')})`);
  ok(errors.length === 0, `no page errors (${errors.slice(0, 3).join(' | ')})`);
  console.log(`\n${pass} passed, ${fail} failed · screenshots in ${SHOTS}`); await browser.close(); server.close(); process.exit(fail ? 1 : 0);
})();
