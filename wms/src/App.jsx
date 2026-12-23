// ShipBay WMS (2026-12-22). The floor screens: Today, Receive, Scan out, Pack, Products, Activity.
// ShipHero keeps the stock; every change here is one call to the `wms` function and can be undone from Activity.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, call, newKey, takeHandoff } from './api.js';
import { useStationLock, LockScreen } from './stationLock.jsx';
import Floor from './Floor.jsx';
import Receive from './Receive.jsx';
import Carry from './Carry.jsx';
import { num, when, ACTION, beep, Icon, ICONS, Modal, ScanBox, Flash, ShelfChip, LocPicker, useCommit, printLabels, NewProduct, SaveBar, saveList, useUnsaved, LabelSheet } from './ui.jsx';
import logo from './logo-horizontal.svg';

/* ───────────────────────── Today ───────────────────────── */
function Today({ ctx, go }) {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  useEffect(() => {
    let on = true; setD(null); setErr('');
    Promise.all([call('pos', { account: ctx.client.id }), call('drops', { account: ctx.client.id }), call('log', { account: ctx.client.id, limit: 8 })])
      .then(([p, dr, l]) => on && setD({ pos: p.pos, drops: dr.drops, log: l.log })).catch((e) => on && setErr(e.message));
    return () => { on = false; };
  }, [ctx.client.id]);
  if (err) return <div className="card"><div className="empty err">{err}</div></div>;
  if (!d) return <div className="card"><div className="empty">Loading…</div></div>;
  return (
    <div className="stack">
      <div className="card">
        <div className="head"><h3>Deliveries to receive</h3><span className="muted small">{num(d.pos.length)} open</span></div>
        {d.pos.length ? (
          <table><thead><tr><th>Delivery</th><th>What</th><th className="n">Received</th><th /></tr></thead>
            <tbody>{d.pos.map((p) => { const e = p.lines.reduce((s, l) => s + l.expected, 0), r = p.lines.reduce((s, l) => s + l.received, 0); return (
              <tr key={p.id} className={ctx.can('receive') ? 'click' : ''} onClick={() => ctx.can('receive') && go('receive', { po: p.id })}>
                <td className="strong">{p.number}</td><td className="muted">{p.lines.map((l) => l.name || l.sku).slice(0, 3).join(', ')}{p.lines.length > 3 ? ` +${p.lines.length - 3}` : ''}</td>
                <td className="n">{num(r)} of {num(e)}</td><td style={{ width: 160 }}><div className="bar"><i style={{ width: `${Math.min(100, e ? (r / e) * 100 : 0)}%` }} /></div></td>
              </tr>); })}</tbody></table>
        ) : <div className="empty">Nothing is waiting to be received.</div>}
      </div>
      {d.drops.length > 0 && (
        <div className="card">
          <div className="head"><h3>Drops being packed</h3>{ctx.can('pack') && <button className="linkbtn" onClick={() => go('pack')}>Open Pack</button>}</div>
          <table><tbody>{d.drops.map((x) => (
            <tr key={x.id} className={ctx.can('pack') ? 'click' : ''} onClick={() => ctx.can('pack') && go('pack')}><td className="strong">{x.label}</td><td className="n">{num(x.packed)} of {num(x.qty)} boxes</td>
              <td style={{ width: 200 }}><div className="bar"><i style={{ width: `${Math.min(100, (x.packed / x.qty) * 100)}%` }} /></div></td></tr>))}</tbody></table>
        </div>
      )}
      <div className="card">
        <div className="head"><h3>Latest on the floor</h3><button className="linkbtn" onClick={() => go('activity')}>All activity</button></div>
        {d.log.length ? <LogTable rows={d.log} /> : <div className="empty">No scans yet for {ctx.client.name}.</div>}
      </div>
    </div>
  );
}
function LogTable({ rows, onUndo }) {
  return (
    <table><thead><tr><th>When</th><th>What</th><th>Product</th><th className="n">Units</th><th>Where</th><th>Who</th>{onUndo && <th />}</tr></thead>
      <tbody>{rows.map((l) => (
        <tr key={l.id} className={l.undone_at ? 'undone' : ''}>
          <td className="muted">{when(l.at)}</td><td className="strong">{ACTION[l.action] || l.action}{l.status === 'failed' && <> <span className="pill bad">did not go through</span></>}</td>
          <td>{l.sku || l.ref}</td><td className="n">{l.qty != null ? num(l.qty) : ''}</td><td>{l.location || l.ref || ''}</td><td className="muted">{l.user_name}</td>
          {onUndo && <td className="n">{l.status === 'done' && !l.undone_at && l.action !== 'po_close' && l.can_undo !== false ? <button className="btn sm" onClick={() => onUndo(l.id)}>Undo</button> : l.undone_at ? <span className="pill muted">undone</span> : null}</td>}
        </tr>))}</tbody></table>
  );
}

