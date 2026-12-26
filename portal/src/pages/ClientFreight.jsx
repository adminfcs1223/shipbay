// Client Freight & Transfers: the brand's stock sent on to another warehouse by freight (each one a transfer, with its
// carrier, tracking and delivery), and the brand's freight quote requests (FreightRequests).
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { Glyph, num, dayLong, orderUnits, transferPill, useDeliveries } from '../clientKit';
import FreightRequests from './FreightRequests';

export default function ClientFreight({ me }) {
  const org = me?.org_id;
  const [rows, setRows] = useState(null); const [lines, setLines] = useState({}); const [err, setErr] = useState(null);
  useEffect(() => {
    if (!org) return;
    supabase.from('v_orders_queue').select('id, order_number, status, source, notes, placed_at, shipped_at, ship_by, line_count, units, units_verified, tracking, carrier').eq('org_id', org).eq('source', 'transfer').order('placed_at', { ascending: false }).limit(200)
      .then(({ data, error }) => { setErr(error ? error.message : null); setRows(data || []); });
  }, [org]);
  const ship = useDeliveries(org, rows);
  // What went on each transfer, for the newest few.
  useEffect(() => {
    (rows || []).slice(0, 10).forEach((o) => {
      supabase.from('order_lines').select('id, sku, name, qty').eq('order_id', o.id).order('qty', { ascending: false }).then(({ data }) => setLines((all) => ({ ...all, [o.id]: data || [] })));
    });
  }, [rows]);

  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  const transfers = rows || [];
  return (
    <>
      <div className="cv-head">
        <div><h1>Freight &amp; Transfers<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(transfers.length)}</b><small>Transfers</small></div>
          <div><b>{num(transfers.reduce((s, o) => s + orderUnits(o), 0))}</b><small>Units transferred</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      <FreightRequests me={me} />

      {rows === null ? <div className="card"><div className="empty">Loading…</div></div> : transfers.length === 0 ? (
        <div className="card"><div className="cardhead"><h3>Transfers</h3></div><div className="empty">No transfers yet.</div></div>
      ) : transfers.map((o) => { const s = ship[o.id]; const p = transferPill(o, s); const delivered = !!s?.delivered_at; return (
        <div className="card cv-freight" key={o.id} style={{ marginBottom: 16 }}>
          <div className="top">
            <div className={`cv-badge${delivered ? '' : ' quiet'}`}>{delivered ? Glyph.check : Glyph.truck}</div>
            <div><div className={`cv-kicker${delivered ? '' : ' quiet'}`}>{p[0]}{delivered ? ` ${dayLong(s.delivered_at)}` : ''}</div><h2>{o.order_number}</h2></div>
          </div>
          <div className="cv-facts">
            <div><b>{num(orderUnits(o))}</b><small>Units</small></div>
            <div><b>{s?.carrier || o.carrier || '—'}</b><small>Carrier</small></div>
            <div><b>{s?.tracking || o.tracking || '—'}</b><small>Tracking</small></div>
            <div><b>{dayLong(s?.shipped_at || o.shipped_at) || '—'}</b><small>Left ShipBay</small></div>
            <div><b>{dayLong(s?.delivered_at) || '—'}</b><small>Delivered</small></div>
          </div>
          {(lines[o.id] || []).length > 0 && (
            <div className="tablewrap" style={{ marginTop: 14 }}><table className="ordertable cv-table">
              <thead><tr><th>Product</th><th>Item #</th><th className="n">Units</th></tr></thead>
              <tbody>{lines[o.id].map((l) => <tr key={l.id}><td><b>{l.name}</b></td><td className="sm">{l.sku}</td><td className="n"><b>{num(l.qty)}</b></td></tr>)}</tbody>
            </table></div>)}
          {o.notes && <p className="cv-note">{o.notes}</p>}
        </div>); })}

    </>
  );
}
