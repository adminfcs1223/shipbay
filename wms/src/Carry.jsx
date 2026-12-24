// Carrying cartons from one location to another by scanning. It saves by itself when the destination is scanned (Derek, 2026-12-23).
//   prep:  scan where it is, the carton, the prep station. Scanning the carton once more at the station asks what it was used for: assembled into a drop's product, or just
//          scanned out (Derek, 2026-12-23). Either way it comes off stock. The records themselves stay in stock until the boxes are packed.
//   plain: scan where it is, the carton, where it goes. Nothing leaves stock.
import { useCallback, useEffect, useState } from 'react';
import { call, newKey, supabase } from './api.js';
import { num, many, beep, Flash, ScanBox, LocPicker, RetryBar, saveList, useUnsaved, Modal } from './ui.jsx';

export const isPrep = (n) => /^prep station \d+$/i.test(n || '');
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

const ASM = 'Assembled: '; // how it is written on the log line; wms_assembled() adds these up
/** What this carton can be assembled into: the kits of the client's drops that have it as a part, one line per kit. */
const kitsWith = (drops, sku) => { const by = new Map(); for (const d of drops || []) if (d.parts.some((x) => same(x.sku, sku))) { const k = by.get(d.sku); if (k) k.need += d.qty; else by.set(d.sku, { sku: d.sku, label: d.label, need: d.qty }); } return [...by.values()]; };

function Used({ u, drops, onClose, onUse }) {
  const [n, setN] = useState(u.n ? String(Math.min(u.n, u.l.qty)) : ''); const q = Number(n); const good = q > 0 && q <= u.l.qty; const kits = kitsWith(drops, u.p.sku);
  return (
    <Modal title={u.p.name} onClose={onClose} foot={<><button className="btn" onClick={onClose} data-testid="use-cancel">Cancel</button><button className="btn" disabled={!good} onClick={() => onUse(q, null)} data-testid="use-out">Just scan it out</button></>}>
      <div className="row wrap" style={{ alignItems: 'flex-end' }}><label className="field" style={{ width: 160 }}>How many<input inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ''))} data-testid="use-qty" /></label>
        {q !== u.l.qty && <button className="btn" onClick={() => setN(String(u.l.qty))} data-testid="use-all">All {num(u.l.qty)}</button>}<span className="muted" style={{ paddingBottom: 10 }}>{num(u.l.qty)} at {u.l.name}</span></div>
      {q > u.l.qty && <div className="err">{u.l.name} only has {num(u.l.qty)}.</div>}
      <h3 style={{ margin: '6px 0 0' }}>Mark as assembled</h3>
      {drops === null ? <div className="muted">Loading…</div> : <><div className="muted">Tap what you assembled. It saves right away.</div>
        <div className="locs">{kits.map((k) => <button key={k.sku} className="loc" style={{ minWidth: 200, padding: '16px 18px', fontSize: 18 }} disabled={!good} onClick={() => onUse(q, k)} data-testid={`asm-${k.sku}`}>{k.label}</button>)}</div></>}
    </Modal>);
}

