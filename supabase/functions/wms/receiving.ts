// Guided receiving (Derek, 2026-12-22): type, damage, SKUs, units per carton, labels, count, put away. The count is kept here;
// stock and the delivery's received count change in ShipHero when cartons are put on a location. When the last one is put away
// the receival is complete: the client and Derek are emailed, the charge is logged, the delivery is closed when it is all in,
// and the dashboard is updated. Each finishing step runs once and can be tried again on its own.
// Actions: rcv_list, rcv_start, rcv_get, rcv_save, rcv_label, rcv_teach, rcv_scan, rcv_drop, rcv_counted, rcv_recount, rcv_put, rcv_finish, rcv_cancel
export type Kit = {
  admin: any; who: any; a: { id: string; name: string; org_id: string | null; test: boolean }; b: any; warehouse: string;
  sh: (q: string, v?: Record<string, unknown>, soft?: boolean) => Promise<any>; product: (a: string, s: string) => Promise<any>; poGet: (id: string) => Promise<any>; poBump: (id: string, sku: string, n: number) => Promise<any>;
  invChange: (op: 'inventory_add' | 'inventory_remove', a: string, sku: string, n: number, loc: string, why: string) => Promise<number>;
  run: (who: any, key: string | undefined, row: Record<string, unknown>, work: () => Promise<Record<string, unknown>>) => Promise<any>;
  posInt: (v: unknown, what?: string) => number; norm: (s: unknown) => string; stop: (m: string, x?: Record<string, unknown>) => Error; secret: (k: string) => Promise<string>; canProducts: boolean;
};
type Line = { sku: string; name: string; expected: number; already: number; units: number | null; on: boolean; image?: string | null };
type Rate = { pallet: number; extraSku: number; carton: number; cartonMin: number; ask?: boolean };
// From each client's own agreement (claude/client-rates-momiji-steel-horse-2026-12-22.md); anyone else is Rate Card v3.
const RATES: Record<string, Rate> = {
  [btoa('Account:103289')]: { pallet: 5, extraSku: 0, carton: 2.5, cartonMin: 10 },
  [btoa('Account:103107')]: { pallet: 10, extraSku: 5, carton: 0, cartonMin: 0 },              // Momiji: no per-carton fee in her agreement
  [btoa('Account:103286')]: { pallet: 10, extraSku: 5, carton: 2.5, cartonMin: 10, ask: true }, // Steel Horse: first receiving may be free, so off until ticked
  default: { pallet: 10, extraSku: 0, carton: 2.5, cartonMin: 10 },
};
const rateOf = (id: string) => RATES[id] || RATES.default;
// What came in: any mix of one-product pallets, mixed pallets and loose cartons. Every carton is counted under one of them.
type Came = { pallets: number; mixed_pallets: number; loose: boolean };
const sources = (r: Came) => [r.pallets > 0 && 'pallet', r.mixed_pallets > 0 && 'mixed', r.loose && 'loose'].filter(Boolean) as string[];
export function chargesFor(account: string, r: Came, cs: { sku: string; source: string }[]) {
  const x = rateOf(account); const out: { name: string; units: number; rate: number }[] = [];
  const all = r.pallets + r.mixed_pallets; if (all) out.push({ name: 'Receiving per pallet', units: all, rate: x.pallet });
  const extra = Math.max(0, new Set(cs.filter((c) => c.source === 'mixed').map((c) => c.sku.toLowerCase())).size - r.mixed_pallets); if (x.extraSku && r.mixed_pallets && extra) out.push({ name: 'Receiving, additional SKU', units: extra, rate: x.extraSku });
  const loose = cs.filter((c) => c.source === 'loose').length;
  if (x.carton && loose) { const other = out.reduce((t, c) => t + c.units * c.rate, 0); const mine = loose * x.carton; out.push(other + mine < x.cartonMin ? { name: 'Receiving per carton (shipment minimum)', units: 1, rate: x.cartonMin - other } : { name: 'Receiving per carton', units: loose, rate: x.carton }); }
  return out;
}

