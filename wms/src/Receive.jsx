// Guided receiving (Derek, 2026-12-22): type, damage check, products, units and labels, scan in, put away. Any step can be opened
// while counting, and labels never hold up scanning. The count is saved after every scan, so another screen can carry on.
// Stock changes when Save to WMS is pressed in the last step; when the last carton is away the receival is complete.
// One shipment can be pallets, mixed pallets and loose cartons together: every carton is counted under the one it came on.
import { useCallback, useEffect, useState } from 'react';
import { call, newKey } from './api.js';
import ProductPhoto from './ProductPhoto.jsx';
import { num, many, when, beep, Flash, ScanBox, Modal, LocPicker, NewProduct, useCommit, printLabels, SaveBar, useUnsaved } from './ui.jsx';

const KIND = { pallet: ['Pallet', 'One product on it'], mixed: ['Mixed pallet', 'More than one product'], loose: ['Loose cartons', 'Parcel or hand delivery'] };
const came = (r) => [r.pallets > 0 && many(r.pallets, 'pallet'), r.mixed_pallets > 0 && many(r.mixed_pallets, 'mixed pallet'), r.loose && 'loose cartons'].filter(Boolean).join(' + ');
const STEPS = [['type', 'Type'], ['damage', 'Damage check'], ['skus', 'Products'], ['units', 'Units and labels'], ['count', 'Scan in'], ['put', 'Put away']];
const digits = (v) => v.replace(/\D/g, ''); const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const sum = (p) => [p.lines.reduce((s, l) => s + l.received, 0), p.lines.reduce((s, l) => s + l.expected, 0)];
const Pic = ({ src }) => (src ? <img className="thumb" src={src} alt="" /> : <div className="thumb" />);

export default function Receive({ ctx, start }) {
  const acct = ctx.client.id; const [d, setD] = useState(null); const [r, setR] = useState(null); const [begin, setBegin] = useState(null); const [flash, setFlash] = useState(null); const [closing, setClosing] = useState(null); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { const [p, l] = await Promise.all([call('pos', { account: acct }), call('rcv_list', { account: acct })]); const x = { pos: p.pos, list: l.receivals }; setD(x); return x; } catch (e) { setFlash({ kind: 'bad', title: e.message }); setD({ pos: [], list: [] }); return null; } }, [acct]);
  const pickPo = (p, list) => { const on = list.find((x) => x.po_id === p.id && ['counting', 'counted'].includes(x.status)); setFlash(null); if (on) setR(on); else setBegin(p); };
  useEffect(() => { load().then((x) => { const p = start?.po && x?.pos.find((y) => y.id === start.po); if (p) pickPo(p, x.list); }); }, [load, start?.po]);
  const go = async (type) => { setBusy(true); try { const x = await call('rcv_start', { account: acct, po_id: begin.id || undefined, ...type }); setBegin(null); setR(x.receival); } catch (e) { setFlash({ kind: 'bad', title: e.message }); setBegin(null); } finally { setBusy(false); } };
  const close = async () => { setBusy(true); try { await call('po_close', { account: acct, po_id: closing.id, bill: false, key: newKey() }); setFlash({ kind: 'ok', title: `${closing.number} is closed` }); await load(); } catch (e) { setFlash({ kind: 'bad', title: e.message }); } finally { setClosing(null); setBusy(false); } };

  if (r) return <Receival key={r.id} ctx={ctx} first={r} onBack={(f) => { setR(null); setFlash(f || null); setD(null); load(); }} />;
  if (begin) return (
    <div className="stack">
      <div className="row wrap"><button className="btn sm" onClick={() => setBegin(null)}>All deliveries</button><h2>{begin.number || 'Not booked'}</h2></div>
      <Expected lines={(begin.lines || []).map((l) => ({ ...l, already: l.received }))} note={[begin.tracking && `Tracking ${begin.tracking}`, begin.note].filter(Boolean).join(' · ')} />
      <Rail at="type" /><TypeStep busy={busy} onDone={go} />
    </div>);
  if (!d) return <div className="card"><div className="empty">Loading…</div></div>;
  const open = d.list.filter((x) => x.status !== 'done'), past = d.list.filter((x) => x.status === 'done');
  return (
    <div className="stack">
      <Flash f={flash} />
      {open.length > 0 && <div className="card"><div className="head"><h3>Being received now</h3></div><table><tbody>{open.map((x) => <tr key={x.id} className="click" onClick={() => setR(x)} data-testid={`resume-${x.number || 'none'}`}><td className="strong">{x.number || 'Not booked'}</td><td>{came(x)}</td><td className="n">{many(x.cartons, 'carton')} counted</td><td className="n muted">{x.started_by}, {when(x.started_at)}</td><td className="n"><span className="btn sm">{x.status === 'counted' ? 'Put away' : 'Continue'}</span></td></tr>)}</tbody></table></div>}
      <div className="card">
        <div className="head"><h3>What is arriving?</h3><button className="btn sm" onClick={() => { setFlash(null); setBegin({}); }} data-testid="not-booked">It is not on this list</button></div>
        {d.pos.length ? <table><thead><tr><th>Delivery</th><th>What</th><th className="n">Received</th><th /></tr></thead><tbody>{d.pos.map((p) => { const [got, want] = sum(p); return (
          <tr key={p.id} className="click" onClick={() => pickPo(p, d.list)} data-testid={`po-${p.number}`}><td className="strong">{p.number}</td><td className="muted">{p.lines.map((l) => l.name || l.sku).slice(0, 3).join(', ')}{p.lines.length > 3 ? ` +${p.lines.length - 3}` : ''}</td><td className="n">{num(got)} of {num(want)}</td>
            <td className="n"><div className="row" style={{ justifyContent: 'flex-end' }}>{got > 0 && ctx.can('close') && <button className="linkbtn" onClick={(e) => { e.stopPropagation(); setClosing(p); }}>Close</button>}<span className="btn sm">Receive</span></div></td></tr>); })}</tbody></table>
          : <div className="empty">No open deliveries for {ctx.client.name}. A delivery booked on the dashboard shows here within about 5 minutes.</div>}
      </div>
      {past.length > 0 && <div className="card"><div className="head"><h3>Completed</h3></div><table><tbody>{past.map((x) => <tr key={x.id} className="click" onClick={() => setR(x)}><td className="strong">{x.number}</td><td>{came(x)}</td><td className="n">{many(x.cartons, 'carton')}, {num(x.units)} units</td><td className="n muted">{when(x.completed_at)}</td><td className="n">{x.problems.length ? <span className="pill bad">needs a look</span> : <span className="pill ok">complete</span>}</td></tr>)}</tbody></table></div>}
      {closing && <Modal title={`Close ${closing.number}`} onClose={() => setClosing(null)} foot={<><button className="btn" onClick={() => setClosing(null)}>Not yet</button><button className="btn primary" disabled={busy} onClick={close}>Save to WMS</button></>}><div>{num(sum(closing)[0])} of {num(sum(closing)[1])} received. Close it only when the rest is not coming. {ctx.client.test ? '' : `${ctx.client.name} is emailed that it is received.`}</div></Modal>}
    </div>
  );
}