export default function Carry({ ctx, prep, drops }) {
  const acct = ctx.client.id; const [from, setFrom] = useState(null); const [held, setHeld] = useState([]); const [to, setTo] = useState(null); const [outs, setOuts] = useState([]); // held: being moved, until the destination is scanned; outs: being scanned out
  const [flash, setFlash] = useState(null); const [busy, setBusy] = useState(false); const [qty, setQty] = useState(''); const [board, setBoard] = useState(null); const [pick, setPick] = useState(false); const [stuck, setStuck] = useState(false); const [which, setWhich] = useState(null); const [use, setUse] = useState(null); const [asm, setAsm] = useState([]);
  const stations = ctx.locations.filter((l) => isPrep(l.name)); const [station, setStation] = useState(null); // the last one used on this screen
  const target = `Prep Station ${stations.map((s) => s.name.replace(/^prep station /i, '')).join(' or ') || '1'}`;
  useUnsaved(held.length > 0 || outs.length > 0);
  const load = useCallback(() => {
    if (!prep) return; call('prep', { account: acct }).then((r) => setBoard(r.items)).catch(() => setBoard((b) => b || []));
    supabase.rpc('wms_assembled', { p_account: acct }).then(({ data }) => Array.isArray(data) && setAsm(data), () => {});
  }, [acct, prep]);
  useEffect(() => { load(); }, [load]);
  const bad = (title, text, kind = 'bad') => { beep(false); setFlash({ kind, title, text }); };
  const reset = () => { setFrom(null); setHeld([]); setTo(null); setOuts([]); setStuck(false); setFlash(null); };

  const place = (l) => {
    if (stuck) return bad('Press Try again first', 'The last save did not finish.', 'warn');
    if (held.length) {
      if (l.id === from.id) return bad(`Those cartons are already at ${l.name}`, prep ? `Scan ${target}.` : 'Scan where they are going.', 'warn');
      if (prep && !isPrep(l.name)) return bad(`${l.name} is not a prep station`, `Scan ${target}, or press Start over. To move stock somewhere else, use Move / scan out.`, 'warn');
      setTo(l); return save(held, l);
    }
    beep(true);
    if (prep && isPrep(l.name)) { setStation(l); setFrom(null); return setFlash({ kind: 'ok', title: l.name, text: 'Scan a carton that is here to scan it out.' }); }
    setFrom(l); setFlash({ kind: 'ok', title: `Taking from ${l.name}`, text: 'Now scan the carton.' });
  };
  // A carton at the station was scanned. When a drop uses it, ask what was assembled; otherwise it goes straight out.
  const used = (p, n, l) => { if (drops && !kitsWith(drops, p.sku).length) return addOut(p, n || 1, l); beep(true); setFlash(null); setQty(''); setUse({ p, n, l }); };
  const addOut = (p, n, l, kit) => {
    if (n > l.qty) return bad(`${l.name} only has ${num(l.qty)} of ${p.name}`, 'For what is left of a part carton, type its count first.');
    const one = [{ key: newKey(), sku: p.sku, name: p.name, image: p.image || null, left: l.qty - n, qty: n, shelf: { id: l.id, name: l.name }, kit: kit?.label, text: `${num(n)} ${p.name} ${kit ? `assembled into ${kit.label}` : `out of ${l.name}`}` }];
    setQty(''); setStation(l); setOuts(one); return save(one, null);
  };
  const onScan = async (code) => {
    const l = ctx.locations.find((x) => same(x.name, code)); if (l) return place(l);
    if (stuck) return bad('Press Try again first', 'The last save did not finish.', 'warn');
    if (!from && !prep) return bad('Scan where it is first', 'Scan the location label, then the carton.', 'warn');
    setBusy(true);
    try {
      const r = await call('scan', { account: acct, code }); if (r.kind === 'location') return await place(r.location);
      const p = r.product, n = Number(qty) || r.qty;
      if (!from) { // scanned again at a station: it is being used
        const at = p.locations.filter((x) => isPrep(x.name) && x.qty > 0); const one = at.length === 1 ? at[0] : at.find((x) => x.id === station?.id);
        const ask = Number(qty) || (r.kind === 'case' ? r.qty : 0); if (one) return await used(p, ask, one); if (at.length) return setWhich({ p, n: ask, list: at });
        return bad('That carton is not at a prep station yet', `Scan where it is now first${p.locations.length ? ` (${p.locations.map((x) => x.name).join(', ')})` : ''}, then the carton, then ${target}.`, 'warn');
      }
      const here = p.locations.find((x) => x.id === from.id)?.qty || 0; const has = held.filter((h) => h.sku === p.sku).reduce((t, h) => t + h.qty, 0);
      if (has + n > here) return bad(here ? `${from.name} only has ${num(here)} of ${p.name}` : `No ${p.name} at ${from.name}`, here ? (has ? `You are already carrying ${num(has)}.` : 'For a part carton, type its count first.') : `ShipHero has it at ${p.locations.map((x) => x.name).join(', ') || 'no location'}.`);
      beep(true); setQty(''); setHeld((x) => [...x, { key: newKey(), sku: p.sku, name: p.name, qty: n, code, text: `${num(n)} ${p.name}` }]);
      setFlash({ kind: 'ok', big: num(n), image: p.image || null, title: p.name, text: prep ? `Now scan ${target}, or another carton.` : 'Now scan where it goes, or another carton.' });
    } catch (e) { bad(e.message, e.data?.unknown ? 'Set the carton code on the product in Products, then scan again.' : undefined); } finally { setBusy(false); }
  };
  const save = async (list, dest) => { // dest: where the carried cartons go. None: the cartons are scanned out.
    setBusy(true); const moving = !!dest;
    try {
      const done = moving ? await saveList(list, setHeld, (h) => call(prep ? 'to_prep' : 'move', { account: acct, sku: h.sku, qty: h.qty, code: h.code, from_id: from.id, from: from.name, to_id: dest.id, to: dest.name, key: h.key }))
        : await saveList(list, setOuts, (o) => call('quick', { account: acct, mode: 'prep_out', code: o.sku, qty: o.qty, shelf: o.shelf, key: o.key, note: o.kit ? `${ASM}${o.kit}` : undefined }));
      const units = done.reduce((t, x) => t + x.it.qty, 0); setStuck(false); beep(true); const logId = done.length === 1 ? done[0].r.log?.id : undefined;
      if (moving) { if (prep) setStation(dest); setFrom(null); setTo(null); setFlash({ kind: 'ok', big: num(units), title: `Saved: ${many(done.length, 'carton')} now at ${dest.name}`, text: prep ? 'Scan the carton again once it is used to mark it assembled.' : `From ${from.name}`, logId }); }
      else { const o = list[list.length - 1]; setFlash({ kind: 'ok', big: `−${num(units)}`, image: o.image, title: o.kit ? `${o.name}: assembled into ${o.kit}` : `${o.name} out of ${o.shelf.name}`, text: `Saved. ${num(o.left)} left at ${o.shelf.name}.`, logId }); }
    } catch (e) {
      const off = !!e.data?.offline; setStuck(off); if (!off) { if (moving) setTo(null); else setOuts([]); }
      bad(e.message, off ? 'Press Try again. It will not count twice.' : moving ? `${many(e.left?.length || 0, 'carton')} not moved. Scan where it goes to try again, or press Start over.` : 'That carton was not saved. Scan it again.');
    }
    finally { setBusy(false); load(); }
  };
  const undo = async (id) => { try { await call('undo', { account: acct, log_id: id }); setFlash({ kind: 'warn', title: 'Undone', text: 'Stock is back where it was.' }); load(); } catch (e) { bad(e.message); } };
  const now = !from ? 0 : held.length ? 2 : 1;
  const steps = [['Where it is', from?.name], ['Carton', held.length ? many(held.length, 'carton') : null], [prep ? target : 'Where it goes', to?.name]];
  return (
    <div className="stack">
      <div className="steps" data-testid="carry-steps">{steps.map(([t, v], i) => <div key={t} className={`step${i === now ? ' on' : i < now && !outs.length ? ' did' : ''}`}><i>{i + 1}</i><span>{v ? <><small>{t}</small><b>{v}</b></> : t}</span></div>)}</div>
      {prep && <div className="muted">Once a carton is used at the station, scan it again and mark what you assembled. That takes it off stock. Every scan saves by itself.</div>}
      <ScanBox onScan={onScan} busy={busy || !!use} placeholder={stuck ? 'Press Try again' : now === 0 ? (prep ? 'Scan where it is, or a carton at the station' : 'Scan where it is') : now === 1 ? 'Scan the carton' : prep ? `Scan ${target}` : 'Scan where it goes'} />
      {stuck && <RetryBar title={held.length ? `${from.name} to ${to.name}` : 'Scan out'} rows={held.length ? held : outs} busy={busy} onSave={() => (held.length ? save(held, to) : save(outs, null))} />}
      <div className="row wrap" style={{ alignItems: 'flex-end' }}><label className="field" style={{ width: 300 }}>Not a full carton? Type the count, then scan<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Full carton" data-testid="carry-qty" /></label>
        <button className="btn" onClick={() => setPick(true)} data-testid="carry-pick">{held.length ? (prep ? 'Pick the station' : 'Pick where it goes') : 'Pick a location'}</button>
        {(from || held.length > 0 || outs.length > 0) && !stuck && <button className="linkbtn" onClick={reset} data-testid="carry-reset">Start over</button>}</div>
      <Flash f={flash} onUndo={undo} />
      {prep && <div className="card" data-testid="prep-board"><div className="head"><h3>At the prep stations</h3><span className="muted small">Moved here, not scanned out yet</span></div>
        {!board ? <div className="empty">Loading…</div> : !board.length ? <div className="empty">Nothing of {ctx.client.name}'s is at a prep station.</div> : <table><tbody>{board.map((i) => <tr key={`${i.location}-${i.sku}`}><td><div className="row">{i.image ? <img className="thumb" src={i.image} alt="" /> : <div className="thumb" />}<div><div className="strong">{i.name}</div><div className="muted small">{i.sku} · {i.location}</div></div></div></td><td className="n strong">{num(i.qty)}</td><td className="n muted">{i.per_carton ? many(Math.ceil(i.qty / i.per_carton), 'carton') : ''}</td><td className="n"><button className="btn sm" disabled={busy || stuck || held.length > 0} onClick={() => setUse({ p: { sku: i.sku, name: i.name, image: i.image }, n: Math.min(i.qty, i.per_carton || i.qty), l: { id: i.location_id, name: i.location, qty: i.qty } })} data-testid={`use-${i.sku}`}>Mark as used</button></td></tr>)}</tbody></table>}</div>}
      {prep && asm.length > 0 && <div className="card" data-testid="asm-board"><div className="head"><h3>Assembled so far</h3><span className="muted small">Taken off stock with Mark as assembled</span></div>
        <table><tbody>{asm.map((x) => { const d = (drops || []).filter((y) => (drops || []).find((z) => z.label === x.into)?.sku === y.sku); const need = d.reduce((t, y) => t + y.qty, 0); const part = d.flatMap((y) => y.parts).find((y) => same(y.sku, x.sku));
          return <tr key={`${x.into}-${x.sku}`}><td><div className="strong">{x.into}</div><div className="muted small">{part?.name || x.sku}</div></td><td className="n strong">{num(x.qty)}{need > 0 && <span className="muted" style={{ fontWeight: 600 }}> of {num(need)}</span>}</td></tr>; })}</tbody></table></div>}
      {use && <Used u={use} drops={drops} onClose={() => setUse(null)} onUse={(n, kit) => { const u = use; setUse(null); addOut(u.p, n, u.l, kit); }} />}
      {which && <LocPicker title={`${which.p.name}: which station is it at?`} locations={which.list} onPick={(l) => { const w = which; setWhich(null); used(w.p, w.n, l); }} onClose={() => setWhich(null)} />}
      {pick && <LocPicker title={held.length ? 'Where is it going?' : 'Where is it now?'} locations={prep && held.length ? stations : ctx.locations} current={to || from} onPick={(l) => { setPick(false); place(l); }} onClose={() => setPick(false)} />}
    </div>
  );
}