export async function receiving(k: Kit): Promise<Record<string, unknown>> {
  const { admin, who, a, b, norm, stop } = k;
  const row = async (id = b.id) => { const { data } = await admin.from('wms_receivals').select('*').eq('id', id).eq('account', a.id).maybeSingle(); if (!data) throw stop('That receival is gone. Go back to the list.'); return data; };
  const cartonsOf = async (id: string) => { const all: any[] = []; for (let i = 0; i < 20; i++) { const { data, error } = await admin.from('wms_receival_cartons').select('*').eq('receival_id', id).order('id').range(i * 1000, i * 1000 + 999); if (error) throw stop(error.message); all.push(...(data || [])); if ((data || []).length < 1000) break; } return all; };
  const view = (r: any, cs: any[]) => ({ id: r.id, po_id: r.po_id, number: r.po_number, pallets: r.pallets, mixed_pallets: r.mixed_pallets, loose: r.loose, sources: sources(r), note: r.note, damaged: r.damaged, damage_note: r.damage_note, damaged_cartons: r.damaged_cartons, lines: r.lines, step: r.step, status: r.status, final: r.final, bill: r.bill, bill_default: !a.test && !rateOf(a.id).ask, started_by: r.started_by, started_at: r.started_at, completed_at: r.completed_at, emailed_to: r.emailed_to, problems: r.finish?.problems || [],
    cartons: cs.length, units: cs.reduce((t, c) => t + c.qty, 0), waiting: cs.filter((c) => !c.stored_at).length,
    counts: Object.values(cs.reduce((m: any, c) => { const id = `${c.sku}|${c.qty}`; const x = (m[id] ||= { sku: c.sku, qty: c.qty, cartons: 0, waiting: 0 }); x.cartons++; if (!c.stored_at) x.waiting++; return m; }, {})),
    by_source: cs.reduce((m: any, c) => { m[c.source] = (m[c.source] || 0) + 1; return m; }, {}),
    put: Object.values(cs.filter((c) => c.stored_at).reduce((m: any, c) => { const id = `${c.location}|${c.sku}`; const x = (m[id] ||= { location: c.location, sku: c.sku, cartons: 0, units: 0 }); x.cartons++; x.units += c.qty; return m; }, {})),
    last: cs.slice(-8).reverse().map((c) => ({ id: c.id, sku: c.sku, qty: c.qty, source: c.source, at: c.at, user_name: c.user_name, stored: !!c.stored_at })) });
  const full = async (r: any, extra = {}) => ({ ok: true, ...extra, receival: view(r, await cartonsOf(r.id)) });
  const patch = async (id: string, p: Record<string, unknown>) => { const { data, error } = await admin.from('wms_receivals').update(p).eq('id', id).select('*').single(); if (error) throw stop(error.message); return data; };
  const open = (r: any, s = 'counting') => { if (r.status !== s) throw stop(r.status === 'done' ? 'This receival is already complete.' : r.status === 'cancelled' ? 'This receival was cancelled.' : r.status === 'counted' ? 'The count is already complete. Go back to counting to change it.' : 'Complete the count first.'); return r; };
  const unitsFor = async (skus: string[]) => { const { data } = await admin.from('wms_codes').select('sku, qty').eq('account', a.id).eq('kind', 'case').in('sku', skus); const m: Record<string, number | null> = {}; for (const s of skus) { const q = [...new Set((data || []).filter((c: any) => norm(c.sku) === norm(s)).map((c: any) => c.qty))]; m[s] = q.length === 1 ? q[0] as number : null; } return m; };
  const addLine = async (r: any, sku: string) => { const p = await k.product(a.id, sku); if (!p) throw stop(`No product ${sku}.`); const u = await unitsFor([p.sku]); const has = r.lines.some((l: Line) => norm(l.sku) === norm(p.sku)); return patch(r.id, { lines: has ? r.lines.map((l: Line) => (norm(l.sku) === norm(p.sku) ? { ...l, on: true } : l)) : [...r.lines, { sku: p.sku, name: p.name, expected: 0, already: 0, units: u[p.sku], on: true, image: p.image }] }); };
  const addCase = async (sku: string, code: string, qty: number) => {
    const p = await k.product(a.id, sku); if (!p) throw stop(`No product ${sku}.`);
    const { data: used } = await admin.from('wms_codes').select('sku').eq('account', a.id).eq('code', norm(code)).maybeSingle(); if (used && norm(used.sku) !== norm(p.sku)) throw stop(`"${code}" already belongs to ${used.sku}.`);
    const cases = [...p.cases.filter((c: any) => norm(c.barcode) !== norm(code)), { barcode: code, qty }].map((c: any) => ({ case_barcode: c.barcode, case_quantity: c.qty }));
    await k.sh(`mutation($data: UpdateProductInput!) { product_update(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku: p.sku, cases } });
    if (a.org_id && !p.cases.length) await admin.from('skus').update({ units_per_case: qty }).eq('org_id', a.org_id).ilike('sku', p.sku.replace(/[%_\\]/g, '\\$&'));
    return k.product(a.id, p.sku);
  };

  const came = (): Came => { const n = (v: unknown) => { const x = Math.round(Number(v) || 0); if (x < 0 || x > 200) throw stop('Check the number of pallets.'); return x; }; const t = { pallets: n(b.pallets), mixed_pallets: n(b.mixed_pallets), loose: !!b.loose }; if (!sources(t).length) throw stop('Pick pallet, mixed pallet, loose cartons, or more than one.'); return t; };

  switch (b.action) {
    case 'rcv_list': {
      const { data } = await admin.from('wms_receivals').select('*').eq('account', a.id).in('status', ['counting', 'counted', 'done']).order('started_at', { ascending: false }).limit(60);
      const all = data || []; const shown = [...all.filter((r: any) => r.status !== 'done'), ...all.filter((r: any) => r.status === 'done').slice(0, 8)];
      return { ok: true, receivals: await Promise.all(shown.map(async (r: any) => view(r, await cartonsOf(r.id)))) };
    }
    case 'rcv_get': return full(await row());
    case 'rcv_start': {
      const type = came();
      let lines: Line[] = []; let po: any = null; let inbound_id = null;
      if (b.po_id) {
        const { data: was } = await admin.from('wms_receivals').select('*').eq('account', a.id).eq('po_id', b.po_id).in('status', ['counting', 'counted']).limit(1); if (was?.[0]) return full(was[0], { resumed: true });
        po = await k.poGet(String(b.po_id)); if (po.status !== 'pending') throw stop(`${po.number} is ${po.status}. Reopen it in ShipHero to receive more.`);
        const pics = await Promise.all(po.lines.slice(0, 20).map((l: any) => k.product(a.id, l.sku).catch(() => null))); const u = await unitsFor(po.lines.map((l: any) => l.sku));
        lines = po.lines.map((l: any, i: number) => ({ sku: l.sku, name: l.name || l.sku, expected: l.expected, already: l.received, units: u[l.sku], on: po.lines.length === 1, image: pics[i]?.image || null }));
        if (a.org_id) { const { data: s } = await admin.from('inbound_shipments').select('id').eq('org_id', a.org_id).eq('shiphero_po_id', po.id).maybeSingle(); inbound_id = s?.id || null; }
      }
      const { data, error } = await admin.from('wms_receivals').insert({ account: a.id, org_id: a.org_id, po_id: po?.id || null, po_number: po?.number || null, inbound_id, ...type, note: [po?.tracking && `Tracking ${po.tracking}`, po?.note].filter(Boolean).join(' · ').slice(0, 600) || null, lines, started_by: who.name }).select('*').single();
      if (error) throw stop(error.message); return full(data);
    }
    case 'rcv_save': {
      let r = open(await row()); const p: Record<string, unknown> = {};
      if (b.loose !== undefined) { const t = came(); const gone = [...new Set((await cartonsOf(r.id)).map((c) => c.source))].find((x) => !sources(t).includes(x)); if (gone) throw stop(`Cartons are already counted under ${gone === 'loose' ? 'loose cartons' : gone === 'mixed' ? 'mixed pallet' : 'pallet'}. Take those off first.`); Object.assign(p, t); }
      if (typeof b.damaged === 'boolean') { p.damaged = b.damaged; p.damage_note = b.damaged ? String(b.damage_note || '').trim().slice(0, 1000) : null; p.damaged_cartons = b.damaged ? Math.max(0, Math.round(Number(b.damaged_cartons) || 0)) : 0; if (b.damaged && !p.damage_note) throw stop('Write what is damaged.'); }
      if (b.add_sku) r = await addLine(r, String(b.add_sku));
      if (b.lines) { const cs = await cartonsOf(r.id); p.lines = r.lines.map((l: Line) => { const n = b.lines.find((x: any) => norm(x.sku) === norm(l.sku)); if (!n) return l; const on = n.on ?? l.on; if (!on && cs.some((c) => norm(c.sku) === norm(l.sku))) throw stop(`${l.sku} already has cartons counted. Take those off first.`); return { ...l, on, units: n.units === undefined ? l.units : Number(n.units) > 0 ? k.posInt(n.units, 'Units per carton') : null }; }); }
      if (['type', 'damage', 'skus', 'units', 'count'].includes(b.step)) p.step = b.step;
      return full(Object.keys(p).length ? await patch(r.id, p) : r);
    }
    case 'rcv_label': { // the barcode to print for a carton of this many. Uses the carton code that is there, or makes one.
      const r = open(await row()); const l = r.lines.find((x: Line) => norm(x.sku) === norm(b.sku)); const n = k.posInt(b.units || l?.units, 'Units per carton'); if (!l) throw stop('That product is not on this receival.');
      let p = await k.product(a.id, l.sku); let c = p?.cases.find((x: any) => x.qty === n);
      if (!c && b.check) return { ok: true, code: null, will_make: `${l.sku}-C${n}`.toUpperCase(), units: n, name: l.name, sku: l.sku };
      if (!c) { p = await addCase(l.sku, `${l.sku}-C${n}`.toUpperCase(), n); c = p?.cases.find((x: any) => x.qty === n); }
      if (!c) throw stop('ShipHero did not save the carton code. Try again.');
      return { ok: true, code: c.barcode, units: n, name: l.name, sku: l.sku };
    }
    case 'rcv_teach': { // a barcode already on the carton that is not known yet
      const r = open(await row()); if (!k.canProducts) throw stop('Ask a warehouse manager to set this barcode.'); const l = r.lines.find((x: Line) => norm(x.sku) === norm(b.sku)); if (!l) throw stop('That product is not on this receival.');
      const n = k.posInt(b.units, 'Units per carton'); await addCase(l.sku, String(b.code || '').trim(), n);
      return full(l.units ? r : await patch(r.id, { lines: r.lines.map((x: Line) => (x.sku === l.sku ? { ...x, units: n } : x)) }));
    }
    case 'rcv_scan': { // one carton by its barcode, or several of one product counted by hand
      const r = open(await row()); if (!b.key) throw stop('Missing request key.');
      const { data: was } = await admin.from('wms_receival_cartons').select('sku, qty, n').eq('request_key', b.key); if (was?.length) return full(r, { sku: was[0].sku, qty: was[0].qty, cartons: was.length, repeat: true });
      let sku = String(b.sku || ''); let n = 0; const code = String(b.code || '').trim();
      if (!sku) {
        if (!code) throw stop('Nothing scanned.');
        let { data: hit } = await admin.from('wms_codes').select('sku, qty, kind').eq('account', a.id).eq('code', norm(code)).maybeSingle();
        if (!hit) { const p = await k.product(a.id, code); if (p) hit = { sku: p.sku, qty: 1, kind: 'unit' }; }
        if (!hit) throw stop(`"${code}" is not a known carton or product.`, { unknown: true, code });
        sku = hit.sku; if (hit.kind === 'case') n = hit.qty;
      }
      const l = r.lines.find((x: Line) => norm(x.sku) === norm(sku));
      if (!l || !l.on) throw stop(`${sku} is not on this receival.`, { not_listed: true, sku, code });
      if (Number(b.qty) > 0) n = k.posInt(b.qty); if (!n) n = l.units || 0;
      if (!n) throw stop(`How many ${l.name} are in one carton?`, { need_units: true, sku: l.sku, code });
      const can = sources(r); const source = b.source || (can.length === 1 ? can[0] : ''); if (!can.includes(source)) throw stop('Pick what these cartons came on: pallet, mixed pallet or loose.');
      const many = b.cartons ? k.posInt(b.cartons, 'Cartons') : 1; if (many > 500) throw stop('Add at most 500 cartons at a time.');
      const cs = await cartonsOf(r.id); if (cs.length + many > 20000) throw stop('That is too many cartons for one receival.');
      const got = l.already + cs.filter((c) => norm(c.sku) === norm(l.sku)).reduce((t, c) => t + c.qty, 0);
      if (l.expected > 0 && got + n * many > l.expected && !b.force) return { ok: false, over: true, sku: l.sku, name: l.name, expected: l.expected, received: got, qty: n * many, error: `That would make ${got + n * many} of ${l.expected}.` };
      const { error } = await admin.from('wms_receival_cartons').insert(Array.from({ length: many }, (_, i) => ({ receival_id: r.id, sku: l.sku, qty: n, source, code: code || null, request_key: b.key, n: i + 1, user_name: who.name })));
      if (error && !/duplicate/i.test(error.message)) throw stop(error.message);
      return full(r.step === 'count' ? r : await patch(r.id, { step: 'count' }), { sku: l.sku, name: l.name, qty: n, cartons: many, image: l.image });
    }
    case 'rcv_drop': { const r = open(await row()); await admin.from('wms_receival_cartons').delete().eq('receival_id', r.id).eq('id', b.carton_id).is('put_key', null); return full(r); }
    case 'rcv_counted': {
      const r = open(await row()); const cs = await cartonsOf(r.id); if (!cs.length) throw stop('No cartons counted yet.');
      if (r.damaged === null) throw stop('Answer the damage check first.', { step: 'damage' });
      return full(await patch(r.id, { status: 'counted', step: 'put', final: b.final !== false, bill: !!b.bill && !a.test }));
    }
    case 'rcv_recount': { const r = open(await row(), 'counted'); const { count } = await admin.from('wms_receival_cartons').select('id', { count: 'exact', head: true }).eq('receival_id', r.id).not('put_key', 'is', null); if (count) throw stop('Some cartons are already put away, so the count is locked. Finish putting away.'); return full(await patch(r.id, { status: 'counting', step: 'count' })); }
    case 'rcv_cancel': { const r = await row(); if (r.status === 'done') throw stop('This receival is already complete.'); const { count } = await admin.from('wms_receival_cartons').select('id', { count: 'exact', head: true }).eq('receival_id', r.id).not('put_key', 'is', null); if (count) throw stop('Some cartons are already put away. Finish it, or undo those in Activity first.'); await patch(r.id, { status: 'cancelled', completed_at: new Date().toISOString(), completed_by: who.name }); return { ok: true }; }
    case 'rcv_put': return put();
    case 'rcv_finish': { const r = await row(); if (r.status !== 'done') throw stop('Put every carton away first.'); return full(await finish(r)); }
    default: throw stop('Unknown action.');
  }

  /** Puts the picked cartons (or all that are left) on one location. The cartons are claimed under the request key first, so a repeat works on the same ones. */
  async function put() {
    let r = await row(); if (!b.key || !b.location_id) throw stop('Scan the location.');
    let cs = await cartonsOf(r.id); let set = cs.filter((c) => c.put_key === b.key);
    if (!set.length) {
      open(r, 'counted'); const free = cs.filter((c) => !c.put_key); let want = free;
      if (b.picks?.length) { want = []; for (const p of b.picks) { const f = free.filter((c) => norm(c.sku) === norm(p.sku) && c.qty === p.qty).slice(0, k.posInt(p.cartons, 'Cartons')); if (f.length < p.cartons) throw stop(`Only ${f.length} cartons of ${p.sku} are left to put away.`); want.push(...f); } }
      if (!want.length) throw stop(cs.some((c) => !c.stored_at) ? 'The last put away did not finish. Check the count in ShipHero before going on.' : 'Nothing is left to put away.');
      const ids = want.map((c) => c.id);
      for (let i = 0; i < ids.length; i += 200) { const { error } = await admin.from('wms_receival_cartons').update({ put_key: b.key, location_id: b.location_id, location: b.location }).in('id', ids.slice(i, i + 200)).is('put_key', null); if (error) throw stop(error.message); }
      cs = await cartonsOf(r.id); set = cs.filter((c) => c.put_key === b.key);
      if (!set.length) throw stop('Someone else just put those away.');
    }
    if (!r.po_id) r = await makePo(r, cs); // nothing was booked: ShipHero gets a delivery for what was counted
    const bySku: Record<string, any[]> = {}; for (const c of set.filter((c) => !c.stored_at)) (bySku[c.sku] ||= []).push(c);
    const loc = { id: set[0].location_id as string, name: set[0].location as string }; let units = 0;
    for (const [sku, list] of Object.entries(bySku)) {
      const n = list.reduce((t, c) => t + c.qty, 0); let log: any;
      try {
        const x = await k.run(who, `${b.key}:${sku}`, { account: a.id, action: 'receive', sku, qty: n, location: loc.name, location_id: loc.id, po_id: r.po_id, ref: r.po_number }, async () => {
          const po = await k.poGet(r.po_id); const on = po.lines.some((l: any) => norm(l.sku) === norm(sku));
          if (on) await k.poBump(r.po_id, sku, n);
          try { await k.invChange('inventory_add', a.id, sku, n, loc.id, `Received on ${r.po_number} (WMS, ${who.name})`); } catch (e) { if (on) await k.poBump(r.po_id, sku, -n); throw e; }
          return { cartons: list.length, not_on_delivery: !on || undefined };
        }); log = x.log;
      } catch (e) { // not stored: give these cartons back so they can be put away again
        const { data: l } = await admin.from('wms_log').select('status').eq('request_key', `${b.key}:${sku}`).maybeSingle();
        if (!l || l.status === 'failed') for (let i = 0; i < list.length; i += 200) await admin.from('wms_receival_cartons').update({ put_key: null, location_id: null, location: null }).in('id', list.slice(i, i + 200).map((c) => c.id));
        throw e;
      }
      for (let i = 0; i < list.length; i += 200) { const { error } = await admin.from('wms_receival_cartons').update({ stored_at: new Date().toISOString(), log_id: log.id }).in('id', list.slice(i, i + 200).map((c) => c.id)); if (error) throw stop(error.message); }
      units += n;
    }
    cs = await cartonsOf(r.id);
    if (cs.every((c) => c.stored_at)) {
      const { data: won } = await admin.from('wms_receivals').update({ status: 'done', step: 'done', completed_at: new Date().toISOString(), completed_by: who.name }).eq('id', r.id).eq('status', 'counted').select('*').maybeSingle();
      r = won ? await finish(won) : await row();
    }
    return { ok: true, put: { location: loc.name, units, cartons: set.length }, complete: r.status === 'done', receival: view(r, cs) };
  }

  async function makePo(r: any, cs: any[]) {
    const number = `RCV-${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())}-${String(r.id).slice(0, 4).toUpperCase()}`; const sum: Record<string, number> = {}; for (const c of cs) sum[c.sku] = (sum[c.sku] || 0) + c.qty;
    const name = (s: string) => r.lines.find((l: Line) => l.sku === s)?.name || s;
    const d0 = await k.sh(`query($c: String, $n: String) { purchase_orders(customer_account_id: $c, po_number: $n) { data(first: 1) { edges { node { id } } } } }`, { c: a.id, n: number }); let id = d0.purchase_orders.data.edges[0]?.node.id;
    if (!id) { const d = await k.sh(`mutation($data: CreatePurchaseOrderInput!) { purchase_order_create(data: $data) { request_id purchase_order { id } } }`, { data: { customer_account_id: a.id, po_number: number, subtotal: '0.00', shipping_price: '0.00', total_price: '0.00', warehouse_id: k.warehouse, po_note: 'Arrived without a booked delivery. Made by the WMS.', line_items: Object.entries(sum).map(([sku, quantity]) => ({ sku, quantity, expected_weight_in_lbs: '0', price: '0.00', product_name: name(sku) })) } }); id = d.purchase_order_create.purchase_order.id; }
    let inbound_id = r.inbound_id;
    if (a.org_id && !inbound_id) { // on the dashboard under the same ShipHero delivery, so the sync does not add a second one
      const { data: was } = await admin.from('inbound_shipments').select('id').eq('org_id', a.org_id).eq('shiphero_po_id', id).maybeSingle(); inbound_id = was?.id;
      if (!inbound_id) {
        const { data: s, error } = await admin.from('inbound_shipments').insert({ org_id: a.org_id, reference: number, status: 'expected', shiphero_po_id: id, pallets: r.pallets + r.mixed_pallets || null, cartons: cs.length, notes: 'Arrived without a booked delivery.', approved_at: new Date().toISOString(), approved_by_name: who.name }).select('id').single(); if (error) throw stop(error.message); inbound_id = s.id;
        const { data: ks } = await admin.from('skus').select('id, sku').eq('org_id', a.org_id); const rows = Object.entries(sum).map(([sku, n]) => ({ inbound_id, sku_id: ks?.find((x: any) => norm(x.sku) === norm(sku))?.id, qty_expected: n, qty_received: 0 })).filter((x) => x.sku_id); if (rows.length) await admin.from('inbound_lines').insert(rows);
      }
    }
    return patch(r.id, { po_id: id, po_number: number, inbound_id: inbound_id || null, lines: r.lines.map((l: Line) => ({ ...l, expected: sum[l.sku] || 0 })) });
  }

  /** Email, charge, close, dashboard. The email goes first: it records itself, which keeps the dashboard's own "received" email from going out as a second one. */
  async function finish(r: any) {
    const f: Record<string, any> = { ...(r.finish || {}) }; const problems: string[] = []; const cs = await cartonsOf(r.id); const units = cs.reduce((t, c) => t + c.qty, 0); const all = r.pallets + r.mixed_pallets;
    const part = async (key: string, label: string, work: () => Promise<unknown>) => { if (f[key]) return; try { f[key] = (await work()) || true; } catch (e) { problems.push(`${label}: ${(e as Error).message}`); } };
    if (a.org_id && !r.inbound_id) { const { data: s } = await admin.from('inbound_shipments').select('id').eq('org_id', a.org_id).eq('shiphero_po_id', r.po_id).maybeSingle(); if (s) r = await patch(r.id, { inbound_id: s.id }); }
    await part('email', 'Email not sent', async () => {
      const x = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/notify-shipment`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-webhook-secret': await k.secret('WEBHOOK_SECRET') }, body: JSON.stringify({ event: 'receival', receival_id: r.id, test: a.test }) });
      const j = await x.json().catch(() => ({})); if (!j.ok && j.reason !== 'already sent') throw new Error(j.reason || j.error || `error ${x.status}`); return true;
    });
    if (r.bill) await part('bill', 'Receiving charge not logged', async () => {
      const list = chargesFor(a.id, r, cs); if (!list.length) return 'none'; const about = `${r.po_number}: ${all ? `${all} pallet${all > 1 ? 's' : ''}, ` : ''}${cs.length} carton${cs.length > 1 ? 's' : ''}, ${units} units`;
      for (const [i, c] of list.entries()) await k.run(who, `rcv:${r.id}:charge:${i}`, { account: a.id, action: 'receiving_charge', po_id: r.po_id, ref: r.po_number, qty: c.units }, async () => { await k.sh(`mutation($data: AddBillAdHocChargeInput!) { bill_add_ad_hoc_charge(data: $data) { request_id } }`, { data: { customer_account_id: a.id, warehouse_id: k.warehouse, name: c.name, description: about, occurred_at: new Date().toISOString(), labor_unit_id: 'TGFib3JVbml0OjQ=', unit_amount: c.units, rate: c.rate } }); return { charge: c }; });
      return list;
    });
    if (r.final) await part('close', 'Delivery not closed in ShipHero', async () => { const po = await k.poGet(r.po_id); if (po.status === 'pending') await k.sh(`mutation($data: SetPurchaseOrderFulfillmentStatusInput!) { purchase_order_set_fulfillment_status(data: $data) { request_id } }`, { data: { po_id: r.po_id, status: 'closed' } }); return true; });
    if (r.inbound_id) await part('dashboard', 'Dashboard not updated (it catches up by itself in about 5 minutes)', async () => {
      const [po, { data: mine }, { data: ks }] = await Promise.all([k.poGet(r.po_id), admin.from('inbound_lines').select('id, sku_id').eq('inbound_id', r.inbound_id), admin.from('skus').select('id, sku').eq('org_id', a.org_id)]); const idOf = (s: string) => ks?.find((x: any) => norm(x.sku) === norm(s))?.id;
      for (const l of po.lines) { const m = (mine || []).find((x: any) => x.sku_id === idOf(l.sku)); if (m) await admin.from('inbound_lines').update({ qty_received: l.received }).eq('id', m.id); }
      const extra: Record<string, number> = {}; for (const c of cs) if (!po.lines.some((l: any) => norm(l.sku) === norm(c.sku))) extra[c.sku] = (extra[c.sku] || 0) + c.qty;
      for (const [sku, n] of Object.entries(extra)) { const id = idOf(sku); if (id && !(mine || []).some((x: any) => x.sku_id === id)) await admin.from('inbound_lines').insert({ inbound_id: r.inbound_id, sku_id: id, qty_expected: 0, qty_received: n }); }
      if (r.final) { const { error } = await admin.from('inbound_shipments').update({ status: 'received', received_at: r.completed_at }).eq('id', r.inbound_id).in('status', ['expected', 'in_transit']); if (error) throw new Error(error.message); }
      return true;
    });
    await patch(r.id, { finish: { ...f, problems } }); return row(r.id);
  }
}
