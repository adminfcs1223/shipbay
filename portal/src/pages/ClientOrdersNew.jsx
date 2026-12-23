// Client Orders: the newest shipped order leads the page with its total, the four steps filled in and the split by
// product; every order below shows how far along it is. Same rows as the warehouse's queue (v_orders_queue).
// A transfer to another warehouse is listed here too, marked as a transfer and kept out of the shipped totals.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import Drops, { useDropsEnabled } from './Drops';
import { num, day, dayLong, Glyph, Steps, orderDone, orderPill, orderUnits, isOpen, Modal, CountUp, isTransfer, transferPill, useDeliveries } from '../clientKit';

const TABS = [['all', 'All'], ['open', 'In progress'], ['shipped', 'Shipped'], ['hold', 'On hold']];
const BURST = Array.from({ length: 18 }, (_, i) => { const a = (i / 18) * Math.PI * 2; const r = 90 + (i % 3) * 34; return { x: Math.round(Math.cos(a) * r), y: Math.round(Math.sin(a) * r), r: (i * 47) % 360, c: i % 4 }; });
const kindOf = (o) => (isTransfer(o) ? 'Transfer' : o.source === 'bulk' ? 'Bulk order' : o.marketplace || (o.channel === 'veeqo' ? 'Veeqo' : o.channel === 'manual' ? 'Manual order' : 'Online order'));

