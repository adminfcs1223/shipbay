// Shared pieces of the floor screens: scan line, result banner, pickers, label printing.
import { useCallback, useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import CamScan from './CamScan.jsx';
import { call, newKey } from './api.js';

export const num = (n) => Number(n || 0).toLocaleString('en-US');
export const money = (n) => `$${Number(n || 0).toFixed(2)}`;
export const when = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const many = (n, w) => `${num(n)} ${w}${Number(n) === 1 ? '' : 's'}`;
export const ACTION = { receive: 'Received', scan_out: 'Scanned out', put_back: 'Put back', move: 'Moved', pack: 'Packed', po_close: 'Delivery closed' };

export const TOUCH = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches; // an iPad or phone
let audio;
if (typeof window !== 'undefined') window.addEventListener('pointerdown', () => { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); } catch { /* no sound is fine */ } }); // an iPad only allows sound after a touch
export function beep(ok) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 880 : 180; o.type = ok ? 'sine' : 'square'; g.gain.value = 0.08;
    o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.09 : 0.35));
  } catch { /* no sound is fine */ }
}

export const Icon = ({ d }) => <svg viewBox="0 0 24 24" aria-hidden="true">{d.split('|').map((p, i) => <path key={i} d={p} />)}</svg>;
export const ICONS = {
  today: 'M3 11l9-8 9 8|M5 10v10h14V10', receive: 'M12 3v12|M7 10l5 5 5-5|M4 21h16', out: 'M12 15V3|M7 8l5-5 5 5|M4 21h16',
  pack: 'M3 8l9-5 9 5v8l-9 5-9-5z|M3 8l9 5 9-5|M12 13v8', products: 'M4 4h7v7H4z|M13 4h7v7h-7z|M4 13h7v7H4z|M13 13h7v7h-7z', activity: 'M4 6h16|M4 12h16|M4 18h10', floor: 'M4 4h6v7H4z|M4 13h6v7H4z|M14 4h6v4h-6z|M14 10h6v4h-6z|M14 16h6v4h-6z',
};

export function Modal({ title, children, foot, onClose, wide }) {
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

/** The scan line. A scanner types fast and ends with Enter; typing by hand works the same. Keys pressed anywhere else land here, also
 *  on an iPad, which does not let a page move the cursor by itself: the letters are then added by hand. On a touch screen the on-screen
 *  keyboard stays away until Type is tapped, and Camera reads barcodes with the iPad itself. */
export function ScanBox({ onScan, busy, placeholder, hint, disabled }) {
  const ref = useRef(null); const last = useRef({ code: '', at: 0 }); const [typing, setTyping] = useState(false); const [cam, setCam] = useState(false); const [line, setLine] = useState([]);
  const send = (code) => {
    if (!code || disabled) return;
    const now = Date.now(); if (code === last.current.code && now - last.current.at < 250) return; // a scanner firing twice on one pull
    last.current = { code, at: now }; if (busy || line.length) setLine((x) => [...x, code]); else onScan(code);
  };
  // Scans made while the last one is saving wait their turn, so none is lost. A question on the screen is answered first.
  useEffect(() => { if (busy || !line.length || document.querySelector('.modal')) return; const code = line[0]; setLine((x) => x.slice(1)); if (!disabled) onScan(code); });
  const take = () => { const code = ref.current.value.trim(); ref.current.value = ''; send(code); }; const now = useRef(take); now.current = take;
  useEffect(() => {
    const k = (e) => {
      const t = e.target; if (t === ref.current || /INPUT|SELECT|TEXTAREA/.test(t.tagName) || e.ctrlKey || e.metaKey || e.altKey || !ref.current || ref.current.disabled) return;
      if (e.key.length === 1 && !(t.tagName === 'BUTTON' && e.key === ' ')) { e.preventDefault(); ref.current.value += e.key; ref.current.focus(); }
      else if (e.key === 'Enter' && ref.current.value) { e.preventDefault(); now.current(); }
    };
    window.addEventListener('keydown', k); ref.current?.focus(); return () => window.removeEventListener('keydown', k);
  }, []);
  useEffect(() => { if (!busy && !disabled) ref.current?.focus(); }, [busy, disabled]);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <form className={`scanbox${busy ? ' busy' : ''}`} onSubmit={(e) => { e.preventDefault(); take(); if (typing) setTyping(false); }}>
        <svg viewBox="0 0 24 24"><path d="M4 6v12M8 6v12M11 6v12M15 6v12M18 6v12M20 6v12" /></svg>
        <input ref={ref} data-testid="scan" placeholder={line.length ? `Saving… ${line.length} more waiting` : busy ? 'Saving…' : placeholder} inputMode={TOUCH && !typing ? 'none' : 'text'} enterKeyHint="go" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck="false" disabled={disabled} />
        {hint && !TOUCH && <span className="hint">{hint}</span>}
        {TOUCH && <button type="button" className={typing ? 'on' : ''} disabled={disabled} onClick={() => { setTyping(!typing); ref.current.inputMode = typing ? 'none' : 'text'; ref.current.blur(); ref.current.focus(); }} data-testid="scan-type">Type</button>}
        <button type="button" className={cam ? 'on' : ''} disabled={disabled} aria-pressed={cam} onClick={() => setCam(!cam)} data-testid="scan-cam">Camera</button>
      </form>
      {cam && !disabled && <CamScan onCode={send} busy={busy} onClose={() => setCam(false)} />}
    </div>
  );
}

