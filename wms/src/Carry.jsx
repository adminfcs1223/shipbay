// Carrying cartons from one location to another by scanning, then Save to WMS (Derek, 2026-12-22). Nothing changes in ShipHero before that button.
//   prep:  scan where it is, the carton, the prep station, save. Scanning the carton once more at the station, and saving, takes it off stock.
//   plain: scan where it is, the carton, where it goes, save. Nothing leaves stock.
import { useCallback, useEffect, useState } from 'react';
import { call, newKey } from './api.js';
import { num, many, beep, Flash, ScanBox, LocPicker, SaveBar, saveList, useUnsaved } from './ui.jsx';

export const isPrep = (n) => /^prep station \d+$/i.test(n || '');
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export default function Carry({ ctx, prep }) {
  const acct = ctx.client.id; const [from, setFrom] = useState(null); const [held, setHeld] = useState([]); const [to, setTo] = useState(null); const [outs, setOuts] = useState([]); // held: being moved; outs: scanned out at a station. Neither is saved yet.
  const [flash, setFlash] = useState(null); const [busy, setBusy] = useState(false); const [qty, setQty] = useState(''); const [board, setBoard] = useState(null); const [pick, setPick] = useState(false); const [stuck, setStuck] = useState(false); const [which, setWhich] = useState(null);
  const stations = ctx.locations.filter((l) => isPrep(l.name)); const [station, setStation] = useState(null); // the last one used on this screen
  const target = `Prep Station ${stations.map((s) => s.name.replace(/^prep station /i, '')).join(' or ') || '1'}`;
  useUnsaved(held.length > 0 || outs.length > 0);
  const load = useCallback(() => (prep ? call('prep', { account: acct }).then((r) => setBoard(r.items)).catch(() => setBoard((b) => b || [])) : null), [acct, prep]);
  useEffect(() => { load(); }, [load]);
  const bad = (title, text, kind = 'bad') => { beep(false); setFlash({ kind, title, text }); };
  const reset = () => { setFrom(null); setHeld([]); setTo(null); setOuts([]); setStuck(false); setFlash(null); };

  const place = (l) => {
    if (stuck) return bad('Press Save to WMS first', 'The last save did not finish.', 'warn');
    if (held.length) {
      if (l.id === from.id) return bad(`Those cartons are already at ${l.name}`, prep ? `Scan ${target}.` : 'Scan where they are going.', 'warn');
      if (prep && !isPrep(l.name)) return bad(`${l.name} is not a prep station`, `Scan ${target}, or press Start over. To move stock somewhere else, use Move / scan out.`, 'warn');
      beep(true); setTo(l); return setFlash({ kind: 'ok', title: `To ${l.name}`, text: 'Press Save to WMS.' });
    }
    if (outs.length && !(prep && isPrep(l.name))) return bad('Save what you scanned out first', 'Press Save to WMS, then start the next move.', 'warn');
    beep(true);
    if (prep && isPrep(l.name)) { setStation(l); setFrom(null); return setFlash({ kind: 'ok', title: l.name, text: 'Scan a carton that is here to scan it out.' }); }
    setFrom(l); setFlash({ kind: 'ok', title: `Taking from ${l.name}`, text: 'Now scan the carton.' });
  };
  const addOut = (p, code, n, l) => {
    const have = l.qty - outs.filter((x) => x.sku === p.sku && x.shelf.id === l.id).reduce((t, x) => t + x.qty, 0);
    if (n > have) return bad(`${l.name} only has ${num(have)} more of ${p.name}`, 'For what is left of a part carton, type its count first.');
    beep(true); setQty(''); setStation(l); setOuts((x) => [...x, { key: newKey(), sku: p.sku, name: p.name, qty: n, shelf: { id: l.id, name: l.name }, text: `${num(n)} ${p.name} out of ${l.name}` }]);
    setFlash({ kind: 'ok', big: `−${num(n)}`, image: p.image || null, title: `${p.name} out of ${l.name}`, text: 'Scan another carton, or press Save to WMS.' });
  };
  const onScan = async (code) => {
    const l = ctx.locations.find((x) => same(x.name, code)); if (l) return place(l);
    if (stuck) return bad('Press Save to WMS first', 'The last save did not finish.', 'warn');
    if (to) return bad('Save this move first', 'Press Save to WMS, then scan the next one.', 'warn');
    if (!from && !prep) return bad('Scan where it is first', 'Scan the location label, then the carton.', 'warn');
    setBusy(true);
    try {
      const r = await call('scan', { account: acct, code }); if (r.kind === 'location') return place(r.location);
      const p = r.product, n = Number(qty) || r.qty;
      if (!from) { // scanned again at a station: it is being used
        const at = p.locations.filter((x) => isPrep(x.name) && x.qty > 0); const one = at.length === 1 ? at[0] : at.find((x) => x.id === station?.id);
        if (one) return addOut(p, code, n, one); if (at.length) return setWhich({ p, code, n, list: at });
        return bad('That carton is not at a prep station yet', `Scan where it is now first${p.locations.length ? ` (${p.locations.map((x) => x.name).join(', ')})` : ''}, then the carton, then ${target}.`, 'warn');
      }
      const here = p.locations.find((x) => x.id === from.id)?.qty || 0; const has = held.filter((h) => h.sku === p.sku).reduce((t, h) => t + h.qty, 0);
      if (has + n > here) return bad(here ? `${from.name} only has ${num(here)} of ${p.name}` : `No ${p.name} at ${from.name}`, here ? (has ? `You are already carrying ${num(has)}.` : 'For a part carton, type its count first.') : `ShipHero has it at ${p.locations.map((x) => x.name).join(', ') || 'no location'}.`);
      beep(true); setQty(''); setHeld((x) => [...x, { key: newKey(), sku: p.sku, name: p.name, qty: n, code, text: `${num(n)} ${p.name}` }]);
      setFlash({ kind: 'ok', big: num(n), image: p.image || null, title: p.name, text: prep ? `Now scan ${target}, or another carton.` : 'Now scan where it goes, or another carton.' });
    } catch (e) { bad(e.message, e.data?.unknown ? 'Set the carton code on the product in Products, then scan again.' : undefined); } finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); const moving = held.length > 0;
    try {
      const done = moving ? await saveList(held, setHeld, (h) => call(prep ? 'to_prep' : 'move', { account: acct, sku: h.sku, qty: h.qty, code: h.code, from_id: from.id, from: from.name, to_id: to.id, to: to.name, key: h.key }))
        : await saveList(outs, setOuts, (o) => call('quick', { account: acct, mode: 'prep_out', code: o.sku, qty: o.qty, shelf: o.shelf, key: o.key }));
      const units = done.reduce((t, x) => t + x.it.qty, 0); setStuck(false); beep(true); const logId = done.length === 1 ? done[0].r.log?.id : undefined;
      if (moving) { if (prep) setStation(to); setFrom(null); setTo(null); setFlash({ kind: 'ok', big: num(units), title: `Saved: ${many(done.length, 'carton')} now at ${to.name}`, text: prep ? 'Scan the carton again when you open it to scan it out.' : `From ${from.name}`, logId }); }
      else setFlash({ kind: 'ok', big: `−${num(units)}`, title: `Saved: ${many(done.length, 'carton')} scanned out`, text: 'Taken off stock in ShipHero.', logId });
    } catch (e) { setStuck(!!e.data?.offline); bad(e.message, e.data?.offline ? 'Press Save to WMS again. It will not count twice.' : `${many(e.left?.length || 0, 'carton')} not saved yet.`); }
    finally { setBusy(false); load(); }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); setFlash({ kind: 'warn', title: 'Undone', text: 'Stock is back where it was.' }); load(); } catch (e) { bad(e.message); } };
  const now = outs.length || to ? 3 : !from ? 0 : held.length ? 2 : 1; const drop = (set, list) => (i) => set(list.filter((_, j) => j !== i));
  const steps = [['Where it is', from?.name], ['Carton', held.length ? many(held.length, 'carton') : null], [prep ? target : 'Where it goes', to?.name], ['Save to WMS', null]];
  const warn = stuck ? 'The connection dropped. Press Save to WMS again. It will not count twice.' : undefined;
  return (
    <div className="stack">
      <div className="steps" data-testid="carry-steps">{steps.map(([t, v], i) => <div key={t} className={`step${i === now ? ' on' : i < now && !outs.length ? ' did' : ''}`}><i>{i + 1}</i><span>{v ? <><small>{t}</small><b>{v}</b></> : t}</span></div>)}</div>
      {prep && <div className="muted">When you open a carton at the station, scan it again and save. That takes it off stock.</div>}
      <ScanBox onScan={onScan} busy={busy} placeholder={outs.length ? 'Scan another carton, or save' : to ? 'Press Save to WMS' : now === 0 ? (prep ? 'Scan where it is, or a carton at the station' : 'Scan where it is') : now === 1 ? 'Scan the carton' : prep ? `Scan ${target}` : 'Scan where it goes'} />
      {to && held.length > 0 && <SaveBar title={`${from.name} to ${to.name}`} rows={held} busy={busy} onSave={save} warn={warn} onRemove={stuck ? undefined : (i) => { drop(setHeld, held)(i); if (held.length === 1) reset(); }} />}
      {outs.length > 0 && <SaveBar title={`Scan out ${many(outs.length, 'carton')}`} rows={outs} busy={busy} onSave={save} warn={warn} onRemove={stuck ? undefined : drop(setOuts, outs)} />}
      <div className="row wrap" style={{ alignItems: 'flex-end' }}><label className="field" style={{ width: 300 }}>Not a full carton? Type the count, then scan<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Full carton" data-testid="carry-qty" /></label>
        <button className="btn" onClick={() => setPick(true)} data-testid="carry-pick">{held.length ? (prep ? 'Pick the station' : 'Pick where it goes') : 'Pick a location'}</button>
        {(from || held.length > 0 || outs.length > 0) && !stuck && <button className="linkbtn" onClick={reset} data-testid="carry-reset">Start over</button>}</div>
      <Flash f={flash} onUndo={undo} />
      {prep && <div className="card" data-testid="prep-board"><div className="head"><h3>At the prep stations</h3><span className="muted small">Moved here, not scanned out yet</span></div>
        {!board ? <div className="empty">Loading…</div> : !board.length ? <div className="empty">Nothing of {ctx.client.name}'s is at a prep station.</div> : <table><tbody>{board.map((i) => <tr key={`${i.location}-${i.sku}`}><td><div className="row">{i.image ? <img className="thumb" src={i.image} alt="" /> : <div className="thumb" />}<div><div className="strong">{i.name}</div><div className="muted small">{i.sku} · {i.location}</div></div></div></td><td className="n strong">{num(i.qty)}</td><td className="n muted">{i.per_carton ? many(Math.ceil(i.qty / i.per_carton), 'carton') : ''}</td></tr>)}</tbody></table>}</div>}
      {which && <LocPicker title={`${which.p.name}: which station is it at?`} locations={which.list} onPick={(l) => { const w = which; setWhich(null); addOut(w.p, w.code, w.n, l); }} onClose={() => setWhich(null)} />}
      {pick && <LocPicker title={held.length ? 'Where is it going?' : 'Where is it now?'} locations={prep && held.length ? stations : ctx.locations} current={to || from} onPick={(l) => { setPick(false); place(l); }} onClose={() => setPick(false)} />}
    </div>
  );
}
