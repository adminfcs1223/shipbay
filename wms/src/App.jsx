// ShipBay WMS (2026-12-22). The floor screens: Today, Receive, Scan out, Pack, Products, Activity.
// ShipHero keeps the stock; every change here is one call to the `wms` function and can be undone from Activity.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { supabase, call, newKey, takeHandoff } from './api.js';
import { useStationLock, LockScreen } from './stationLock.jsx';
import Floor from './Floor.jsx';
import logo from './logo-horizontal.svg';

const num = (n) => Number(n || 0).toLocaleString('en-US');
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const when = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const many = (n, w) => `${num(n)} ${w}${Number(n) === 1 ? '' : 's'}`;
const ACTION = { receive: 'Received', scan_out: 'Scanned out', put_back: 'Put back', move: 'Moved', pack: 'Packed', po_close: 'Delivery closed' };

let audio;
function beep(ok) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 880 : 180; o.type = ok ? 'sine' : 'square'; g.gain.value = 0.08;
    o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.09 : 0.35));
  } catch { /* no sound is fine */ }
}

const Icon = ({ d }) => <svg viewBox="0 0 24 24" aria-hidden="true">{d.split('|').map((p, i) => <path key={i} d={p} />)}</svg>;
const ICONS = {
  today: 'M3 11l9-8 9 8|M5 10v10h14V10', receive: 'M12 3v12|M7 10l5 5 5-5|M4 21h16', out: 'M12 15V3|M7 8l5-5 5 5|M4 21h16',
  pack: 'M3 8l9-5 9 5v8l-9 5-9-5z|M3 8l9 5 9-5|M12 13v8', products: 'M4 4h7v7H4z|M13 4h7v7h-7z|M4 13h7v7H4z|M13 13h7v7h-7z', activity: 'M4 6h16|M4 12h16|M4 18h10', floor: 'M4 4h6v7H4z|M4 13h6v7H4z|M14 4h6v4h-6z|M14 10h6v4h-6z|M14 16h6v4h-6z',
};

function Modal({ title, children, foot, onClose, wide }) {
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose?.(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <div className="head"><h2>{title}</h2></div>
        <div className="body">{children}</div>
        {foot && <div className="foot">{foot}</div>}
      </div>
    </div>
  );
}

/** The scan line. A scanner types fast and ends with Enter; typing by hand works the same. Keys pressed with nothing focused land here. */
function ScanBox({ onScan, busy, placeholder, hint, disabled }) {
  const ref = useRef(null); const last = useRef({ code: '', at: 0 });
  useEffect(() => {
    const k = (e) => { const t = e.target; if (t === ref.current || /INPUT|SELECT|TEXTAREA|BUTTON/.test(t.tagName) || e.ctrlKey || e.metaKey || e.altKey) return; if (e.key.length === 1) ref.current?.focus(); };
    window.addEventListener('keydown', k); ref.current?.focus(); return () => window.removeEventListener('keydown', k);
  }, []);
  useEffect(() => { if (!busy && !disabled) ref.current?.focus(); }, [busy, disabled]);
  const submit = (e) => {
    e.preventDefault(); const code = ref.current.value.trim(); ref.current.value = ''; if (!code || busy || disabled) return;
    const now = Date.now(); if (code === last.current.code && now - last.current.at < 250) return; // a scanner firing twice on one pull
    last.current = { code, at: now }; onScan(code);
  };
  return (
    <form className={`scanbox${busy ? ' busy' : ''}`} onSubmit={submit}>
      <svg viewBox="0 0 24 24"><path d="M4 6v12M8 6v12M11 6v12M15 6v12M18 6v12M20 6v12" /></svg>
      <input ref={ref} data-testid="scan" placeholder={busy ? 'Working…' : placeholder} autoComplete="off" autoCapitalize="off" spellCheck="false" disabled={disabled} />
      {hint && <span className="hint">{hint}</span>}
    </form>
  );
}