export function Flash({ f, onUndo }) {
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

/** Work that is scanned but not in ShipHero yet. App asks before leaving the page, and the browser asks before the tab closes. */
export function useUnsaved(on) {
  useEffect(() => {
    window.__wmsUnsaved = !!on; if (!on) return undefined;
    const f = (e) => { e.preventDefault(); e.returnValue = ''; }; window.addEventListener('beforeunload', f);
    return () => { window.__wmsUnsaved = false; window.removeEventListener('beforeunload', f); };
  }, [on]);
}
/** Scans save by themselves (Derek, 2026-12-23). This only shows when the connection dropped in the middle of a save. */
export function RetryBar({ title, rows, busy, onSave }) {
  return (
    <div className="savebar" data-testid="savebar">
      <div className="grow"><div className="t">{title}</div><div className="muted small">{'The connection dropped. Press Try again. It will not count twice.'}</div>
        {rows?.length > 0 && <ul>{rows.map((r, i) => <li key={r.key || i}><span>{r.text}</span></li>)}</ul>}</div>
      <div className="row wrap"><button className="btn primary big" disabled={busy} onClick={onSave} data-testid="save-wms">{busy ? 'Saving…' : 'Try again'}</button></div>
    </div>
  );
}
/** Saves a list one by one. What went through leaves the list; after a lost connection the rest keeps its keys, so saving again cannot count twice. */
export async function saveList(items, setItems, send) {
  const done = []; let left = items;
  for (const it of items) {
    try { done.push({ it, r: await send(it) }); left = left.filter((x) => x !== it); setItems(left); }
    catch (e) { if (!e.data?.offline) setItems(left.map((x) => (x === it ? { ...x, key: newKey() } : x))); e.done = done; e.left = left; throw e; }
  }
  return done;
}

/** iPad: the labels as a PDF, to print from the share sheet or a label app. */
export function LabelSheet() {
  const [f, setF] = useState(undefined); const [url, setUrl] = useState('');
  useEffect(() => { const h = (e) => { setF(e.detail); setUrl(e.detail ? URL.createObjectURL(e.detail) : ''); }; window.addEventListener('labels-ready', h); return () => window.removeEventListener('labels-ready', h); }, []);
  if (f === undefined) return null; const close = () => { if (url) URL.revokeObjectURL(url); setF(undefined); }; const share = f && navigator.canShare?.({ files: [f] });
  return (
    <Modal title={f ? 'Labels ready' : 'Labels'} onClose={close} foot={<><button className="btn" onClick={close}>Close</button>{f && <a className="btn" href={url} target="_blank" rel="noopener" data-testid="labels-open">Open</a>}{share && <button className="btn primary" onClick={() => navigator.share({ files: [f] }).catch(() => {})} data-testid="labels-share">Print or share</button>}</>}>
      <div>{f ? 'Print from the iPad, or send them to the computer with the label printer. Each label is 2.25 x 1.25 in.' : 'The labels could not be made. Check the connection and try again.'}</div></Modal>);
}

export function ShelfChip({ shelf, locations, onPick, need }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={`chip ${shelf ? 'set' : need ? 'need' : ''}`} onClick={() => setOpen(true)} data-testid="shelf">{shelf ? `Shelf ${shelf.name}` : 'No shelf yet: scan one or tap here'}</button>
      {open && <LocPicker title="Which shelf?" locations={locations} current={shelf} onPick={(l) => { onPick(l); setOpen(false); }} onClose={() => setOpen(false)} />}
    </>
  );
}
export function LocPicker({ title, locations, current, onPick, onClose, note }) {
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
export function useCommit() {
  const [busy, setBusy] = useState(false); const [stuck, setStuck] = useState(null);
  const send = useCallback(async (action, params, key) => {
    setBusy(true);
    try { const r = await call(action, { ...params, key }); setStuck(null); return r; }
    catch (e) { if (e.data?.offline) setStuck({ action, params, key }); throw e; }
    finally { setBusy(false); }
  }, []);
  return { busy, stuck, run: (action, params) => send(action, params, newKey()), retry: () => stuck && send(stuck.action, stuck.params, stuck.key), drop: () => setStuck(null) };
}

export function printLabels(code, title, sub, count) {
  if (TOUCH) { import('./labels.js').then((m) => m.labelPdf(code, title, sub, count)).then((file) => window.dispatchEvent(new CustomEvent('labels-ready', { detail: file }))).catch(() => window.dispatchEvent(new CustomEvent('labels-ready', { detail: null }))); return; } // an iPad cannot print a part of a page: it gets a PDF
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, code, { format: 'CODE128', width: 2, height: 60, displayValue: false, margin: 0 });
  const bars = new XMLSerializer().serializeToString(svg).replace('<svg', '<svg preserveAspectRatio="none" style="width:1.95in;height:.5in"');
  const page = `<div class="l"><b>${title}</b><span>${sub}</span>${bars}<b>${code}</b></div>`;
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
  f.contentDocument.write(`<html><head><style>@page{size:2.25in 1.25in;margin:0}body{margin:0;font-family:Arial,sans-serif}.l{width:2.25in;height:1.25in;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.03in;page-break-after:always;overflow:hidden}.l b{font-size:8pt}.l span{font-size:7pt}</style></head><body>${page.repeat(Math.max(1, Math.min(200, count)))}</body></html>`);
  f.contentDocument.close(); setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2000); }, 150);
}
export function NewProduct({ ctx, onClose, onDone }) {
  const [f, setF] = useState({ sku: '', name: '', barcode: '', qty: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { await call('product_save', { account: ctx.client.id, sku: f.sku.trim(), name: f.name.trim(), cases: f.barcode.trim() && Number(f.qty) > 0 ? [{ barcode: f.barcode.trim(), qty: Number(f.qty) }] : undefined }); onDone(f.sku.trim()); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <Modal title={`New product for ${ctx.client.name}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.sku.trim() || !f.name.trim()} onClick={save} data-testid="np-save">Save</button></>}>
      <label className="field">SKU<input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} autoFocus data-testid="np-sku" /></label>
      <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} data-testid="np-name" /></label>
      <div className="grid2"><label className="field">Barcode on the carton (optional)<input value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} /></label><label className="field">How many per carton<input inputMode="numeric" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/\D/g, '') })} /></label></div>
      <div className="muted small">It shows on the dashboard after the next sync, about 5 minutes.</div>{err && <div className="err">{err}</div>}
    </Modal>
  );
}
