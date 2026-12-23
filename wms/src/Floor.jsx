// Floor (Derek, 2026-12-22): the Hillsborough floor with what ShipHero holds at each position. Numbering is Derek's drawing of
// 2026-12-22 (replaces the Nexus map v6 numbers): four rows of 13, each counted from the entrance end up: P-01 to P-13 on the outside
// left, P-14 to P-26, across the walkway P-27 to P-39, P-40 to P-52. Prep with STG-01/02 and Prep Station 1 bottom left, STG-03/04 and Prep Station 2 across the walkway on the right.
// The drawing is fixed here; which positions exist in ShipHero and what stands on
// them is read from ShipHero every time. A position that ShipHero does not have is drawn dashed: nothing can be recorded there.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { call, newKey } from './api.js';

const num = (n) => Number(n || 0).toLocaleString('en-US');
const code = (n) => `P-${String(n).padStart(2, '0')}`;
const run = (from, x) => Array.from({ length: 13 }, (_, i) => ({ code: code(from + i), x, y: 13 - i }));
export const POSITIONS = [...run(1, 1), ...run(14, 2), ...run(27, 4), ...run(40, 5), { code: 'Prep Station 1', x: '1 / 3', y: 18 }, { code: 'Prep Station 2', x: '4 / 6', y: 18 }, { code: 'STG-01', x: 1, y: 16 }, { code: 'STG-02', x: 2, y: 16 }, { code: 'STG-03', x: 4, y: 16 }, { code: 'STG-04', x: 5, y: 16 }];
const TOP = 3; // rows above the first position: exit, receiving / outbound, dock
const short = (n) => (n.length > 12 ? n.split(/\s+/)[0] : n);
const SHELF = /^(S\d+)-([A-Z])-(\d+)$/;