function Flash({ f, onUndo }) {
  if (!f) return null;
  return (
    <div className={`flash ${f.kind}`} data-testid="flash" role="status">
      {f.image !== undefined && (f.image ? <img className="thumb lg" src={f.image} alt="" /> : <div className="thumb lg" />)}
      {f.big != null && <div className="big">{f.big}</div>}
      <div className="grow"><div className="t">{f.title}</div>{f.text && <div className="muted">{f.text}</div>}</div>
      {f.logId && onUndo && <button className="btn sm" onClick={() => onUndo(f.logId)}>Undo</button>}
    </div>
  );
}

function ShelfChip({ shelf, locations, onPick, need }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={`chip ${shelf ? 'set' : need ? 'need' : ''}`} onClick={() => setOpen(true)} data-testid="shelf">{shelf ? `Shelf ${shelf.name}` : 'No shelf yet: scan one or tap here'}</button>
      {open && <LocPicker title="Which shelf?" locations={locations} current={shelf} onPick={(l) => { onPick(l); setOpen(false); }} onClose={() => setOpen(false)} />}
    </>
  );
}
function LocPicker({ title, locations, current, onPick, onClose, note }) {
  const [q, setQ] = useState('');
  const list = locations.filter((l) => l.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title={title} onClose={onClose} wide>
      {note && <div className="muted">{note}</div>}
      {locations.length > 12 && <input className="input" placeholder="Find a shelf" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}
      <div className="locs">{list.map((l) => <button key={l.id} className={`loc${current?.id === l.id ? ' on' : ''}`} onClick={() => onPick(l)}>{l.name}{l.qty != null && <small>{num(l.qty)} here</small>}</button>)}</div>
      {!list.length && <div className="empty">No shelf by that name.</div>}
    </Modal>
  );
}

/** Runs one stock change. If the connection drops mid-way, the same request is kept so "Try again" can never count twice. */
function useCommit() {
  const [busy, setBusy] = useState(false); const [stuck, setStuck] = useState(null);
  const send = useCallback(async (action, params, key) => {
    setBusy(true);
    try { const r = await call(action, { ...params, key }); setStuck(null); return r; }
    catch (e) { if (e.data?.offline) setStuck({ action, params, key }); throw e; }
    finally { setBusy(false); }
  }, []);
  return { busy, stuck, run: (action, params) => send(action, params, newKey()), retry: () => stuck && send(stuck.action, stuck.params, stuck.key), drop: () => setStuck(null) };
}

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