/* ───────────────────────── Scan out / Put back ───────────────────────── */
const REASONS = ['Damaged', 'Missing or miscounted', 'Sent back to the client', 'Sample', 'Other'];
/** Moving stock, and taking it off stock for a reason other than packing. Packing scans out on the Pack page. */
function MoveOut({ ctx }) {
  const tabs = [ctx.can('move') && ['move', 'Move'], ctx.can('scan') && ['scan_out', 'Take out'], ctx.can('scan') && ['put_back', 'Put back']].filter(Boolean); const [tab, setTab] = useState(tabs[0]?.[0]);
  return (
    <div className="stack">
      <div className="seg" style={{ justifySelf: 'start' }}>{tabs.map(([k, t]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} data-testid={`mode-${k}`}>{t}</button>)}</div>
      {tab === 'move' ? <Carry ctx={ctx} /> : tab && <ScanOut key={tab} ctx={ctx} mode={tab} />}
    </div>
  );
}
function ScanOut({ ctx, mode }) {
  const acct = ctx.client.id; const out = mode === 'scan_out';
  const [why, setWhy] = useState(''); const [shelf, setShelf] = useState(null); const [flash, setFlash] = useState(null); const [qty, setQty] = useState(''); const [list, setList] = useState([]);
  const [pick, setPick] = useState(null); const [recent, setRecent] = useState([]); const [busy, setBusy] = useState(false); const [stuck, setStuck] = useState(false);
  useUnsaved(list.length > 0);
  const bad = (title, text) => { beep(false); setFlash({ kind: 'bad', title, text }); };
  const add = (p, code, n, l) => {
    if (out) { const have = (p.locations.find((x) => x.id === l.id)?.qty || 0) - list.filter((x) => x.sku === p.sku && x.shelf.id === l.id).reduce((t, x) => t + x.qty, 0); if (n > have) return bad(`${l.name} only has ${num(have)} more of ${p.name}`, 'For a part carton, type its count first.'); }
    beep(true); setQty(''); setList((x) => [...x, { key: newKey(), sku: p.sku, code, qty: n, shelf: { id: l.id, name: l.name }, note: out ? why : undefined, text: `${num(n)} ${p.name} ${out ? 'off' : 'back onto'} ${l.name}${out ? `, ${why.toLowerCase()}` : ''}` }]);
    setFlash({ kind: 'ok', big: `${out ? '−' : '+'}${num(n)}`, image: p.image || null, title: `${p.name} ${out ? 'off' : 'back onto'} ${l.name}`, text: 'Scan more, or press Save to WMS.' });
  };
  const onScan = async (code) => {
    if (stuck) return bad('Press Save to WMS first', 'The last save did not finish.');
    setBusy(true);
    try {
      const l = ctx.locations.find((x) => x.name.toLowerCase() === code.toLowerCase()); const r = l ? { kind: 'location', location: l } : await call('scan', { account: acct, code });
      if (r.kind === 'location') {
        if (pick) { const w = pick; setPick(null); if (out && !w.list.some((x) => x.id === r.location.id)) return bad(`None of it is on ${r.location.name}`); return add(w.p, w.code, w.n, r.location); }
        setShelf(r.location); beep(true); return setFlash({ kind: 'ok', title: `Shelf ${r.location.name}`, text: out ? 'Now scan the carton leaving stock.' : 'Now scan what is going back.' });
      }
      const p = r.product, n = Number(qty) || r.qty, here = p.locations.filter((x) => x.qty > 0);
      if (out && !here.length) return bad(`No ${p.name} in stock`, 'ShipHero shows none on any shelf.');
      const at = out ? (shelf ? here.find((x) => x.id === shelf.id) : here.length === 1 ? here[0] : null) : shelf || (here.length === 1 ? here[0] : null);
      if (at) return add(p, code, n, at);
      beep(true); setPick({ code, p, n, list: here.length ? here : ctx.locations, note: out && shelf ? `None of it is on ${shelf.name}.` : undefined });
    } catch (e) { bad(e.message, e.data?.unknown ? 'Set the carton code on the product in Products, then scan again.' : undefined); } finally { setBusy(false); }
  };
  const log = (done) => setRecent((x) => [...done.map(({ it, r }) => ({ id: r.log?.id, at: new Date().toISOString(), action: mode, sku: it.sku, qty: it.qty, location: it.shelf.name, ref: it.note, user_name: ctx.user, status: 'done' })).reverse(), ...x].slice(0, 20));
  const save = async () => {
    setBusy(true);
    try { const done = await saveList(list, setList, (it) => call('quick', { account: acct, mode, code: it.sku, qty: it.qty, shelf: it.shelf, note: it.note, key: it.key })); setStuck(false); log(done); beep(true); setFlash({ kind: 'ok', big: num(done.reduce((t, x) => t + x.it.qty, 0)), title: `Saved to WMS`, text: `${num(done.length)} ${done.length === 1 ? 'scan' : 'scans'} ${out ? 'taken off stock' : 'put back'}` }); }
    catch (e) { log(e.done || []); setStuck(!!e.data?.offline); bad(e.message, e.data?.offline ? 'Press Save to WMS again. It will not count twice.' : 'The rest is still waiting to be saved.'); } finally { setBusy(false); }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); setRecent((x) => x.map((l) => (l.id === id ? { ...l, undone_at: new Date().toISOString() } : l))); setFlash({ kind: 'warn', title: 'Undone', text: 'Stock is back where it was.' }); } catch (e) { setFlash({ kind: 'bad', title: e.message }); } };
  return (
    <div className="stack">
      <div className="row wrap between">
        {out ? <label className="field" style={{ width: 280 }}>Why is it leaving?<select value={why} onChange={(e) => setWhy(e.target.value)} data-testid="why"><option value="">Pick a reason</option>{REASONS.map((x) => <option key={x}>{x}</option>)}</select></label> : <span />}
        <ShelfChip shelf={shelf} locations={ctx.locations} onPick={setShelf} />
      </div>
      <ScanBox onScan={onScan} busy={busy} disabled={out && !why} placeholder={out ? (why ? 'Scan the carton leaving stock' : 'Pick a reason first') : 'Scan what is going back'} hint="One scan is a whole carton" />
      <div className="row wrap"><label className="field" style={{ width: 240 }}>Not a full carton? Type the count, then scan<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Full carton" data-testid="qty" /></label></div>
      {list.length > 0 && <SaveBar title={`${num(list.length)} ${list.length === 1 ? 'scan' : 'scans'} to save`} rows={list} busy={busy} onSave={save} warn={stuck ? 'The connection dropped. Press Save to WMS again. It will not count twice.' : undefined} onRemove={stuck ? undefined : (i) => setList(list.filter((_, j) => j !== i))} />}
      <Flash f={flash} />
      {recent.length > 0 && <div className="card"><div className="head"><h3>Saved this session</h3></div><LogTable rows={recent} onUndo={undo} /></div>}
      {pick && <LocPicker title={`${out ? 'Take' : 'Put'} ${num(pick.n)} ${pick.p.name} ${out ? 'off' : 'onto'} which shelf?`} note={pick.note} locations={pick.list} onPick={(l) => { const w = pick; setPick(null); add(w.p, w.code, w.n, l); }} onClose={() => setPick(null)} />}
    </div>
  );
}

