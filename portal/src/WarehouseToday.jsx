// The warehouse board on the admin Home (Derek, 2026-12-22): orders due, orders packed, stock coming in and going out, and the
// last things done on the floor. Read live from ShipHero and the WMS (`wms` function, action today). Changes nothing.
import { useCallback, useEffect, useRef, useState } from 'react';
import { fn, supabase } from './lib';
import { num, estShip, orderPill } from './clientKit';
import { openWms } from './pages/ShipHeroWindow';

const EVERY = 3 * 60_000; // it shares ShipHero's request credits with the floor scanners
const s = (n, w) => `${num(n)} ${w}${Number(n) === 1 ? '' : 's'}`;
const WHEN = { late: ['Late', 'bad'], today: ['Today', 'warn'], tomorrow: ['Tomorrow', 'ok'], later: ['Later', 'muted'] };
const STATE = { ready: ['Ready to pack', 'ok'], stock: ['Waiting on stock', 'warn'], hold: ['On hold', 'muted'] };
const DID = { receive: 'Received', scan_out: 'Scanned out', put_back: 'Put back', move: 'Moved', pack: 'Packed', po_close: 'Closed delivery' };
const dueDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No date');
const clock = (d) => { const t = new Date(d); return new Date().toDateString() === t.toDateString() ? t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };

const plusDay = (day) => new Date(new Date(`${day}T12:00:00Z`).getTime() + 86400_000).toISOString().slice(0, 10);
const RANK = { late: 0, today: 1, tomorrow: 2, later: 3 };
// A drop's estimated ship date is kept on the dashboard, so it stands in for ShipHero's date on the board and in the due counts.
export function withShipDates(d, mine) {
  const due = { ...d.due };
  const orders = d.orders.map((o) => {
    const m = mine[o.id]; const est = m && estShip(m); if (!est || est === o.due) return o;
    const when = est === d.day ? 'today' : est === plusDay(d.day) ? 'tomorrow' : 'later';
    due[o.when] -= 1; due[when] += 1; return { ...o, due: est, when };
  }).sort((a, b) => RANK[a.when] - RANK[b.when] || String(a.due || '9').localeCompare(String(b.due || '9')));
  return { ...d, due, orders };
}