/* ───────────────────────── Receive ───────────────────────── */
function Receive({ ctx, start }) {
  const acct = ctx.client.id;
  const [pos, setPos] = useState(null); const [po, setPo] = useState(null); const [shelf, setShelf] = useState(null);
  const [flash, setFlash] = useState(null); const [qty, setQty] = useState(''); const [over, setOver] = useState(null); const [closing, setClosing] = useState(null);
  const c = useCommit();
  const load = useCallback(async () => { try { const r = await call('pos', { account: acct, codes: true }); setPos(r.pos); return r.pos; } catch (e) { setFlash({ kind: 'bad', title: e.message }); setPos([]); return []; } }, [acct]);
  useEffect(() => { setPo(null); setShelf(null); setFlash(null); load().then((list) => { if (start?.po) { const p = list.find((x) => x.id === start.po); if (p) setPo(p); } }); }, [acct, load, start?.po]);

  const applied = (r) => {
    if (r.kind === 'location') { setShelf(r.location); beep(true); setFlash({ kind: 'ok', title: `Shelf ${r.location.name}`, text: 'Now scan the cartons going onto it.' }); return; }
    setPo(r.po); setQty(''); beep(true);
    setFlash({ kind: 'ok', big: `+${num(r.qty)}`, title: `${r.name || r.sku} onto ${r.location.name}`, text: `${num(r.received)} of ${num(r.expected)} received on this delivery`, logId: r.log?.id });
  };
  const onScan = async (code, force, typed) => {
    try { applied(await c.run('quick', { account: acct, mode: 'receive', code, qty: (typed ?? qty) || undefined, shelf, po_id: po.id, force: !!force })); }
    catch (e) {
      beep(false);
      if (e.data?.need_shelf) setFlash({ kind: 'warn', title: 'Scan the shelf first', text: 'Scan the shelf label, or tap the shelf button, then scan this carton again.' });
      else if (e.data?.over) setOver({ code, typed: typed ?? qty, sku: e.data.sku, n: e.data.qty, expected: e.data.expected, received: e.data.received });
      else setFlash({ kind: 'bad', title: e.message, text: e.data?.offline ? 'Press Try again. It will not count twice.' : e.data?.unknown ? 'Set the carton code on the product in Products, then scan again.' : undefined });
    }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); const list = await load(); setPo(list.find((x) => x.id === po.id) || po); setFlash({ kind: 'warn', title: 'Undone', text: 'That scan was taken back off the delivery and off the shelf.' }); } catch (e) { setFlash({ kind: 'bad', title: e.message }); } };
  const close = async () => {
    try { const r = await c.run('po_close', { account: acct, po_id: po.id, cartons: closing.cartons, pallets: closing.pallets, bill: closing.bill });
      setClosing(null); setPo(null); await load(); setFlash({ kind: 'ok', title: `${po.number} is closed`, text: r.total ? `Receiving charge logged: ${money(r.total)}` : 'No receiving charge logged.' });
    } catch (e) { setFlash({ kind: 'bad', title: e.message }); }
  };

  if (!pos) return <div className="card"><div className="empty">Loading…</div></div>;
  if (!po) return (
    <div className="stack">
      <Flash f={flash} />
      <div className="card">
        <div className="head"><h3>Pick the delivery</h3></div>
        {pos.length ? <table><thead><tr><th>Delivery</th><th>What</th><th className="n">Received</th><th /></tr></thead><tbody>{pos.map((p) => { const e = p.lines.reduce((s, l) => s + l.expected, 0), r = p.lines.reduce((s, l) => s + l.received, 0); return (
          <tr key={p.id} className="click" onClick={() => { setPo(p); setFlash(null); }} data-testid={`po-${p.number}`}><td className="strong">{p.number}</td><td className="muted">{p.lines.map((l) => l.name || l.sku).slice(0, 3).join(', ')}</td><td className="n">{num(r)} of {num(e)}</td><td className="n"><span className="btn sm">Receive</span></td></tr>); })}</tbody></table>
          : <div className="empty">No open deliveries for {ctx.client.name}. A delivery booked on the dashboard shows here within about 5 minutes.</div>}
      </div>
    </div>
  );
  const total = po.lines.reduce((s, l) => s + l.expected, 0), got = po.lines.reduce((s, l) => s + l.received, 0);
  return (
    <div className="stack">
      <div className="row wrap between">
        <div className="row wrap"><button className="btn sm" onClick={() => { setPo(null); setFlash(null); load(); }}>All deliveries</button><h2>{po.number}</h2><span className={`pill ${got >= total ? 'ok' : 'warn'}`}>{num(got)} of {num(total)}</span></div>
        <div className="row wrap"><ShelfChip shelf={shelf} locations={ctx.locations} onPick={setShelf} need />
          {ctx.can('close') && <button className="btn dark" onClick={() => setClosing({ cartons: '', pallets: '', bill: !ctx.client.test })} data-testid="close-po">Close delivery</button>}</div>
      </div>
      <ScanBox onScan={(code) => onScan(code)} busy={c.busy} disabled={!!c.stuck} placeholder={shelf ? 'Scan a carton' : 'Scan the shelf label first'} hint="Each carton scan counts its full carton" />
      <div className="row wrap"><label className="field" style={{ width: 240 }}>Part carton? Type its count, then scan it<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Full carton" data-testid="qty" /></label></div>
      {c.stuck && <div className="flash warn"><div className="grow"><div className="t">No connection</div><div className="muted">The last scan may not have gone through.</div></div><button className="btn primary" onClick={() => c.retry().then(applied).catch((e) => setFlash({ kind: 'bad', title: e.message }))}>Try again</button></div>}
      <Flash f={flash} onUndo={undo} />
      <div className="card">
        <table><thead><tr><th>Product</th><th className="n">Expected</th><th className="n">Received</th><th className="n">Left</th><th /></tr></thead>
          <tbody>{po.lines.map((l) => (
            <tr key={l.id}><td><div className="strong">{l.name || l.sku}</div><div className="muted small">{l.sku}</div></td><td className="n">{num(l.expected)}</td><td className="n strong">{num(l.received)}</td><td className="n">{num(Math.max(0, l.expected - l.received))}</td>
              <td style={{ width: 180 }}><div className={`bar${l.received > l.expected ? ' over' : ''}`}><i style={{ width: `${Math.min(100, l.expected ? (l.received / l.expected) * 100 : 0)}%` }} /></div></td></tr>))}</tbody></table>
      </div>
      {over && <Modal title="More than expected" onClose={() => setOver(null)} foot={<><button className="btn" onClick={() => setOver(null)} data-testid="over-cancel">Do not count it</button><button className="btn primary" onClick={() => { const o = over; setOver(null); onScan(o.code, true, o.typed); }}>Count it anyway</button></>}>
        <div>This delivery expects <b>{num(over.expected)}</b> of {over.sku} and already has <b>{num(over.received)}</b>. This scan of {num(over.n)} would make <b>{num(over.received + over.n)}</b>.</div>
        <div className="muted">If this carton was already scanned, do not count it.</div></Modal>}
      {closing && <Modal title={`Close ${po.number}`} onClose={() => setClosing(null)} foot={<><button className="btn" onClick={() => setClosing(null)}>Not yet</button><button className="btn primary" onClick={close} disabled={c.busy} data-testid="close-confirm">Close delivery</button></>}>
        <div>{num(got)} of {num(total)} received.{got < total && <b> {num(total - got)} still missing: leave it open if more is coming.</b>}</div>
        <div className="grid2"><label className="field">Cartons that came loose (parcel)<input inputMode="numeric" value={closing.cartons} onChange={(e) => setClosing({ ...closing, cartons: e.target.value.replace(/\D/g, '') })} placeholder="0" /></label>
          <label className="field">Pallets<input inputMode="numeric" value={closing.pallets} onChange={(e) => setClosing({ ...closing, pallets: e.target.value.replace(/\D/g, '') })} placeholder="0" /></label></div>
        <label className="row"><input type="checkbox" checked={closing.bill} onChange={(e) => setClosing({ ...closing, bill: e.target.checked })} style={{ width: 20, height: 20 }} /> Log the receiving charge for {ctx.client.name}</label></Modal>}
    </div>
  );
}