export default function Floor({ ctx }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [sel, setSel] = useState(null); const [q, setQ] = useState(''); const [note, setNote] = useState('');
  const load = useCallback(async () => { setBusy(true); try { setD(await call('floor')); setErr(''); } catch (e) { setErr(e.message); } finally { setBusy(false); } }, []);
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load(); }, 60_000); return () => clearInterval(t); }, [load]);
  const at = useMemo(() => { const m = new Map(); for (const i of d?.items || []) { if (!m.has(i.location)) m.set(i.location, []); m.get(i.location).push(i); } return m; }, [d]);
  const known = useMemo(() => new Map((d?.locations || []).map((l) => [l.name, l])), [d]);
  const find = q.trim().toLowerCase(); const hit = (c) => !!find && (c.toLowerCase().includes(find) || (at.get(c) || []).some((i) => `${i.sku} ${i.name} ${i.client}`.toLowerCase().includes(find)));
  if (!d) return <div className="card"><div className={`empty${err ? ' err' : ''}`}>{err || 'Reading the floor from ShipHero…'}</div></div>;

  const tile = (c, style, label) => {
    const items = at.get(c) || []; const has = known.has(c); const who = [...new Set(items.map((i) => i.client))];
    return (
      <button key={c} type="button" style={style} data-testid={`pos-${c}`} aria-pressed={sel === c} title={!has ? `${c}: not set up in ShipHero` : items.length ? `${c}: ${items.map((i) => `${num(i.qty)} ${i.name}`).join(', ')}` : `${c}: empty in ShipHero`}
        className={`fl-pos ${!has ? 'none' : items.length ? 'full' : 'open'}${sel === c ? ' sel' : ''}${find ? (hit(c) ? ' hit' : ' dim') : ''}`} onClick={() => { setSel(c); setNote(''); if (window.innerWidth <= 1100) setTimeout(() => document.querySelector('[data-testid=floor-detail]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }}>
        <b>{label || c}</b>{items.length > 0 && <small>{who.length === 1 ? short(who[0]) : `${who.length} clients`}</small>}
      </button>);
  };
  const place = (p) => ({ gridColumn: p.x, gridRow: p.y + TOP });
  const drawn = new Set(POSITIONS.map((p) => p.code)); const shelves = {}; const other = [];
  for (const l of d.locations) { const m = l.name.match(SHELF); if (m) { const s = (shelves[m[1]] ||= { levels: new Set(), bays: new Set() }); s.levels.add(m[2]); s.bays.add(m[3]); } else if (!drawn.has(l.name)) other.push(l.name); }
  const pallets = POSITIONS.filter((p) => p.code.startsWith('P-') && known.has(p.code)); const full = pallets.filter((p) => at.has(p.code)).length;
  const matches = find ? [...known.keys()].filter(hit) : [];

  return (
    <div className="stack">
      <div className="row wrap">
        <input className="input grow" type="search" placeholder="Find a product, client or position on the floor" value={q} onChange={(e) => setQ(e.target.value)} data-testid="floor-find" />
        <button className="btn" onClick={load} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button>
      </div>
      {find && <div className="muted">{matches.length ? `At ${matches.join(', ')}` : 'Nothing on the floor matches.'}</div>}
      {err && <div className="flash bad"><div className="t">{err}</div></div>}
      <div className="fl-wrap">
        <div className="card fl-card">
          <div className="fl-legend"><span><i className="full" />Has stock</span><span><i className="open" />Empty in ShipHero</span><span><i className="none" />Not in ShipHero</span><span className="grow" /><b>{full} of {pallets.length} positions in use</b></div>
          <div className="fl-map" data-testid="floor-map">
            <div className="fl-mark" style={{ gridColumn: '1 / 3', gridRow: 1 }}>Exit</div><div className="fl-mark" style={{ gridColumn: '4 / 6', gridRow: 1 }}>Dock</div>
            <div className="fl-area" style={{ gridColumn: '1 / 3', gridRow: '2 / 4' }}>Receiving / outbound</div>
            <div className="fl-walk" style={{ gridColumn: 3, gridRow: `2 / ${TOP + 19}` }}>Walkway</div>
            <div className="fl-area prep" style={{ gridColumn: '1 / 3', gridRow: `${TOP + 14} / ${TOP + 19}` }}>Prep</div>
            <div className="fl-area prep" style={{ gridColumn: '4 / 6', gridRow: `${TOP + 17} / ${TOP + 19}` }}>Prep area</div>
            {POSITIONS.map((p) => tile(p.code, place(p)))}
            <div className="fl-mark" style={{ gridColumn: '2 / 5', gridRow: TOP + 19 }}>Entrance</div>
          </div>
        </div>
        <div className="stack fl-side">
          <Detail key={sel || 'none'} at={sel} items={sel ? at.get(sel) || [] : []} known={known} ctx={ctx} note={note} onMoved={(t) => { setNote(t); load(); }} />
          {Object.keys(shelves).sort().map((s) => { const levels = [...shelves[s].levels].sort().reverse(), bays = [...shelves[s].bays].sort(); return (
            <div className="card" key={s}><div className="head"><h3>Shelf {s}</h3><span className="muted small">Level A at the bottom</span></div>
              <div className="fl-shelf" style={{ gridTemplateColumns: `24px repeat(${bays.length}, minmax(0, 1fr))` }}>{levels.map((l) => [<span key={l} className="lv">{l}</span>, ...bays.map((b) => tile(`${s}-${l}-${b}`, undefined, `${l}-${b}`))])}</div></div>); })}
          {other.length > 0 && <div className="card"><div className="head"><h3>Other ShipHero locations</h3></div><div className="fl-shelf" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>{other.map((c) => tile(c))}</div></div>}
        </div>
      </div>
    </div>
  );
}

function Detail({ at, items, known, ctx, note, onMoved }) {
  if (!at) return <div className="card"><div className="empty">Tap a position to see what is on it.</div></div>;
  return (
    <div className="card" data-testid="floor-detail">
      <div className="head"><h2>{at}</h2><span className="muted small">{items.length ? `${num(items.reduce((t, i) => t + i.qty, 0))} units` : ''}</span></div>
      {note && <div className="fl-pad"><span className="pill ok">{note}</span></div>}
      {!known.has(at) ? <div className="empty">{at} is on the floor plan but not set up in ShipHero, so nothing can be recorded here.</div>
        : !items.length ? <div className="empty">ShipHero has nothing at {at}.</div>
          : <div className="fl-items">{items.map((i) => <Item key={`${i.account}-${i.sku}`} i={i} from={at} known={known} ctx={ctx} onMoved={onMoved} />)}</div>}
    </div>
  );
}
function Item({ i, from, known, ctx, onMoved }) {
  const [open, setOpen] = useState(false); const [qty, setQty] = useState(String(i.qty)); const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [key, setKey] = useState(newKey);
  const full = i.per_carton ? Math.floor(i.qty / i.per_carton) : 0; const loose = i.per_carton ? i.qty % i.per_carton : 0;
  const reset = () => { setKey(newKey()); setErr(''); };
  const move = async () => {
    setBusy(true); setErr(''); const f = known.get(from), t = known.get(to);
    try { await call('move', { account: i.account, sku: i.sku, qty: Number(qty), from_id: f.id, to_id: t.id, from, to, key }); onMoved(`Moved ${num(qty)} ${i.name} to ${to}`); }
    catch (e) { setErr(e.message); if (!e.data?.offline) setKey(newKey()); } finally { setBusy(false); } // same key after a lost connection, so it cannot move twice
  };
  return (
    <div className="fl-item">
      <div className="row">{i.image ? <img className="thumb" src={i.image} alt="" /> : <div className="thumb" />}<div className="grow"><div className="strong">{i.name}</div><div className="muted small">{i.client} · {i.sku}</div></div>
        <div style={{ textAlign: 'right' }}><div className="strong">{num(i.qty)}</div>{i.per_carton && <div className="muted small">{full ? `${num(full)} ${full === 1 ? 'carton' : 'cartons'} of ${num(i.per_carton)}` : ''}{full && loose ? ' + ' : ''}{loose ? `${num(loose)} loose` : ''}</div>}</div></div>
      {ctx.can('move') && !open && <button className="linkbtn" onClick={() => { setOpen(true); setQty(String(i.qty)); }}>Move</button>}
      {open && <div className="row wrap" style={{ marginTop: 10 }}>
        <input className="input" style={{ width: 100 }} inputMode="numeric" aria-label="How many" value={qty} onChange={(e) => { setQty(e.target.value.replace(/\D/g, '')); reset(); }} data-testid="fl-qty" />
        <span className="muted">to</span><select className="input" style={{ width: 130 }} aria-label="Where to" value={to} onChange={(e) => { setTo(e.target.value); reset(); }} data-testid="fl-to"><option value="">Position…</option>{[...known.keys()].filter((c) => c !== from).map((c) => <option key={c}>{c}</option>)}</select>
        <button className="btn primary sm" disabled={busy || !to || !(Number(qty) > 0) || Number(qty) > i.qty} onClick={move} data-testid="fl-move">{busy ? 'Saving…' : 'Save to WMS'}</button><button className="linkbtn" onClick={() => setOpen(false)}>Cancel</button></div>}
      {err && <div className="err" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}