/* ───────────────────────── Pack ───────────────────────── */
function Pack({ ctx }) {
  const acct = ctx.client.id; const [drops, setDrops] = useState(null); const [n, setN] = useState({}); const [msg, setMsg] = useState(null); const c = useCommit();
  useEffect(() => { setDrops(null); setMsg(null); call('drops', { account: acct }).then((r) => setDrops(r.drops)).catch((e) => { setDrops([]); setMsg({ kind: 'bad', title: e.message }); }); }, [acct]);
  const log = async (d) => {
    const q = Math.round(Number(n[d.id])); if (!(q > 0)) return;
    try { const r = await c.run('pack_log', { account: acct, drop_id: d.id, qty: q }); setDrops(r.drops); setN({ ...n, [d.id]: '' }); beep(true); setMsg({ kind: 'ok', big: `+${num(q)}`, title: `${d.label}: batch logged`, logId: r.log?.id }); }
    catch (e) { beep(false); setMsg({ kind: 'bad', title: e.message }); }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); const r = await call('drops', { account: acct }); setDrops(r.drops); setMsg({ kind: 'warn', title: 'Batch taken back' }); } catch (e) { setMsg({ kind: 'bad', title: e.message }); } };
  return (
    <div className="stack">
      <Carry ctx={ctx} prep />
      <h2 style={{ marginTop: 12 }}>Boxes packed</h2>
      <Flash f={msg} onUndo={undo} />
      {!drops && <div className="card"><div className="empty">Loading…</div></div>}
      {drops && !drops.length && <div className="card"><div className="empty">No drop is set up for {ctx.client.name}.</div></div>}
      {(drops || []).map((d) => { const can = d.parts.length ? Math.min(...d.parts.map((p) => Math.floor(p.on_hand / p.per))) : 0; const left = Math.max(0, d.qty - d.packed); return (
        <div className="card" key={d.id} data-testid={`drop-${d.id}`}>
          <div className="head"><div><h3>{d.label}</h3><div className="muted small">{d.order_number} · one box is {d.parts.map((p) => `${p.per} ${p.name}`).join(' + ')}</div></div>
            <div className="right"><div className="bignum">{num(d.packed)}<span className="muted" style={{ fontSize: 18, fontWeight: 600 }}> of {num(d.qty)}</span></div><div className="muted small">{num(left)} boxes to go</div></div></div>
          <div className="body stack">
            <div className={`bar${d.packed > d.qty ? ' over' : ''}`}><i style={{ width: `${Math.min(100, (d.packed / d.qty) * 100)}%` }} /></div>
            <div className="row wrap"><label className="field" style={{ width: 220 }}>Boxes shipped in this batch<input inputMode="numeric" value={n[d.id] || ''} onChange={(e) => setN({ ...n, [d.id]: e.target.value.replace(/\D/g, '') })} onKeyDown={(e) => e.key === 'Enter' && log(d)} placeholder="0" data-testid={`boxes-${d.id}`} /></label>
              <button className="btn primary" style={{ alignSelf: 'flex-end' }} disabled={c.busy || !(Number(n[d.id]) > 0)} onClick={() => log(d)} data-testid={`log-${d.id}`}>Log batch</button></div>
            <table><thead><tr><th>Part</th><th className="n">On the shelves</th><th className="n">Covers</th></tr></thead><tbody>{d.parts.map((p) => { const cov = Math.floor(p.on_hand / p.per); return (
              <tr key={p.sku}><td><div className="strong">{p.name}</div><div className="muted small">{p.sku}</div></td><td className="n">{num(p.on_hand)}</td><td className="n"><span className={`pill ${cov >= left ? 'ok' : cov > 0 ? 'warn' : 'bad'}`}>{num(cov)} boxes</span></td></tr>); })}</tbody></table>
            <div className="muted small">Unopened stock covers {num(can)} more boxes. Logging a batch records what shipped; stock goes down when a carton is scanned out at a prep station.</div>
          </div>
        </div>); })}
    </div>
  );
}