export default function ClientOrdersNew({ me }) {
  const org = me?.org_id;
  const [rows, setRows] = useState(null); const [err, setErr] = useState(null); const [tab, setTab] = useState('all');
  const [sel, setSel] = useState(null); const [lines, setLines] = useState({});   // order id -> its lines
  const drops = useDropsEnabled(org); const [building, setBuilding] = useState(false);
  useEffect(() => {
    if (!org) return;
    supabase.from('v_orders_queue').select('id, order_number, status, source, marketplace, channel, notes, placed_at, shipped_at, ship_by, line_count, units, units_verified, tracking, carrier, tracking_url').eq('org_id', org).order('placed_at', { ascending: false }).limit(1000)
      .then(({ data, error }) => { setErr(error ? error.message : null); setRows(data || []); });
  }, [org]);
  const needLines = async (id) => {
    if (!id || lines[id]) return;
    const { data } = await supabase.from('order_lines').select('id, sku, name, qty').eq('order_id', id).order('qty', { ascending: false });
    setLines((all) => ({ ...all, [id]: data || [] }));
  };
  const ship = useDeliveries(org, rows);
  const shipped = useMemo(() => (rows || []).filter((o) => o.status === 'shipped' && !isTransfer(o)).sort((a, b) => new Date(b.shipped_at || b.placed_at) - new Date(a.shipped_at || a.placed_at)), [rows]);
  const hero = shipped[0];
  useEffect(() => { needLines(hero?.id); }, [hero?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { needLines(sel); }, [sel]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  const all = rows || []; const transfers = all.filter(isTransfer); const open = all.filter((o) => isOpen(o) && !isTransfer(o)); const hold = all.filter((o) => ['on_hold', 'backordered'].includes(o.status));
  const count = { all: all.length, open: open.length, shipped: shipped.length, hold: hold.length, transfers: transfers.length };
  const tabs = transfers.length ? [...TABS, ['transfers', 'Transfers']] : TABS;
  const list = tab === 'open' ? open : tab === 'shipped' ? shipped : tab === 'hold' ? hold : tab === 'transfers' ? transfers : all;
  const pillOf = (o) => (isTransfer(o) ? transferPill(o, ship[o.id]) : orderPill(o));
  const doneAt = (o) => (isTransfer(o) && ship[o.id]?.delivered_at) || o.shipped_at;
  const heroLines = (hero && lines[hero.id]) || []; const heroUnits = hero ? orderUnits(hero) : 0;
  const picked = all.find((o) => o.id === sel);

  return (
    <>
      <div className="cv-head">
        <div><h1>Orders<span className="dot">.</span></h1></div>
        {drops && !me.viewOnly && <button className="btn-sm primary" onClick={() => setBuilding(true)}>New drop</button>}
        <div className="cv-ticker">
          <div><b>{num(shipped.reduce((s, o) => s + orderUnits(o), 0))}</b><small>Units shipped</small></div>
          <div><b>{num(shipped.length)}</b><small>Orders shipped</small></div>
          {transfers.length > 0 && <div><b>{num(transfers.reduce((s, o) => s + orderUnits(o), 0))}</b><small>Units transferred</small></div>}
          <div><b>{num(open.length)}</b><small>In progress</small></div>
          <div><b>{num(hold.length)}</b><small>On hold</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {drops && <Drops me={me} building={building} setBuilding={setBuilding} />}

      {hero && (
        <div className="card cv-hero">
          <div className="cv-confetti" aria-hidden="true">{BURST.map((b, i) => <span key={i} className={`c${b.c}`} style={{ '--x': `${b.x}px`, '--y': `${b.y}px`, '--r': `${b.r}deg` }} />)}</div>
          <div>
            <div className="top">
              <div className="cv-badge">{Glyph.check}</div>
              <div><div className="cv-kicker">Shipped{hero.shipped_at ? ` ${dayLong(hero.shipped_at)}` : ''}</div><h2>{hero.order_number}</h2></div>
            </div>
            <b className="cv-count"><CountUp to={heroUnits} /></b>
            <div className="cv-unit">units shipped</div>
          </div>
          <div>
            <Steps done={4} />
            {heroLines.length > 0 && (
              <>
                {/* one line has nothing to split, so the bar only shows when there are two or more */}
                {heroLines.length > 1 && <div className="cv-split">{heroLines.map((l, i) => <span key={l.id} className={`s${Math.min(i, 2)}`} style={{ flexGrow: Math.max(1, l.qty) }} />)}</div>}
                <div className="cv-legend">{heroLines.map((l, i) => <span key={l.id}><i className={`s${Math.min(i, 2)}`} />{l.name}<b>{num(l.qty)}</b></span>)}</div>
              </>)}
            {hero.tracking && <div className="cv-track">{Glyph.truck}<span>{hero.carrier ? `${hero.carrier} · ` : ''}{hero.tracking_url ? <a href={hero.tracking_url} target="_blank" rel="noreferrer">{hero.tracking}</a> : hero.tracking}</span></div>}
          </div>
        </div>)}

      <div className="card" style={{ marginTop: 16 }}>
        <div className="cardhead">
          <div className="cv-seg" role="group" aria-label="Which orders">{tabs.map(([k, l]) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}<i>{num(count[k])}</i></button>)}</div>
        </div>
        {rows === null ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">{tab === 'all' ? 'No orders yet.' : 'Nothing here right now.'}</div> : (
          <div className="cv-olist">{list.map((o) => { const p = pillOf(o); return (
            <button key={o.id} className={`cv-orow${o.status === 'shipped' ? ' shipped' : ''}`} onClick={() => setSel(o.id)}>
              <span className="who"><b>{o.order_number}</b><small>{kindOf(o)} · {day(doneAt(o) || o.placed_at)}</small></span>
              <span className="what">{num(o.line_count)} {Number(o.line_count) === 1 ? 'product' : 'products'}</span>
              <Steps done={orderDone(o)} mini />
              <span className="u"><b>{num(orderUnits(o))}</b><small>units</small></span>
              <span className="st"><span className={`statuspill ${p[1]}`}>{p[0]}</span></span>
            </button>); })}
          </div>)}
      </div>

      {picked && (
        <Modal onClose={() => setSel(null)} wide>
          <div className="cv-kicker" style={{ color: picked.status === 'shipped' ? undefined : 'var(--muted)' }}>{pillOf(picked)[0]}{doneAt(picked) ? ` ${dayLong(doneAt(picked))}` : ''}</div>
          <h3>{picked.order_number}</h3>
          <div style={{ margin: '18px 0 6px' }}><Steps done={orderDone(picked)} /></div>
          <div className="cv-facts">
            <div><b>{num(orderUnits(picked))}</b><small>Units</small></div>
            <div><b>{num(picked.line_count)}</b><small>Products</small></div>
            {isTransfer(picked)
              ? <><div><b>{day(picked.shipped_at) || '—'}</b><small>Left ShipBay</small></div><div><b>{day(ship[picked.id]?.delivered_at) || '—'}</b><small>Delivered</small></div><div><b>{picked.carrier || '—'}</b><small>Carrier</small></div></>
              : <div><b>{day(picked.placed_at) || '—'}</b><small>Came in</small></div>}
            <div><b>{picked.tracking ? (picked.tracking_url ? <a href={picked.tracking_url} target="_blank" rel="noreferrer">{picked.tracking}</a> : picked.tracking) : '—'}</b><small>Tracking</small></div>
          </div>
          {!lines[picked.id] ? <div className="empty">Loading…</div> : (
            <div className="tablewrap" style={{ marginTop: 14 }}><table className="ordertable cv-table">
              <thead><tr><th>Product</th><th>Item #</th><th className="n">Units</th></tr></thead>
              <tbody>{lines[picked.id].map((l) => <tr key={l.id}><td><b>{l.name}</b></td><td className="sm">{l.sku}</td><td className="n"><b>{num(l.qty)}</b></td></tr>)}</tbody>
            </table></div>)}
          {isTransfer(picked) && picked.notes && <p className="cv-note">{picked.notes}</p>}
          <div className="row"><button className="btn-sm primary" onClick={() => setSel(null)}>Done</button></div>
        </Modal>)}
    </>
  );
}
