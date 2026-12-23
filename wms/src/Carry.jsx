// Carrying cartons from one location to another by scanning (Derek, 2026-12-22).
//   prep:  scan where it is, scan the carton, scan a prep station. Scanning that carton once more at the station takes it off stock.
//   plain: scan where it is, scan the carton, scan where it goes. Nothing leaves stock.
import { useCallback, useEffect, useState } from 'react';
import { call, newKey } from './api.js';
import { num, many, beep, Flash, ScanBox, LocPicker } from './ui.jsx';

export const isPrep = (n) => /^prep station \d+$/i.test(n || '');
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export default function Carry({ ctx, prep }) {
  const acct = ctx.client.id; const [from, setFrom] = useState(null); const [held, setHeld] = useState([]); const [flash, setFlash] = useState(null); const [busy, setBusy] = useState(false); const [qty, setQty] = useState(''); const [board, setBoard] = useState(null); const [pick, setPick] = useState(false); const [stuck, setStuck] = useState(null);
  const stations = ctx.locations.filter((l) => isPrep(l.name)); const [station, setStation] = useState(null); const [which, setWhich] = useState(null); // station: the last one used on this screen
  const names = stations.map((s) => s.name.replace(/^prep station /i, '')).join(' or '); const target = `Prep Station ${names || '1'}`;
  const load = useCallback(() => (prep ? call('prep', { account: acct }).then((r) => setBoard(r.items)).catch(() => setBoard((b) => b || [])) : null), [acct, prep]);
  useEffect(() => { load(); }, [load]);
  const bad = (title, text, kind = 'bad') => { beep(false); setFlash({ kind, title, text }); };

  const drop = async (to) => {
    let left = held; let units = 0; const ids = []; setBusy(true);
    try {
      for (const h of held) {
        const r = await call(prep ? 'to_prep' : 'move', { account: acct, sku: h.sku, qty: h.qty, code: h.code, from_id: from.id, from: from.name, to_id: to.id, to: to.name, key: h.key });
        ids.push(r.log?.id); units += h.qty; left = left.filter((x) => x !== h); setHeld(left);
      }
      beep(true); setFrom(null); if (prep) setStation(to); setFlash({ kind: 'ok', big: num(units), image: held[0].image, title: `${many(held.length, 'carton')} moved to ${to.name}`, text: prep ? 'Scan the carton again when you open it to scan it out.' : `From ${from.name}`, logId: ids.length === 1 ? ids[0] : undefined });
    } catch (e) { if (!e.data?.offline) setHeld((x) => x.map((h, i) => (i ? h : { ...h, key: newKey() }))); bad(e.message, e.data?.offline ? `Scan ${to.name} again. It will not move twice.` : `${many(left.length, 'carton')} not moved yet.`); }
    finally { setBusy(false); load(); }
  };
  const place = (l) => {
    if (held.length) {
      if (l.id === from.id) return bad(`Those cartons are already at ${l.name}`, prep ? `Scan ${target}.` : 'Scan where they are going.', 'warn');
      if (prep && !isPrep(l.name)) return bad(`${l.name} is not a prep station`, `Scan ${target}, or press Start over. To move stock somewhere else, use Move / scan out.`, 'warn');
      return drop(l);
    }
    beep(true);
    if (prep && isPrep(l.name)) { setStation(l); setFrom(null); return setFlash({ kind: 'ok', title: l.name, text: 'Scan a carton that is here to scan it out.' }); }
    setFrom(l); setFlash({ kind: 'ok', title: `Taking from ${l.name}`, text: 'Now scan the carton.' });
  };
  const out = async (code, key = newKey(), chosen) => {
    setBusy(true); setStuck(null); let at = chosen || (stations.length === 1 ? stations[0] : null);
    try {
      if (!at) { // more than one station: find the one that has it; when several do, the one last used here, else ask
        const s = await call('scan', { account: acct, code }); if (s.kind === 'location') return place(s.location);
        const has = s.product.locations.filter((l) => isPrep(l.name) && l.qty > 0); at = has.length === 1 ? has[0] : has.find((l) => l.id === station?.id);
        if (!at && has.length) return setWhich({ code, name: s.product.name, list: has });
        if (!at) return bad('That carton is not at a prep station yet', `Scan where it is now first${s.product.locations.length ? ` (${s.product.locations.map((x) => x.name).join(', ')})` : ''}, then the carton, then ${target}.`, 'warn');
      }
      const r = await call('quick', { account: acct, mode: 'prep_out', code, qty: qty || undefined, shelf: at, key });
      if (r.kind === 'location') return place(r.location);
      beep(true); setQty(''); const l = r.product.locations.find((x) => x.id === at.id)?.qty || 0;
      setFlash({ kind: 'ok', big: `−${num(r.qty)}`, image: r.product.image || null, title: `${r.product.name} scanned out of ${at.name}`, text: `${num(l)} left at ${at.name} · ${num(r.product.on_hand)} in the building`, logId: r.log?.id }); load();
    } catch (e) {
      if (e.data && 'choose' in e.data) return bad(`That carton is not at ${at.name} yet`, `Scan where it is now first${e.data.choose?.length ? ` (${e.data.choose.map((x) => x.name).join(', ')})` : ''}, then the carton, then ${at.name}.`, 'warn');
      if (e.data?.offline) setStuck({ code, key, at }); bad(e.message, e.data?.short ? 'For what is left of a part carton, type its count first.' : undefined);
    } finally { setBusy(false); }
  };
  const onScan = async (code) => {
    const l = ctx.locations.find((x) => same(x.name, code)); if (l) return place(l);
    if (!from) return prep ? out(code) : bad('Scan where it is first', 'Scan the location label, then the carton.', 'warn');
    setBusy(true);
    try {
      const r = await call('scan', { account: acct, code }); if (r.kind === 'location') return place(r.location);
      const n = Number(qty) || r.qty; const here = r.product.locations.find((x) => x.id === from.id)?.qty || 0; const has = held.filter((h) => h.sku === r.product.sku).reduce((t, h) => t + h.qty, 0);
      if (has + n > here) return bad(here ? `${from.name} only has ${num(here)} of ${r.product.name}` : `No ${r.product.name} at ${from.name}`, here ? (has ? `You are already carrying ${num(has)}.` : 'For a part carton, type its count first.') : `ShipHero has it at ${r.product.locations.map((x) => x.name).join(', ') || 'no location'}.`);
      beep(true); setQty(''); setHeld((x) => [...x, { sku: r.product.sku, name: r.product.name, image: r.product.image, qty: n, code, key: newKey() }]);
      setFlash({ kind: 'ok', big: num(n), image: r.product.image || null, title: r.product.name, text: prep ? `Now scan ${target}, or another carton.` : 'Now scan where it goes, or another carton.' });
    } catch (e) { bad(e.message, e.data?.unknown ? 'Set the carton code on the product in Products, then scan again.' : undefined); } finally { setBusy(false); }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); setFlash({ kind: 'warn', title: 'Undone', text: 'Stock is back where it was.' }); load(); } catch (e) { bad(e.message); } };
  const steps = [['Where it is', from?.name], ['Carton', held.length ? many(held.length, 'carton') : null], [prep ? target : 'Where it goes', null], ...(prep ? [['Scan again: out', null]] : [])]; const now = !from ? 0 : held.length ? 2 : 1;
  return (
    <div className="stack">
      <div className="steps" data-testid="carry-steps">{steps.map(([t, v], i) => <div key={t} className={`step${i === now ? ' on' : i < now ? ' did' : ''}`}><i>{i + 1}</i><span>{t}{v && <b>{v}</b>}</span></div>)}</div>
      <ScanBox onScan={onScan} busy={busy} disabled={!!stuck} placeholder={now === 0 ? (prep ? 'Scan where it is, or a carton at the station' : 'Scan where it is') : now === 1 ? 'Scan the carton' : prep ? `Scan ${target}` : 'Scan where it goes'} />
      <div className="row wrap" style={{ alignItems: 'flex-end' }}><label className="field" style={{ width: 240 }}>Not a full carton? Type the count, then scan<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Full carton" data-testid="carry-qty" /></label>
        <button className="btn" onClick={() => setPick(true)} data-testid="carry-pick">{now === 2 ? (prep ? 'Pick the station' : 'Pick where it goes') : 'Pick a location'}</button>
        {(from || held.length > 0) && <button className="linkbtn" onClick={() => { setFrom(null); setHeld([]); setFlash(null); }} data-testid="carry-reset">Start over</button>}</div>
      {stuck && <div className="flash warn"><div className="grow"><div className="t">No connection</div><div className="muted">The last scan may not have gone through.</div></div><button className="btn primary" onClick={() => out(stuck.code, stuck.key, stuck.at)}>Try again</button></div>}
      <Flash f={flash} onUndo={undo} />
      {prep && <div className="card" data-testid="prep-board"><div className="head"><h3>At the prep stations</h3><span className="muted small">Moved here, not scanned out yet</span></div>
        {!board ? <div className="empty">Loading…</div> : !board.length ? <div className="empty">Nothing of {ctx.client.name}'s is at a prep station.</div> : <table><tbody>{board.map((i) => <tr key={`${i.location}-${i.sku}`}><td><div className="row">{i.image ? <img className="thumb" src={i.image} alt="" /> : <div className="thumb" />}<div><div className="strong">{i.name}</div><div className="muted small">{i.sku}{stations.length > 1 ? ` · ${i.location}` : ''}</div></div></div></td><td className="n strong">{num(i.qty)}</td><td className="n muted">{i.per_carton ? many(Math.ceil(i.qty / i.per_carton), 'carton') : ''}</td></tr>)}</tbody></table>}</div>}
      {which && <LocPicker title={`${which.name}: which station is it at?`} locations={which.list} onPick={(l) => { const w = which; setWhich(null); setStation(l); out(w.code, undefined, l); }} onClose={() => setWhich(null)} />}
      {pick && <LocPicker title={now === 2 ? 'Where is it going?' : 'Where is it now?'} locations={prep && now === 2 ? stations : ctx.locations} current={from} onPick={(l) => { setPick(false); place(l); }} onClose={() => setPick(false)} />}
    </div>
  );
}