export default function WarehouseToday() {
  const [raw, setD] = useState(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [all, setAll] = useState(false); const [opening, setOpening] = useState(false);
  const [here, setHere] = useState(new Set()); const [mine, setMine] = useState({}); /* mine: the dashboard's own row, by ShipHero order */ const live = useRef(true);
  const load = useCallback(async () => { setBusy(true); const r = await fn('wms', { action: 'today' }); if (!live.current) return; setBusy(false); if (!r?.ok) { setErr(r?.error || 'Could not read the warehouse. Try again.'); return; } setErr('');
    // read before the board is drawn, so a drop never shows ShipHero's date first
    if (r.orders.length) { const { data } = await supabase.from('orders').select('shiphero_order_id, order_number, status, source, ship_by, order_lines(qty, qty_verified)').in('shiphero_order_id', r.orders.map((o) => o.id)); if (!live.current) return; if (data) setMine(Object.fromEntries(data.map((x) => [x.shiphero_order_id, { ...x, units: x.order_lines.reduce((t, l) => t + (l.qty || 0), 0), units_verified: x.order_lines.reduce((t, l) => t + (l.qty_verified || 0), 0) }]))); }
    setD(r);
    if (r.pos.length) { const { data } = await supabase.from('inbound_shipments').select('shiphero_po_id').in('shiphero_po_id', r.pos.map((p) => p.id)).not('delivered_at', 'is', null); if (live.current) setHere(new Set((data || []).map((x) => x.shiphero_po_id))); } // in the building, not counted yet
  }, []);
  useEffect(() => { live.current = true; load(); const t = setInterval(() => { if (!document.hidden) load(); }, EVERY); return () => { live.current = false; clearInterval(t); }; }, [load]);
  const wms = async () => { setOpening(true); const e = await openWms(); if (!live.current) return; setOpening(false); if (e) setErr(e); };

  const d = raw && withShipDates(raw, mine);
  const packed = d ? d.packed.labels + d.packed.boxes : 0;
  const tiles = d && [
    ['due', 'Due today', d.due.today, `${num(d.due.tomorrow)} due tomorrow`, d.due.today ? 'warn' : ''],
    ['late', 'Late', d.due.late, d.due.late ? 'Past the ship-by date' : 'Nothing late', d.due.late ? 'bad' : ''],
    ['packed', 'Packed today', packed, `${s(d.packed.labels, 'label')} · ${num(d.packed.boxes)} ${d.packed.boxes === 1 ? 'box' : 'boxes'} logged`, ''],
    ['ready', 'Ready to pack', d.state.ready, `${num(d.state.stock)} waiting on stock · ${num(d.state.hold)} on hold`, ''],
    ['in', 'Received today', d.received.units, `units, ${s(d.received.scans, 'scan')}`, ''],
    ['out', 'Scanned out today', d.used.units, `units, ${s(d.used.scans, 'scan')}`, '']];
  // Boxes logged under Pack move an order on from ShipHero's own state.
  const stateOf = (o) => { const m = mine[o.id]; return m && (estShip(m) || m.units_verified > 0) ? orderPill(m) : STATE[o.state]; };
  const rows = d ? (all ? d.orders : d.orders.slice(0, 6)) : [];
  return (
    <section className="wt" data-testid="warehouse-today">
      <div className="bb-top"><h2>Warehouse today<span className="dot">.</span></h2>{d && <span className="sm">Updated {clock(d.at)}</span>}<div style={{ flex: 1 }} />
        <button className="btn-sm" onClick={load} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button><button className="btn-sm primary" onClick={wms} disabled={opening}>{opening ? 'Opening…' : 'Open WMS'}</button></div>
      {err && <div className="msg err">{err}</div>}
      {!d ? !err && <div className="card"><div className="empty">Reading the warehouse…</div></div> : <>
        <div className="wt-tiles">{tiles.map(([k, label, n, sub, tone]) => <div key={k} className={`card ${tone}`} data-testid={`wt-${k}`}><small>{label}</small><b>{num(n)}</b><span>{sub}</span></div>)}</div>
        <div className="wt-grid">
          <div className="card">
            <div className="cardhead"><h3>Open orders</h3><span className="sm">{num(d.open)} open</span></div>
            {!d.orders.length ? <div className="empty">No open orders.</div> : <div className="tablewrap"><table className="ordertable"><thead><tr><th>Ship by</th><th>Order</th><th>Client</th><th className="n">Units</th><th>Status</th></tr></thead>
              <tbody>{rows.map((o) => <tr key={o.id}><td className="wt-by"><span className={`statuspill ${WHEN[o.when][1]}`}>{WHEN[o.when][0]}</span> <span className="sm">{dueDay(o.due)}</span></td><td><b>{o.number}</b></td><td>{o.client}</td><td className="n">{num(o.units)}</td><td><span className={`statuspill ${stateOf(o)[1]}`}>{stateOf(o)[0]}</span></td></tr>)}</tbody></table></div>}
            {(d.away || []).map((a) => <p key={a.client} className="sm wt-away">Not counted: {s(a.orders, 'open order')} from {a.client}. None of their stock is here yet.</p>)}
            {d.orders.length > 6 && <button className="cv-link wt-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${num(d.orders.length)}`}</button>}
          </div>
          <div className="cv-stack">
            <div className="card">
              <div className="cardhead"><h3>Being received</h3></div>
              {!d.pos.length ? <div className="empty">No open deliveries.</div> : <ul className="wt-list">{d.pos.map((p) => <li key={p.id}><div><b>{p.number}</b><small>{p.client}{here.has(p.id) && !p.received ? ' · Delivered, awaiting receival' : ''}</small></div><span>{num(p.received)} of {num(p.expected)}</span><i><u style={{ width: `${Math.min(100, Math.round((p.received / p.expected) * 100))}%` }} /></i></li>)}</ul>}
            </div>
            <div className="card" data-testid="wt-prep">
              <div className="cardhead"><h3>At the prep stations</h3></div>
              {!(d.prep || []).length ? <div className="empty">Nothing at the prep stations.</div> : <ul className="wt-list">{d.prep.map((p) => <li key={`${p.station}-${p.client}-${p.sku}`}><div><b>{p.name}</b><small>{[p.station, p.sku, p.client].filter(Boolean).join(' · ')}</small></div><span>{num(p.qty)}</span></li>)}</ul>}
            </div>
            <div className="card">
              <div className="cardhead"><h3>Latest on the floor</h3></div>
              {!d.recent.length ? <div className="empty">Nothing logged in the WMS yet.</div> : <ul className="wt-list">{d.recent.map((l) => <li key={l.id}><div><b>{DID[l.action] || l.action}{l.qty ? ` ${num(l.qty)}` : ''}</b><small>{[l.sku || l.ref, l.location, l.client].filter(Boolean).join(' · ')}</small></div><span>{clock(l.at)}<small>{l.user_name}</small></span></li>)}</ul>}
            </div>
          </div>
        </div>
      </>}
    </section>
  );
}