/* ───────────────────────── Scan out / Put back ───────────────────────── */
function ScanOut({ ctx }) {
  const acct = ctx.client.id;
  const [mode, setMode] = useState('scan_out'); const [shelf, setShelf] = useState(null); const [flash, setFlash] = useState(null); const [qty, setQty] = useState('');
  const [pick, setPick] = useState(null); const [recent, setRecent] = useState([]); const c = useCommit();
  useEffect(() => { setShelf(null); setFlash(null); setRecent([]); }, [acct]);
  const out = mode === 'scan_out';
  const applied = (r) => {
    if (r.kind === 'location') { setShelf(r.location); beep(true); setFlash({ kind: 'ok', title: `Shelf ${r.location.name}`, text: out ? 'Now scan the carton you are opening.' : 'Now scan what is going back.' }); return; }
    beep(true); setQty(''); const p = r.product; const left = p.locations.find((l) => l.id === r.location.id)?.qty ?? 0;
    setFlash({ kind: 'ok', big: `${out ? '−' : '+'}${num(r.qty)}`, image: p.image || null, title: `${p.name} ${out ? 'off' : 'back onto'} ${r.location.name}`, text: `${num(left)} left on ${r.location.name} · ${num(p.on_hand)} in the building`, logId: r.log?.id });
    setRecent((x) => [{ id: r.log?.id, at: new Date().toISOString(), action: mode, sku: p.sku, qty: r.qty, location: r.location.name, user_name: ctx.user, status: 'done' }, ...x].slice(0, 12));
  };
  const onScan = async (code, useShelf, typed) => {
    try {
      const r = await c.run('quick', { account: acct, mode, code, qty: (typed ?? qty) || undefined, shelf: useShelf || shelf });
      if (r.kind === 'location' && pick) { // a shelf scanned while "which shelf?" is open answers it
        const x = pick; setPick(null);
        if (!out || x.list.some((l) => l.id === r.location.id)) return onScan(x.code, r.location, x.typed);
        beep(false); setFlash({ kind: 'bad', title: `None of it is on ${r.location.name}` }); return;
      }
      applied(r);
    } catch (e) {
      if (e.data && 'choose' in e.data) { beep(true); setPick({ code, typed: typed ?? qty, n: e.data.qty, p: e.data.product, list: e.data.choose || ctx.locations, note: e.data.error !== 'Which shelf?' ? e.data.error : undefined }); return; }
      beep(false); setFlash({ kind: 'bad', title: e.message, text: e.data?.offline ? 'Press Try again. It will not count twice.' : e.data?.unknown ? 'Set the carton code on the product in Products, then scan again.' : undefined });
    }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); setRecent((x) => x.map((l) => (l.id === id ? { ...l, undone_at: new Date().toISOString() } : l))); setFlash({ kind: 'warn', title: 'Undone', text: 'Stock is back where it was.' }); } catch (e) { setFlash({ kind: 'bad', title: e.message }); } };
  return (
    <div className="stack">
      <div className="row wrap between">
        <div className="seg"><button className={out ? 'on' : ''} onClick={() => { setMode('scan_out'); setFlash(null); }}>Scan out</button><button className={!out ? 'on' : ''} onClick={() => { setMode('put_back'); setFlash(null); }} data-testid="mode-back">Put back</button></div>
        <ShelfChip shelf={shelf} locations={ctx.locations} onPick={setShelf} />
      </div>
      <ScanBox onScan={(code) => onScan(code)} busy={c.busy} disabled={!!c.stuck} placeholder={out ? 'Scan the carton you are opening' : 'Scan what is going back'} hint={out ? 'One scan takes the whole carton off stock' : 'One scan puts a whole carton back'} />
      <div className="row wrap"><label className="field" style={{ width: 240 }}>Not a full carton? Type the count, then scan<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Full carton" data-testid="qty" /></label></div>
      {c.stuck && <div className="flash warn"><div className="grow"><div className="t">No connection</div><div className="muted">The last scan may not have gone through.</div></div><button className="btn primary" onClick={() => c.retry().then(applied).catch((e) => setFlash({ kind: 'bad', title: e.message }))}>Try again</button></div>}
      <Flash f={flash} onUndo={undo} />
      {recent.length > 0 && <div className="card"><div className="head"><h3>This session</h3></div><LogTable rows={recent} onUndo={undo} /></div>}
      {pick && <LocPicker title={`${out ? 'Take' : 'Put'} ${num(pick.n)} ${pick.p.name} ${out ? 'off' : 'onto'} which shelf?`} note={pick.note} locations={pick.list} onPick={(l) => { const x = pick; setPick(null); onScan(x.code, l, x.typed); }} onClose={() => setPick(null)} />}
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
  if (!drops) return <div className="card"><div className="empty">Loading…</div></div>;
  return (
    <div className="stack">
      <Flash f={msg} onUndo={undo} />
      {!drops.length && <div className="card"><div className="empty">No drop is set up for {ctx.client.name}.</div></div>}
      {drops.map((d) => { const can = d.parts.length ? Math.min(...d.parts.map((p) => Math.floor(p.on_hand / p.per))) : 0; const left = Math.max(0, d.qty - d.packed); return (
        <div className="card" key={d.id} data-testid={`drop-${d.id}`}>
          <div className="head"><div><h3>{d.label}</h3><div className="muted small">{d.order_number} · one box is {d.parts.map((p) => `${p.per} ${p.name}`).join(' + ')}</div></div>
            <div className="right"><div className="bignum">{num(d.packed)}<span className="muted" style={{ fontSize: 18, fontWeight: 600 }}> of {num(d.qty)}</span></div><div className="muted small">{num(left)} boxes to go</div></div></div>
          <div className="body stack">
            <div className={`bar${d.packed > d.qty ? ' over' : ''}`}><i style={{ width: `${Math.min(100, (d.packed / d.qty) * 100)}%` }} /></div>
            <div className="row wrap"><label className="field" style={{ width: 220 }}>Boxes shipped in this batch<input inputMode="numeric" value={n[d.id] || ''} onChange={(e) => setN({ ...n, [d.id]: e.target.value.replace(/\D/g, '') })} onKeyDown={(e) => e.key === 'Enter' && log(d)} placeholder="0" data-testid={`boxes-${d.id}`} /></label>
              <button className="btn primary" style={{ alignSelf: 'flex-end' }} disabled={c.busy || !(Number(n[d.id]) > 0)} onClick={() => log(d)} data-testid={`log-${d.id}`}>Log batch</button></div>
            <table><thead><tr><th>Part</th><th className="n">On the shelves</th><th className="n">Covers</th></tr></thead><tbody>{d.parts.map((p) => { const cov = Math.floor(p.on_hand / p.per); return (
              <tr key={p.sku}><td><div className="strong">{p.name}</div><div className="muted small">{p.sku}</div></td><td className="n">{num(p.on_hand)}</td><td className="n"><span className={`pill ${cov >= left ? 'ok' : cov > 0 ? 'warn' : 'bad'}`}>{num(cov)} boxes</span></td></tr>); })}</tbody></table>
            <div className="muted small">Unopened stock covers {num(can)} more boxes. Logging a batch records what shipped; stock goes down when you scan a carton out.</div>
          </div>
        </div>); })}
    </div>
  );
}