function Rail({ at, done = -1, onGo }) {
  const i = STEPS.findIndex(([k]) => k === at);
  return <div className="steps">{STEPS.map(([k, t], n) => <button key={k} type="button" className={`step${n === i ? ' on' : n <= done ? ' did' : ''}`} disabled={!onGo?.(k)} onClick={() => onGo(k)()} data-testid={`step-${k}`}><i>{n + 1}</i><span>{t}</span></button>)}</div>;
}
/** What this shipment should hold, at the top of every step. */
function Expected({ lines, note, counts, onPick }) {
  const booked = lines.filter((l) => l.expected > 0); const counted = (l) => (counts || []).filter((x) => same(x.sku, l.sku)).reduce((t, x) => t + x.cartons * x.qty, 0); const [all, setAll] = useState(false); const [u, e] = booked.reduce(([a, b], l) => [a + l.already + counted(l), b + l.expected], [0, 0]);
  return (
    <div className="card" data-testid="expected"><div className="head"><h3>Expected in this shipment</h3><span className="muted small">{booked.length ? `${num(u)} of ${num(e)} units in` : ''}</span></div>
      {note && <div className="muted small" style={{ padding: '10px 20px 0' }}>{note}</div>}
      {!booked.length ? <div className="empty" style={{ padding: '18px 20px' }}>Nothing was booked for this one. It is counted as it comes.</div> : <table className="tight"><thead><tr><th>Product</th><th className="n">Expected</th><th className="n">Already in stock</th><th className="n">Counted now</th><th className="n">Still to come</th></tr></thead>
        <tbody>{(all ? booked : booked.slice(0, 5)).map((l) => { const c = counted(l), left = l.expected - l.already - c; return <tr key={l.sku} className={onPick ? 'click' : ''} onClick={() => onPick?.(l.sku)}><td><span className="strong">{l.name || l.sku}</span> <span className="muted small">{l.sku}</span></td><td className="n strong">{num(l.expected)}</td><td className="n">{num(l.already)}</td><td className="n">{num(c)}</td><td className="n">{left > 0 ? num(left) : left < 0 ? <span className="pill bad">{num(-left)} over</span> : <span className="pill ok">all in</span>}</td></tr>; })}</tbody></table>}
      {booked.length > 5 && <button className="linkbtn" style={{ padding: '8px 20px 14px' }} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${num(booked.length)}`}</button>}
    </div>);
}
function TypeStep({ r, busy, onDone }) {
  const [n, setN] = useState({ pallet: r?.pallets ? String(r.pallets) : '', mixed: r?.mixed_pallets ? String(r.mixed_pallets) : '' }); const [on, setOn] = useState({ pallet: !!r?.pallets, mixed: !!r?.mixed_pallets, loose: !!r?.loose });
  const tap = (k) => { setOn({ ...on, [k]: !on[k] }); if (k !== 'loose' && !n[k]) setN({ ...n, [k]: '1' }); }; const picked = Object.values(on).some(Boolean); const ok = picked && ['pallet', 'mixed'].every((k) => !on[k] || Number(n[k]) > 0);
  return (
    <div className="card"><div className="body stack">
      <div><h3>What came in?</h3><div className="muted">Pick every one that is in this shipment.</div></div>
      <div className="grid3">{Object.entries(KIND).map(([k, [t, d]]) => <div key={k} className="stack" style={{ gap: 8, alignContent: 'start' }}><button type="button" className={`choice${on[k] ? ' on' : ''}`} aria-pressed={on[k]} onClick={() => tap(k)} data-testid={`kind-${k}`}><b>{on[k] ? '✓ ' : ''}{t}</b><span>{d}</span></button>
        {on[k] && k !== 'loose' && <label className="field">{k === 'pallet' ? 'How many pallets' : 'How many mixed pallets'}<input inputMode="numeric" value={n[k]} onChange={(e) => setN({ ...n, [k]: digits(e.target.value) })} data-testid={k === 'pallet' ? 'pallets' : 'mixed-pallets'} /></label>}</div>)}</div>
      <button className="btn primary big" style={{ justifySelf: 'start' }} disabled={busy || !ok} onClick={() => onDone({ pallets: on.pallet ? Number(n.pallet) : 0, mixed_pallets: on.mixed ? Number(n.mixed) : 0, loose: on.loose })} data-testid="type-next">Next</button>
    </div></div>);
}

function Receival({ ctx, first, onBack }) {
  const acct = ctx.client.id; const [r, setR] = useState(first); const [step, setStep] = useState(first.status === 'counted' ? 'put' : first.step); const [flash, setFlash] = useState(null); const [busy, setBusy] = useState(false); const [ask, setAsk] = useState(null); const c = useCommit(); const [shot, setShot] = useState(null); // shot: the product whose popup is open
  useEffect(() => { const t = setTimeout(() => import('./cutout.js').then((m) => m.fetchAhead()).catch(() => {}), 1500); return () => clearTimeout(t); }, []); // so the first photo does not wait for the download
  const line = shot && r.lines.find((l) => same(l.sku, shot));
  const act = useCallback(async (action, p = {}, quiet) => { setBusy(true); try { const x = await call(action, { account: acct, id: first.id, ...p }); if (x.receival) setR(x.receival); if (!quiet) setFlash(null); return x; } catch (e) { beep(false); setFlash({ kind: 'bad', title: e.message }); if (e.data?.step) setStep(e.data.step); return null; } finally { setBusy(false); } }, [acct, first.id]);
  const save = async (p, next) => { const x = await act('rcv_save', { ...p, step: next }); if (x) setStep(next); };
  const counting = r.status === 'counting'; const on = r.lines.filter((l) => l.on);
  const reached = counting ? Math.max(STEPS.findIndex(([k]) => k === r.step), r.damaged === null ? 0 : 1) - 1 : 4;
  const jump = (k) => (counting && k !== 'put' ? () => { setFlash(null); setStep(k); } : null);
  const cancel = async () => { const x = await act('rcv_cancel'); setAsk(null); if (x) onBack({ kind: 'warn', title: 'Receival cancelled', text: 'Nothing was put into stock.' }); };
  if (r.status === 'done') return <Done ctx={ctx} r={r} busy={busy} flash={flash} onRetry={() => act('rcv_finish')} onBack={() => onBack()} />;
  return (
    <div className="stack">
      <div className="row wrap between"><div className="row wrap"><button className="btn sm" onClick={() => onBack()}>All deliveries</button><h2>{r.number || 'Not booked'}</h2><span className="pill muted">{came(r)}</span></div>
        {!r.put.length && <button className="linkbtn" onClick={() => setAsk({ t: 'cancel' })}>Cancel receival</button>}</div>
      <Expected lines={r.lines} note={r.note} counts={r.counts} onPick={setShot} />
      <Rail at={step} done={reached} onGo={jump} />
      {step === 'type' && <TypeStep r={r} busy={busy} onDone={(type) => save(type, 'damage')} />}
      {step === 'damage' && <DamageStep r={r} busy={busy} onDone={(p) => save(p, 'skus')} />}
      {step === 'skus' && <SkuStep ctx={ctx} r={r} busy={busy} act={act} onPhoto={setShot} onDone={() => save({}, 'units')} />}
      {step === 'units' && <UnitStep r={r} on={on} busy={busy} act={act} onDone={() => save({}, 'count')} />}
      {step === 'count' && <CountStep ctx={ctx} r={r} on={on} c={c} act={act} setR={setR} flash={flash} setFlash={setFlash} onPhoto={setShot} onCounted={() => setStep('put')} />}
      {step === 'put' && <PutStep ctx={ctx} r={r} act={act} setR={setR} flash={flash} setFlash={setFlash} onRecount={async () => { if (await act('rcv_recount')) setStep('count'); }} />}
      {!['count', 'put'].includes(step) && <Flash f={flash} />}
      {line && <ProductPhoto key={line.sku} ctx={ctx} receival={r.id} line={line} onClose={() => setShot(null)} onSaved={(image) => setR((x) => ({ ...x, lines: x.lines.map((l) => (same(l.sku, line.sku) ? { ...l, image } : l)) }))}
        onRemove={counting && line.on && step === 'skus' ? async () => { await act('rcv_save', { lines: [{ sku: line.sku, on: false }] }); setShot(null); } : undefined} />}
      {ask?.t === 'cancel' && <Modal title="Cancel this receival?" onClose={() => setAsk(null)} foot={<><button className="btn" onClick={() => setAsk(null)}>Keep it</button><button className="btn primary" disabled={busy} onClick={cancel}>Cancel receival</button></>}><div>{r.cartons ? `The ${many(r.cartons, 'carton')} counted so far will be dropped.` : 'Nothing has been counted yet.'} The delivery stays open.</div></Modal>}
    </div>
  );
}

function DamageStep({ r, busy, onDone }) {
  const [bad, setBad] = useState(r.damaged); const [note, setNote] = useState(r.damage_note || ''); const [n, setN] = useState(r.damaged_cartons ? String(r.damaged_cartons) : '');
  return (
    <div className="card"><div className="body stack">
      <h3>Any damage?</h3><div className="muted">Look at the wrap, corners and carton tops before you cut anything open.</div>
      <div className="grid2"><button type="button" className={`choice${bad === false ? ' on' : ''}`} onClick={() => { setBad(false); }} data-testid="no-damage"><b>No damage</b><span>Everything looks good</span></button><button type="button" className={`choice${bad ? ' on' : ''}`} onClick={() => setBad(true)} data-testid="damage"><b>Damage found</b><span>Write what it is</span></button></div>
      {bad && <div className="row wrap" style={{ alignItems: 'flex-start' }}><label className="field grow">What is damaged<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Crushed corner, wet cartons" data-testid="damage-note" /></label><label className="field" style={{ width: 180 }}>Damaged cartons<input inputMode="numeric" value={n} onChange={(e) => setN(digits(e.target.value))} placeholder="0" /></label></div>}
      <button className="btn primary big" style={{ justifySelf: 'start' }} disabled={busy || bad === null || (bad && !note.trim())} onClick={() => onDone({ damaged: bad, damage_note: note, damaged_cartons: Number(n) || 0 })} data-testid="damage-next">Next</button>
    </div></div>);
}

function SkuStep({ ctx, r, busy, act, onPhoto, onDone }) {
  const [all, setAll] = useState(null); const [q, setQ] = useState(''); const [make, setMake] = useState(false); const [adding, setAdding] = useState(!r.lines.length);
  useEffect(() => { if (adding && !all) call('products', { account: ctx.client.id }).then((x) => setAll(x.products)).catch(() => setAll([])); }, [adding, all, ctx.client.id]);
  const n = r.lines.filter((l) => l.on).length; const one = r.pallets === 1 && !r.mixed_pallets && !r.loose; // a single one-product pallet
  const tap = async (l) => { if (l.on || await act('rcv_save', { lines: one ? r.lines.map((x) => ({ sku: x.sku, on: x.sku === l.sku })) : [{ sku: l.sku, on: true }] })) onPhoto(l.sku); };
  const add = async (sku) => { const was = r.lines.filter((l) => l.on); const x = await act('rcv_save', { add_sku: sku }); if (x && one && was.length) await act('rcv_save', { lines: was.filter((l) => !same(l.sku, sku)).map((l) => ({ sku: l.sku, on: false })) }); setQ(''); if (x) onPhoto(x.receival.lines.find((l) => same(l.sku, sku))?.sku); };
  const found = (all || []).filter((p) => !r.lines.some((l) => l.on && same(l.sku, p.sku)) && `${p.sku} ${p.name}`.toLowerCase().includes(q.toLowerCase())).slice(0, 30);
  return (
    <div className="card"><div className="body stack">
      <div><h3>{one ? 'Which product is on the pallet?' : 'Which products are here?'}</h3><div className="muted">Tap each one that came in. You can take its photo right away.</div></div>
      {r.lines.map((l) => <button key={l.sku} type="button" className={`choice wide${l.on ? ' on' : ''}`} aria-pressed={l.on} disabled={busy} onClick={() => tap(l)} data-testid={`sku-${l.sku}`}><Pic src={l.image} /><div className="grow"><b>{l.on ? '✓ ' : ''}{l.name}</b><span>{l.sku}{l.image ? '' : ' · no photo yet'}</span></div><span className="n">{l.expected ? `${num(l.expected - l.already > 0 ? l.expected - l.already : 0)} still to come` : 'not booked'}</span></button>)}
      {adding ? <div className="stack"><div className="row"><input className="input grow" placeholder="Find a product by name or SKU" value={q} onChange={(e) => setQ(e.target.value)} data-testid="sku-find" />{ctx.can('products') && <button className="btn" onClick={() => setMake(true)}>New product</button>}</div>
        <div className="locs" style={{ maxHeight: 260, overflow: 'auto' }}>{!all ? <span className="muted">Loading…</span> : found.map((p) => <button key={p.sku} className="loc" disabled={busy} onClick={() => add(p.sku)} data-testid={`add-${p.sku}`}>{p.name}<small>{p.sku}</small></button>)}</div></div>
        : <button className="linkbtn" style={{ justifySelf: 'start' }} onClick={() => setAdding(true)} data-testid="sku-more">Something else is here</button>}
      <button className="btn primary big" style={{ justifySelf: 'start' }} disabled={busy || !n} onClick={onDone} data-testid="skus-next">Next</button>
      {make && <NewProduct ctx={ctx} onClose={() => setMake(false)} onDone={(sku) => { setMake(false); setAll(null); add(sku); }} />}
    </div></div>);
}

function UnitStep({ r, on, busy, act, onDone }) {
  const guess = (l) => (l.units && l.expected > l.already ? Math.ceil((l.expected - l.already) / l.units) : 1);
  const [u, setU] = useState(() => Object.fromEntries(on.map((l) => [l.sku, String(l.units || '')]))); const [n, setN] = useState({}); const [make, setMake] = useState(null);
  const keep = () => act('rcv_save', { lines: on.map((l) => ({ sku: l.sku, units: Number(u[l.sku]) || null })) });
  const print = async (l, ok) => { if (!(await keep())) return; const x = await act('rcv_label', { sku: l.sku, units: Number(u[l.sku]), check: !ok }); if (!x) return; if (!x.code) { setMake({ l, x }); return; } setMake(null); printLabels(x.code, l.name.slice(0, 34), `${l.sku} · CARTON QTY ${x.units}`, Number(n[l.sku] ?? guess({ ...l, units: Number(u[l.sku]) })) || 1); };
  return (
    <div className="card"><div className="body stack">
      <div><h3>How many are in one carton?</h3><div className="muted">Open one and count, or read it off the carton. Not sure yet? Go on and set it at the first scan.</div></div>
      {on.map((l) => <div className="row wrap rcv-unit" key={l.sku}><Pic src={l.image} /><div className="grow" style={{ minWidth: 180 }}><div className="strong">{l.name}</div><div className="muted small">{l.sku}</div></div>
        <label className="field" style={{ width: 130 }}>Units per carton<input inputMode="numeric" value={u[l.sku] ?? ''} onChange={(e) => setU({ ...u, [l.sku]: digits(e.target.value) })} data-testid={`units-${l.sku}`} /></label>
        <label className="field" style={{ width: 110 }}>Labels<input inputMode="numeric" value={n[l.sku] ?? String(guess({ ...l, units: Number(u[l.sku]) }))} onChange={(e) => setN({ ...n, [l.sku]: digits(e.target.value) })} /></label>
        <button className="btn" style={{ alignSelf: 'flex-end' }} disabled={busy || !(Number(u[l.sku]) > 0)} onClick={() => print(l)} data-testid={`print-${l.sku}`}>Print labels</button></div>)}
      <div className="row wrap"><button className="btn primary big" disabled={busy} onClick={async () => { if (await keep()) onDone(); }} data-testid="units-next">Start scanning</button><span className="muted small">Labels are optional. Cartons with their own barcode scan too.</span></div>
      {make && <Modal title="New carton barcode" onClose={() => setMake(null)} foot={<><button className="btn" onClick={() => setMake(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => print(make.l, true)} data-testid="label-save">Save to WMS</button></>}><div>There is no barcode yet for a carton of {num(make.x.units)} {make.x.name}. This saves <b>{make.x.will_make}</b> in ShipHero and then prints.</div></Modal>}
    </div></div>);
}

function CountStep({ ctx, r, on, c, act, setR, flash, setFlash, onPhoto, onCounted }) {
  const acct = ctx.client.id; const [qty, setQty] = useState(''); const [hand, setHand] = useState({}); const [ask, setAsk] = useState(null); const [v, setV] = useState(''); const [pick, setPick] = useState(''); const [end, setEnd] = useState(null); const [src, setSrc] = useState(r.sources.length === 1 ? r.sources[0] : r.last[0]?.source || ''); const source = r.sources.includes(src) ? src : r.sources.length === 1 ? r.sources[0] : '';
  const by = (l) => r.counts.filter((x) => same(x.sku, l.sku)); const cartons = (l) => by(l).reduce((t, x) => t + x.cartons, 0), units = (l) => by(l).reduce((t, x) => t + x.cartons * x.qty, 0);
  const good = (x) => { setR(x.receival); setQty(''); beep(true); const l = x.receival.lines.find((y) => same(y.sku, x.sku)); const got = x.receival.counts.filter((y) => same(y.sku, x.sku)).reduce((t, y) => t + y.cartons * y.qty, 0) + (l?.already || 0); setFlash({ kind: 'ok', big: `+${num(x.qty * x.cartons)}`, image: l?.image || null, title: l?.name || x.sku, text: `${many(x.cartons, 'carton')} · ${num(got)}${l?.expected ? ` of ${num(l.expected)}` : ''} counted` }); };
  const send = async (p) => {
    try { good(await c.run('rcv_scan', { account: acct, id: r.id, source, ...p })); return true; }
    catch (e) {
      beep(false); const x = e.data || {}; setV(''); setPick(on.length === 1 ? on[0].sku : '');
      if (x.over) setAsk({ t: 'over', p, ...x }); else if (x.need_units) setAsk({ t: 'units', p, ...x }); else if (x.not_listed) setAsk({ t: 'add', p, ...x }); else if (x.unknown) setAsk({ t: 'new', p, ...x });
      else setFlash({ kind: 'bad', title: e.message, text: x.offline ? 'Press Try again. It will not count twice.' : undefined }); return false;
    }
  };
  const answer = async () => {
    const a = ask; setAsk(null);
    if (a.t === 'over') return send({ ...a.p, force: true });
    if (a.t === 'units') { if (await act('rcv_save', { lines: [{ sku: a.sku, units: Number(v) }] })) send(a.p); return; }
    if (a.t === 'add') { if (await act('rcv_save', { add_sku: a.sku })) send(a.p); return; }
    if (a.t === 'new') { if (await act('rcv_teach', { sku: pick, code: a.code, units: Number(v) })) send(a.p); }
  };
  const finish = async () => { const x = await act('rcv_counted', { final: end.final, bill: end.bill }); setEnd(null); if (x) onCounted(); };
  const less = on.filter((l) => l.expected && l.already + units(l) < l.expected), more = r.lines.filter((l) => !l.on && l.expected > l.already);
  return (<>
    {r.sources.length > 1 && <div className="row wrap"><b>These cartons came on</b><div className="seg" data-testid="sources">{r.sources.map((k) => <button key={k} className={source === k ? 'on' : ''} aria-pressed={source === k} onClick={() => setSrc(k)} data-testid={`src-${k}`}>{KIND[k][0]}{r.by_source[k] ? ` (${num(r.by_source[k])})` : ''}</button>)}</div></div>}
    <ScanBox onScan={(code) => send({ code, qty: qty || undefined })} busy={c.busy} disabled={!!c.stuck || !source} placeholder={source ? 'Scan each carton' : 'Pick what the cartons came on first'} hint="One scan is one carton" />
    <div className="row wrap between" style={{ alignItems: 'flex-end' }}><label className="field" style={{ width: 260 }}>Carton with a different count? Type it, then scan<input inputMode="numeric" value={qty} onChange={(e) => setQty(digits(e.target.value))} placeholder="Normal carton" data-testid="qty" /></label>
      <button className="btn primary big" disabled={!r.cartons || c.busy} onClick={() => setEnd({ final: !less.length && !more.length ? true : null, bill: r.bill_default })} data-testid="count-done">Complete count</button></div>
    {c.stuck && <div className="flash warn"><div className="grow"><div className="t">No connection</div><div className="muted">The last scan may not have gone through.</div></div><button className="btn primary" onClick={() => c.retry().then(good).catch((e) => setFlash({ kind: 'bad', title: e.message }))}>Try again</button></div>}
    <Flash f={flash} />
    <div className="card"><table><thead><tr><th>Product</th><th className="n">Per carton</th><th className="n">Cartons</th><th className="n">Units</th><th className="n">Expected</th><th className="n">No barcode? Add cartons by hand</th></tr></thead>
      <tbody>{on.map((l) => <tr key={l.sku} data-testid={`count-${l.sku}`}><td><div className="row"><button type="button" className="picbtn" aria-label={`Photo of ${l.name}`} onClick={() => onPhoto(l.sku)}><Pic src={l.image} /></button><div><div className="strong">{l.name}</div><div className="muted small">{l.sku}</div></div></div></td><td className="n">{by(l).length > 1 ? by(l).map((x) => num(x.qty)).join(', ') : l.units ? num(l.units) : '?'}</td><td className="n strong">{num(cartons(l))}</td><td className="n strong">{num(units(l))}</td><td className="n">{l.expected ? num(l.expected - l.already) : <span className="muted">not booked</span>}</td>
        <td className="n"><div className="row" style={{ justifyContent: 'flex-end' }}><input className="input" style={{ width: 80 }} inputMode="numeric" aria-label={`Cartons of ${l.name}`} value={hand[l.sku] || ''} onChange={(e) => setHand({ ...hand, [l.sku]: digits(e.target.value) })} data-testid={`hand-${l.sku}`} /><button className="btn sm" disabled={c.busy || !source || !(Number(hand[l.sku]) > 0)} onClick={async () => { const k = Number(hand[l.sku]); setHand({ ...hand, [l.sku]: '' }); await send({ sku: l.sku, cartons: k, qty: qty || undefined }); }} data-testid={`hand-go-${l.sku}`}>Add</button></div></td></tr>)}</tbody></table></div>
    {r.last.length > 0 && <div className="card"><div className="head"><h3>Last cartons</h3></div><table><tbody>{r.last.map((x) => <tr key={x.id}><td className="muted">{when(x.at)}</td><td>{x.sku}</td><td className="muted">{KIND[x.source]?.[0]}</td><td className="n strong">{num(x.qty)}</td><td className="muted">{x.user_name}</td><td className="n"><button className="linkbtn" onClick={() => act('rcv_drop', { carton_id: x.id })}>Remove</button></td></tr>)}</tbody></table></div>}
    {ask?.t === 'over' && <Modal title="More than expected" onClose={() => setAsk(null)} foot={<><button className="btn" onClick={() => setAsk(null)} data-testid="over-cancel">Do not count it</button><button className="btn primary" onClick={answer} data-testid="over-ok">Count it anyway</button></>}><div>This delivery expects <b>{num(ask.expected)}</b> of {ask.name} and already has <b>{num(ask.received)}</b>. This would make <b>{num(ask.received + ask.qty)}</b>.</div><div className="muted">If this carton was already scanned, do not count it.</div></Modal>}
    {ask?.t === 'units' && <Modal title="How many are in this carton?" onClose={() => setAsk(null)} foot={<><button className="btn" onClick={() => setAsk(null)}>Cancel</button><button className="btn primary" disabled={!(Number(v) > 0)} onClick={answer} data-testid="ask-ok">Save and count it</button></>}><label className="field">Units per carton<input inputMode="numeric" autoFocus value={v} onChange={(e) => setV(digits(e.target.value))} data-testid="ask-units" /></label></Modal>}
    {ask?.t === 'add' && <Modal title={`${ask.sku} is not on this receival`} onClose={() => setAsk(null)} foot={<><button className="btn" onClick={() => setAsk(null)}>Leave it out</button><button className="btn primary" onClick={answer} data-testid="ask-ok">Add it</button></>}><div>Add it if it is really in this shipment.</div></Modal>}
    {ask?.t === 'new' && <Modal title="New barcode" onClose={() => setAsk(null)} foot={<><button className="btn" onClick={() => setAsk(null)}>Cancel</button><button className="btn primary" disabled={!pick || !(Number(v) > 0)} onClick={answer} data-testid="ask-ok">Save to WMS</button></>}><div className="muted">"{ask.code}" has not been scanned before. Say what it is once. It is saved in ShipHero, this carton is counted, and it works from then on.</div>
      <div className="locs">{on.map((l) => <button key={l.sku} className={`loc${pick === l.sku ? ' on' : ''}`} onClick={() => { setPick(l.sku); if (!v && l.units) setV(String(l.units)); }}>{l.name}<small>{l.sku}</small></button>)}</div><label className="field" style={{ width: 200 }}>Units in this carton<input inputMode="numeric" value={v} onChange={(e) => setV(digits(e.target.value))} data-testid="ask-units" /></label></Modal>}
    {end && <Modal title="Complete the count" onClose={() => setEnd(null)} foot={<><button className="btn" onClick={() => setEnd(null)}>Keep counting</button><button className="btn primary" disabled={end.final === null || c.busy} onClick={finish} data-testid="count-confirm">Complete count</button></>}>
      <div><b>{many(r.cartons, 'carton')}, {num(r.units)} units</b> counted.</div>
      {(less.length > 0 || more.length > 0) && <><div className="flash warn" style={{ padding: '12px 16px' }}><div>{[...less.map((l) => `${l.name}: ${num(l.expected - l.already - units(l))} short`), ...more.map((l) => `${l.name}: none counted`)].join(' · ')}</div></div>
        <div className="grid2"><button type="button" className={`choice${end.final === false ? ' on' : ''}`} onClick={() => setEnd({ ...end, final: false })} data-testid="more-coming"><b>More is coming</b><span>Keep the delivery open</span></button><button type="button" className={`choice${end.final ? ' on' : ''}`} onClick={() => setEnd({ ...end, final: true })} data-testid="all-here"><b>This is all of it</b><span>Close it short</span></button></div></>}
      {!ctx.client.test && <label className="row"><input type="checkbox" checked={end.bill} onChange={(e) => setEnd({ ...end, bill: e.target.checked })} style={{ width: 20, height: 20 }} /> Log the receiving charge for {ctx.client.name}</label>}
      <div className="muted small">Next, scan the location it goes to and press Save to WMS. That finishes the receival{ctx.client.test ? '' : ` and emails ${ctx.client.name}`}.</div></Modal>}
  </>);
}

function PutStep({ ctx, r, act, setR, flash, setFlash, onRecount }) {
  const acct = ctx.client.id; const [picks, setPicks] = useState({}); const [loc, setLoc] = useState(false); const [to, setTo] = useState(null); const [key, setKey] = useState(newKey); const [stuck, setStuck] = useState(false); const [looking, setLooking] = useState(false);
  const wait = r.counts.filter((x) => x.waiting > 0); const id = (x) => `${x.sku}|${x.qty}`; const name = (s) => r.lines.find((l) => same(l.sku, s))?.name || s; const n = Object.values(picks).reduce((t, x) => t + (Number(x) || 0), 0); const left = wait.reduce((t, x) => t + x.waiting, 0);
  useUnsaved(!!to);
  const done = (x) => { setPicks({}); setTo(null); setKey(newKey()); setStuck(false); beep(true); setR(x.receival); setFlash({ kind: 'ok', big: num(x.put.units), title: `${many(x.put.cartons, 'carton')} at ${x.put.location}`, text: `${many(x.receival.waiting, 'carton')} left to put away` }); };
  const put = (l) => { if (stuck) { beep(false); return setFlash({ kind: 'warn', title: 'Press Save to WMS first', text: 'The last save did not finish.' }); } beep(true); setTo(l); setFlash({ kind: 'ok', title: `To ${l.name}`, text: 'Press Save to WMS to put it into stock.' }); };
  const save = async () => {
    setLooking(true);
    try { done(await call('rcv_put', { account: acct, id: r.id, key, location_id: to.id, location: to.name, picks: n ? wait.filter((x) => Number(picks[id(x)]) > 0).map((x) => ({ sku: x.sku, qty: x.qty, cartons: Number(picks[id(x)]) })) : undefined })); }
    catch (e) { beep(false); const off = !!e.data?.offline; setStuck(off); if (!off) { setKey(newKey()); act('rcv_get', {}, true); } setFlash({ kind: 'bad', title: e.message, text: off ? 'Press Save to WMS again. It will not count twice.' : undefined }); }
    finally { setLooking(false); }
  };
  const onScan = async (code) => {
    const l = ctx.locations.find((x) => same(x.name, code)); if (l) return put(l);
    if (to) { beep(false); return setFlash({ kind: 'warn', title: 'Save this one first', text: 'Press Save to WMS, then scan the next cartons.' }); }
    setLooking(true);
    try {
      const x = await call('scan', { account: acct, code }); if (x.kind === 'location') return put(x.location);
      const mine = wait.filter((y) => same(y.sku, x.product.sku)); const g = (x.kind === 'case' && mine.find((y) => y.qty === x.qty)) || (mine.length === 1 ? mine[0] : null);
      if (!g) { beep(false); return setFlash({ kind: 'bad', title: `No ${x.product.name} left to put away` }); }
      const k = (Number(picks[id(g)]) || 0) + 1; if (k > g.waiting) { beep(false); return setFlash({ kind: 'bad', title: `Only ${many(g.waiting, 'carton')} of ${x.product.name} left` }); }
      beep(true); setPicks({ ...picks, [id(g)]: String(k) }); setFlash({ kind: 'ok', big: num(k), title: x.product.name, text: 'Picked. Scan more, or scan the location for these.' });
    } catch (e) { beep(false); setFlash({ kind: 'bad', title: e.message }); } finally { setLooking(false); }
  };
  return (<>
    <ScanBox onScan={onScan} busy={looking} placeholder={to ? 'Press Save to WMS' : n ? `Scan the location for ${many(n, 'carton')}` : left === 1 ? 'Scan the location it goes to' : `Scan the location for all ${num(left)} cartons`} />
    {to && <SaveBar title={`${n ? many(n, 'carton') : left === 1 ? '1 carton' : `All ${num(left)} cartons`} to ${to.name}`} busy={looking} onSave={save} onClear={stuck ? undefined : () => { setTo(null); setFlash(null); }} warn={stuck ? 'The connection dropped. Press Save to WMS again. It will not count twice.' : !n || n === left ? `Saving finishes the receival${ctx.client.test ? '' : ` and emails ${ctx.client.name}`}.` : undefined} />}
    <div className="row wrap between"><div className="row wrap"><button className="btn" disabled={looking || stuck} onClick={() => setLoc(true)} data-testid="put-pick">{to ? 'Change the location' : 'Pick the location'}</button>{n > 0 && !stuck && <button className="linkbtn" onClick={() => setPicks({})}>Clear picked cartons</button>}</div>{!r.put.length && !stuck && <button className="linkbtn" disabled={looking} onClick={onRecount} data-testid="recount">Back to counting</button>}</div>
    <Flash f={flash} />
    <div className="card"><div className="head"><h3>To put away</h3><span className="muted small">Going to more than one location? Scan or type the cartons for each one first.</span></div>
      <table><thead><tr><th>Product</th><th className="n">Per carton</th><th className="n">Cartons left</th><th className="n">For this location</th></tr></thead><tbody>{wait.map((x) => <tr key={id(x)}><td><div className="strong">{name(x.sku)}</div><div className="muted small">{x.sku}</div></td><td className="n">{num(x.qty)}</td><td className="n strong">{num(x.waiting)}</td><td className="n"><input className="input" style={{ width: 90 }} inputMode="numeric" aria-label={`Cartons of ${name(x.sku)} for this location`} placeholder={n ? '0' : 'All'} disabled={stuck} value={picks[id(x)] || ''} onChange={(e) => setPicks({ ...picks, [id(x)]: digits(e.target.value) })} data-testid={`put-${x.sku}`} /></td></tr>)}</tbody></table></div>
    {r.put.length > 0 && <Away r={r} name={name} />}
    {loc && <LocPicker title={n ? `Where do these ${num(n)} go?` : 'Where does it all go?'} locations={ctx.locations} onPick={(l) => { setLoc(false); put(l); }} onClose={() => setLoc(false)} />}
  </>);
}
const Away = ({ r, name }) => <div className="card"><div className="head"><h3>Put away</h3></div><table><tbody>{r.put.map((x) => <tr key={`${x.location}-${x.sku}`}><td className="strong">{x.location}</td><td>{name(x.sku)}</td><td className="n">{many(x.cartons, 'carton')}</td><td className="n strong">{num(x.units)}</td></tr>)}</tbody></table></div>;

function Done({ ctx, r, busy, flash, onRetry, onBack }) {
  const name = (s) => r.lines.find((l) => same(l.sku, s))?.name || s;
  return (
    <div className="stack" data-testid="rcv-done">
      <div className="flash ok"><div className="big">{num(r.units)}</div><div className="grow"><div className="t">{r.number}: receival complete</div><div className="muted">{many(r.cartons, 'carton')} put away{r.damaged ? ' · damage noted' : ''}{r.final ? '' : ' · the delivery stays open for the rest'}</div>{r.emailed_to && <div className="muted">Emailed {r.emailed_to}</div>}</div><button className="btn primary" onClick={onBack} data-testid="rcv-back">Next delivery</button></div>
      {r.problems.length > 0 && <div className="flash warn"><div className="grow">{r.problems.map((p) => <div className="t" key={p}>{p}</div>)}<div className="muted">The stock is saved. Only this part is left.</div></div><button className="btn" disabled={busy} onClick={onRetry} data-testid="rcv-retry">Try again</button></div>}
      <Flash f={flash} />
      <Away r={r} name={name} />
    </div>);
}