/* ───────────────────────── Products ───────────────────────── */
function Products({ ctx }) {
  const acct = ctx.client.id; const [list, setList] = useState(null); const [q, setQ] = useState(''); const [open, setOpen] = useState(null); const [make, setMake] = useState(null); const [err, setErr] = useState('');
  const load = useCallback(() => call('products', { account: acct }).then((r) => setList(r.products)).catch((e) => { setList([]); setErr(e.message); }), [acct]);
  useEffect(() => { setList(null); setErr(''); load(); }, [load]);
  const shown = useMemo(() => (list || []).filter((p) => `${p.sku} ${p.name}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => (b.on_hand > 0) - (a.on_hand > 0) || String(a.name).localeCompare(String(b.name))), [list, q]);
  return (
    <div className="stack">
      <div className="row wrap"><input className="input grow" placeholder="Find a product by name or SKU" value={q} onChange={(e) => setQ(e.target.value)} data-testid="find" />
        {ctx.can('products') && <><button className="btn" onClick={() => setMake('product')} data-testid="new-product">New product</button><button className="btn" onClick={() => setMake('kit')}>New kit</button></>}</div>
      {err && <div className="err">{err}</div>}
      <div className="card">
        {!list ? <div className="empty">Loading…</div> : shown.length ? (
          <table><thead><tr><th>Product</th><th className="n">In the building</th><th>Carton</th></tr></thead>
            <tbody>{shown.slice(0, 200).map((p) => (
              <tr key={p.sku} className="click" onClick={() => setOpen(p.sku)}><td><div className="row">{p.image ? <img className="thumb" src={p.image} alt="" loading="lazy" /> : <div className="thumb" />}<div><div className="strong">{p.name}</div><div className="muted small">{p.sku}</div></div></div></td>
                <td className="n strong">{num(p.on_hand)}</td><td>{p.cases.length ? p.cases.map((c) => `${num(c.qty)} per carton`).filter((v, i, a) => a.indexOf(v) === i).join(', ') : <span className="muted">not set</span>}</td></tr>))}</tbody></table>
        ) : <div className="empty">No product matches.</div>}
      </div>
      {open && <ProductCard ctx={ctx} sku={open} onClose={() => { setOpen(null); load(); }} />}
      {make === 'product' && <NewProduct ctx={ctx} onClose={() => setMake(null)} onDone={(sku) => { setMake(null); load(); setOpen(sku); }} />}
      {make === 'kit' && <NewKit ctx={ctx} onClose={() => setMake(null)} onDone={(sku) => { setMake(null); load(); setOpen(sku); }} />}
    </div>
  );
}
function ProductCard({ ctx, sku, onClose }) {
  const acct = ctx.client.id; const [p, setP] = useState(null); const [err, setErr] = useState(''); const [cases, setCases] = useState([]); const [labels, setLabels] = useState('4'); const [mv, setMv] = useState({ from: '', to: '', qty: '' }); const [busy, setBusy] = useState(false); const [note, setNote] = useState('');
  const take = (x) => { setP(x); setCases(x.cases.length ? x.cases.map((c) => ({ barcode: c.barcode, qty: String(c.qty) })) : [{ barcode: '', qty: '' }]); setMv((m) => ({ ...m, from: x.locations[0]?.id || '' })); };
  useEffect(() => { call('product', { account: acct, sku }).then((r) => take(r.product)).catch((e) => setErr(e.message)); }, [acct, sku]);
  const act = async (fn, okNote) => { setBusy(true); setErr(''); setNote(''); try { const r = await fn(); if (r.product) take(r.product); setNote(okNote); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const saveCases = () => act(() => call('product_save', { account: acct, sku: p.sku, cases: cases.filter((c) => c.barcode.trim() && Number(c.qty) > 0).map((c) => ({ barcode: c.barcode.trim(), qty: Number(c.qty) })) }), 'Carton codes saved.');
  const move = () => { const f = p.locations.find((l) => l.id === mv.from), t = ctx.locations.find((l) => l.id === mv.to); return act(() => call('move', { account: acct, sku: p.sku, qty: Number(mv.qty), from_id: mv.from, to_id: mv.to, from: f?.name, to: t?.name, key: newKey() }), `Moved ${num(mv.qty)} to ${t?.name}.`).then(() => setMv((m) => ({ ...m, qty: '' }))); };
  return (
    <Modal title={p ? p.name : 'Loading…'} onClose={onClose} wide foot={<button className="btn" onClick={onClose}>Done</button>}>
      {err && <div className="err">{err}</div>}{note && <div className="pill ok" style={{ justifySelf: 'start' }}>{note}</div>}
      {p && <>
        <div className="row">{p.image ? <img className="thumb lg" src={p.image} alt="" /> : <div className="thumb lg" />}<div><div className="muted">{p.sku}{p.kit ? ' · kit' : ''}</div><div className="bignum">{num(p.on_hand)}</div><div className="muted small">in the building</div></div></div>
        {p.kit ? <div><h3>One of these is</h3><div className="muted">{p.parts.map((k) => `${k.qty} × ${k.sku}`).join(' + ') || 'no parts yet'}</div></div> : <>
          <div><h3>Where it is</h3>{p.locations.length ? <div className="locs" style={{ marginTop: 8 }}>{p.locations.map((l) => <div className="loc" key={l.id}>{l.name}<small>{num(l.qty)} here</small></div>)}</div> : <div className="muted">Not on any shelf.</div>}</div>
          <div><h3>Carton codes</h3><div className="muted small" style={{ marginBottom: 8 }}>The barcode on the carton and how many are inside. One scan of it counts that many.</div>
            {cases.map((c, i) => <div className="row" key={i} style={{ marginBottom: 8 }}><input className="input grow" placeholder="Barcode on the carton" readOnly={!ctx.can('products')} value={c.barcode} onChange={(e) => setCases(cases.map((x, j) => (j === i ? { ...x, barcode: e.target.value } : x)))} data-testid={`case-code-${i}`} />
              <input className="input" style={{ width: 130 }} inputMode="numeric" placeholder="Per carton" readOnly={!ctx.can('products')} value={c.qty} onChange={(e) => setCases(cases.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} data-testid={`case-qty-${i}`} />
              {c.barcode && Number(c.qty) > 0 && <button className="btn sm" onClick={() => printLabels(c.barcode.trim(), p.name.slice(0, 34), `${p.sku} · CARTON QTY ${c.qty}`, Number(labels) || 1)}>Print labels</button>}</div>)}
            <div className="row wrap">{ctx.can('products') && <button className="linkbtn" onClick={() => setCases([...cases, { barcode: '', qty: '' }])}>Add another carton size</button>}<span className="grow" />
              <label className="row small muted">Labels to print<input className="input" style={{ width: 80, height: 36 }} inputMode="numeric" value={labels} onChange={(e) => setLabels(e.target.value.replace(/\D/g, ''))} /></label>
              {ctx.can('products') && <button className="btn primary sm" disabled={busy} onClick={saveCases} data-testid="save-cases">Save to WMS</button>}</div></div>
          {ctx.can('move') && p.locations.length > 0 && <div><h3>Move stock</h3><div className="row wrap" style={{ marginTop: 8 }}>
            <select className="input" style={{ width: 190 }} value={mv.from} onChange={(e) => setMv({ ...mv, from: e.target.value })}>{p.locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({num(l.qty)})</option>)}</select><span className="muted">to</span>
            <select className="input" style={{ width: 170 }} value={mv.to} onChange={(e) => setMv({ ...mv, to: e.target.value })} data-testid="move-to"><option value="">Shelf…</option>{ctx.locations.filter((l) => l.id !== mv.from).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            <input className="input" style={{ width: 120 }} inputMode="numeric" placeholder="How many" value={mv.qty} onChange={(e) => setMv({ ...mv, qty: e.target.value.replace(/\D/g, '') })} data-testid="move-qty" />
            <button className="btn sm" disabled={busy || !mv.to || !(Number(mv.qty) > 0)} onClick={move} data-testid="move-go">Save to WMS</button></div></div>}
        </>}
      </>}
    </Modal>
  );
}
function NewKit({ ctx, onClose, onDone }) {
  const [f, setF] = useState({ sku: '', name: '' }); const [parts, setParts] = useState([{ sku: '', qty: '1' }, { sku: '', qty: '1' }]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await call('kit_save', { account: ctx.client.id, sku: f.sku.trim(), name: f.name.trim(), parts: parts.filter((p) => p.sku.trim()).map((p) => ({ sku: p.sku.trim(), qty: Number(p.qty) || 1 })) }); onDone(f.sku.trim()); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <Modal title={`New kit for ${ctx.client.name}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.sku.trim()} onClick={save}>Save to WMS</button></>}>
      <div className="muted small">A kit is what one order line stands for: the SKU the order uses, and the parts that go in the box. To add parts to a kit that exists, enter its SKU.</div>
      <div className="grid2"><label className="field">Kit SKU<input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} autoFocus /></label><label className="field">Name (new kits)<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label></div>
      {parts.map((p, i) => <div className="row" key={i}><input className="input grow" placeholder="Part SKU" value={p.sku} onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)))} /><input className="input" style={{ width: 110 }} inputMode="numeric" placeholder="Per box" value={p.qty} onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} /></div>)}
      <button className="linkbtn" style={{ justifySelf: 'start' }} onClick={() => setParts([...parts, { sku: '', qty: '1' }])}>Add a part</button>{err && <div className="err">{err}</div>}
    </Modal>
  );
}