/* ───────────────────────── Products ───────────────────────── */
function printLabels(code, title, sub, count) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, code, { format: 'CODE128', width: 2, height: 60, displayValue: false, margin: 0 });
  const bars = new XMLSerializer().serializeToString(svg).replace('<svg', '<svg preserveAspectRatio="none" style="width:1.95in;height:.5in"');
  const page = `<div class="l"><b>${title}</b><span>${sub}</span>${bars}<b>${code}</b></div>`;
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
  f.contentDocument.write(`<html><head><style>@page{size:2.25in 1.25in;margin:0}body{margin:0;font-family:Arial,sans-serif}.l{width:2.25in;height:1.25in;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.03in;page-break-after:always;overflow:hidden}.l b{font-size:8pt}.l span{font-size:7pt}</style></head><body>${page.repeat(Math.max(1, Math.min(200, count)))}</body></html>`);
  f.contentDocument.close(); setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2000); }, 150);
}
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
              {ctx.can('products') && <button className="btn primary sm" disabled={busy} onClick={saveCases} data-testid="save-cases">Save carton codes</button>}</div></div>
          {ctx.can('move') && p.locations.length > 0 && <div><h3>Move stock</h3><div className="row wrap" style={{ marginTop: 8 }}>
            <select className="input" style={{ width: 190 }} value={mv.from} onChange={(e) => setMv({ ...mv, from: e.target.value })}>{p.locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({num(l.qty)})</option>)}</select><span className="muted">to</span>
            <select className="input" style={{ width: 170 }} value={mv.to} onChange={(e) => setMv({ ...mv, to: e.target.value })} data-testid="move-to"><option value="">Shelf…</option>{ctx.locations.filter((l) => l.id !== mv.from).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            <input className="input" style={{ width: 120 }} inputMode="numeric" placeholder="How many" value={mv.qty} onChange={(e) => setMv({ ...mv, qty: e.target.value.replace(/\D/g, '') })} data-testid="move-qty" />
            <button className="btn sm" disabled={busy || !mv.to || !(Number(mv.qty) > 0)} onClick={move} data-testid="move-go">Move</button></div></div>}
        </>}
      </>}
    </Modal>
  );
}
function NewProduct({ ctx, onClose, onDone }) {
  const [f, setF] = useState({ sku: '', name: '', barcode: '', qty: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await call('product_save', { account: ctx.client.id, sku: f.sku.trim(), name: f.name.trim(), cases: f.barcode.trim() && Number(f.qty) > 0 ? [{ barcode: f.barcode.trim(), qty: Number(f.qty) }] : undefined }); onDone(f.sku.trim()); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <Modal title={`New product for ${ctx.client.name}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.sku.trim() || !f.name.trim()} onClick={save} data-testid="np-save">Create product</button></>}>
      <label className="field">SKU<input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} autoFocus data-testid="np-sku" /></label>
      <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} data-testid="np-name" /></label>
      <div className="grid2"><label className="field">Barcode on the carton (optional)<input value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} /></label><label className="field">How many per carton<input inputMode="numeric" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/\D/g, '') })} /></label></div>
      <div className="muted small">It shows on the dashboard after the next sync, about 5 minutes.</div>{err && <div className="err">{err}</div>}
    </Modal>
  );
}
function NewKit({ ctx, onClose, onDone }) {
  const [f, setF] = useState({ sku: '', name: '' }); const [parts, setParts] = useState([{ sku: '', qty: '1' }, { sku: '', qty: '1' }]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await call('kit_save', { account: ctx.client.id, sku: f.sku.trim(), name: f.name.trim(), parts: parts.filter((p) => p.sku.trim()).map((p) => ({ sku: p.sku.trim(), qty: Number(p.qty) || 1 })) }); onDone(f.sku.trim()); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <Modal title={`New kit for ${ctx.client.name}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.sku.trim()} onClick={save}>Save kit</button></>}>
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
const PAGES = [['today', 'Today'], ['floor', 'Floor'], ['receive', 'Receive'], ['out', 'Scan out'], ['pack', 'Pack'], ['products', 'Products'], ['activity', 'Activity']];
const TITLES = { today: 'Today', floor: 'Floor', receive: 'Receive', out: 'Scan out', pack: 'Pack', products: 'Products', activity: 'Activity' };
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
  const go = (p, s) => { setStart(s || null); setPage(p); history.replaceState(null, '', `#${p}`); };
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
  const ctx = { client, user: boot.user, locations, can };
  const stale = who?.station && lk.open && (boot.person || 'shared') !== opener;   // the last person's screen, until the new one is read
  if (stale) return <div className="signin"><div className="muted">Opening the warehouse…</div></div>;
  const NEED = { receive: 'receive', out: 'scan', pack: 'pack' }; const shown = PAGES.filter(([k]) => !NEED[k] || can(NEED[k])); const at = shown.some(([k]) => k === page) ? page : 'today';
  const Page = { today: Today, floor: Floor, receive: Receive, out: ScanOut, pack: Pack, products: Products, activity: Activity }[at];
  return (
    <>{lockUp}<div className="shell" inert={lockUp ? true : undefined} style={lockUp ? { visibility: 'hidden' } : undefined}>
      <aside className="rail">
        <img className="logo" src={logo} alt="ShipBay" />
        <div className="label">Client</div>
        <select value={client.id} onChange={(e) => { setClientId(e.target.value); localStorage.setItem('wms-client', e.target.value); }} data-testid="client">{boot.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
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