/* ───────────────────────── Activity ───────────────────────── */
function Activity({ ctx }) {
  const acct = ctx.client.id; const [rows, setRows] = useState(null); const [err, setErr] = useState('');
  const load = useCallback(() => call('log', { account: acct, limit: 150 }).then((r) => setRows(r.log)).catch((e) => { setRows([]); setErr(e.message); }), [acct]);
  useEffect(() => { setRows(null); setErr(''); load(); }, [load]);
  const undo = async (id) => { setErr(''); try { await call('undo', { account: acct, log_id: id }); load(); } catch (e) { setErr(e.message); } };
  return (
    <div className="stack">{err && <div className="flash bad"><div className="t">{err}</div></div>}
      <div className="card">{!rows ? <div className="empty">Loading…</div> : rows.length ? <LogTable rows={rows} onUndo={undo} /> : <div className="empty">Nothing yet for {ctx.client.name}.</div>}</div></div>
  );
}

/* ───────────────────────── Shell ───────────────────────── */
function SignIn({ note }) {
  const [f, setF] = useState({ email: '', password: '' }); const [err, setErr] = useState(note || ''); const [busy, setBusy] = useState(false);
  const go = async (e) => { e.preventDefault(); setBusy(true); setErr(''); const { error } = await supabase.auth.signInWithPassword({ email: f.email.trim(), password: f.password }); if (error) setErr(error.message === 'Invalid login credentials' ? 'That email and password do not match.' : error.message); setBusy(false); };
  return (
    <div className="signin"><form className="card" onSubmit={go}>
      <img src={logo} alt="ShipBay" style={{ height: 28, justifySelf: 'start' }} /><h2>Warehouse sign in</h2>
      <div className="muted small">Already signed in to the dashboard? Open Warehouse from there and you are in.</div>
      <label className="field">Email<input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoFocus autoComplete="username" /></label>
      <label className="field">Password<input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" /></label>
      {err && <div className="err">{err}</div>}<button className="btn primary" disabled={busy}>Sign in</button>
    </form></div>
  );
}
const PAGES = [['today', 'Today'], ['floor', 'Floor'], ['receive', 'Receive'], ['out', 'Move / scan out'], ['pack', 'Pack'], ['products', 'Products'], ['activity', 'Activity']];
const TITLES = { today: 'Today', floor: 'Floor', receive: 'Receive', out: 'Move / scan out', pack: 'Pack', products: 'Products', activity: 'Activity' };
export default function App() {
  const [session, setSession] = useState(undefined); const [boot, setBoot] = useState(null); const [bootErr, setBootErr] = useState(''); const [clientId, setClientId] = useState(() => localStorage.getItem('wms-client') || '');
  const [page, setPage] = useState(() => (window.location.hash.slice(1).split('?')[0] in TITLES ? window.location.hash.slice(1).split('?')[0] : 'today')); const [start, setStart] = useState(null); const [locations, setLocations] = useState([]);
  useEffect(() => { let sub; (async () => { await takeHandoff(); const { data } = await supabase.auth.getSession(); setSession(data.session); sub = supabase.auth.onAuthStateChange((_e, s) => setSession(s)).data.subscription; })(); return () => sub?.unsubscribe(); }, []);
  const bootNow = () => { setBootErr(''); call('boot').then((b) => { setBoot(b); if (!locations.length) call('locations').then((r) => setLocations(r.locations)).catch(() => {}); }).catch((e) => { if (!e.data?.locked || !who?.station) setBootErr(e.message); }); };
  useEffect(() => { if (!session) setBoot(null); }, [session?.user?.id]);
  const [who, setWho] = useState(null);   // { station, name }: a prep station login opens with its PIN (stationLock.jsx)
  useEffect(() => { if (!session) { setWho(null); return; } let on = true; supabase.from('profiles').select('role, full_name, email').eq('id', session.user.id).maybeSingle().then(({ data, error }) => on && setWho(error ? { failed: true } : { station: data?.role === 'prep_station', name: data?.full_name || data?.email })); return () => { on = false; }; }, [session?.user?.id]);
  const lk = useStationLock(supabase, !!who?.station); const { check } = lk; const ready = !!who && lk.ready && lk.open;
  useEffect(() => { const f = () => check(); window.addEventListener('station-locked', f); return () => window.removeEventListener('station-locked', f); }, [check]);
  const [leave, setLeave] = useState(null); const guard = (f) => { if (window.__wmsUnsaved) setLeave(() => f); else f(); };
  const go = (p, s) => guard(() => goNow(p, s));
  const goNow = (p, s) => { setStart(s || null); setPage(p); history.replaceState(null, '', `#${p}`); };
  const opener = lk.state?.person_id || 'shared';   // another person's PIN: read who they are and what they may do again
  useEffect(() => { if (session && ready) bootNow(); }, [session?.user?.id, ready, opener]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (session === undefined) return null;
  if (!session) return <SignIn />;
  const lockUp = who?.station && lk.ready && !lk.open && <LockScreen supabase={supabase} name={who.name} logo={logo} state={lk.state} onOpen={lk.opened} onRetry={lk.check} onSignOut={() => supabase.auth.signOut()} />;
  if (lockUp && !boot) return lockUp;
  if (bootErr) return <div className="signin"><div className="card"><h2>Cannot open the warehouse</h2><div className="err">{bootErr}</div><button className="btn" onClick={() => supabase.auth.signOut()}>Sign out</button></div></div>;
  if (!boot) return <div className="signin"><div className="muted">Opening the warehouse…</div></div>;
  const client = boot.clients.find((c) => c.id === clientId) || boot.clients.find((c) => !c.test) || boot.clients[0];
  if (!client) return <div className="signin"><div className="card"><h2>No client is connected to ShipHero yet</h2></div></div>;
  const can = (p) => !boot.can || boot.can.includes(p);
  const ctx = { client, user: boot.user, station: !!boot.station, locations, can };
  const stale = who?.station && lk.open && (boot.person || 'shared') !== opener;   // the last person's screen, until the new one is read
  if (stale) return <div className="signin"><div className="muted">Opening the warehouse…</div></div>;
  const NEED = { receive: 'receive', out: 'scan', pack: 'pack' }; const shown = PAGES.filter(([k]) => !NEED[k] || can(NEED[k]) || (k === 'out' && can('move'))); const at = shown.some(([k]) => k === page) ? page : 'today';
  const Page = { today: Today, floor: Floor, receive: Receive, out: MoveOut, pack: Pack, products: Products, activity: Activity }[at];
  return (
    <>{lockUp}{!lockUp && <LabelSheet />}{leave && !lockUp && <Modal title="Not saved yet" onClose={() => setLeave(null)} foot={<><button className="btn" onClick={() => { const f = leave; setLeave(null); window.__wmsUnsaved = false; f(); }} data-testid="leave-drop">Leave without saving</button><button className="btn primary" onClick={() => setLeave(null)} data-testid="leave-stay">Go back and save</button></>}><div>You scanned something that is not in ShipHero yet. Press Save to WMS before you leave, or it is lost.</div></Modal>}<div className="shell" inert={lockUp ? true : undefined} style={lockUp ? { visibility: 'hidden' } : undefined}>
      <aside className="rail">
        <img className="logo" src={logo} alt="ShipBay" />
        <div className="label">Client</div>
        <select value={client.id} onChange={(e) => { const v = e.target.value; guard(() => { setClientId(v); localStorage.setItem('wms-client', v); }); }} data-testid="client">{boot.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <div className="label">Warehouse</div>
        {shown.map(([k, t]) => <button key={k} className={`nav${at === k ? ' on' : ''}`} onClick={() => go(k)} data-testid={`nav-${k}`}><Icon d={ICONS[k]} />{t}</button>)}
        <div className="foot"><div style={{ fontWeight: 700 }}>{boot.user}</div>{boot.station && <div className="muted small">{boot.role === 'manager' ? 'Warehouse manager' : 'Packer'}{boot.person ? ` · ${who?.name || ''}` : ''}</div>}{who?.station && <button className="btn sm" onClick={lk.lock} data-testid="lock-now">Lock</button>} <button className="linkbtn" onClick={() => supabase.auth.signOut()}>Sign out</button></div>
      </aside>
      <main className="main">
        <div className="pagehead"><div><div className="kicker">{at === 'floor' ? 'All clients' : client.name}{at !== 'floor' && client.test ? ' · nothing here touches a client' : ''}</div><h1>{TITLES[at]}<span className="dot">.</span></h1></div></div>
        <Page key={`${at}-${client.id}-${boot.person || ''}`} ctx={ctx} go={go} start={start} />
      </main>
    </div></>
  );
}
