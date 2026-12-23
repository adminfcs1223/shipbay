// ShipBay admin Home: what clients have sent in and what is waiting on ShipBay, across every client. It opens on the
// deliveries to confirm, because nothing a client sends reaches the warehouse schedule until ShipBay confirms it.
import { useState } from 'react';
import { num, dayLong } from '../clientKit';
import { useAdminBoard, ToConfirm, isWaiting, many, partlyIn, awaiting, AWAITING } from '../adminKit';
import { ListReviewModal } from '../InventoryList';
import WarehouseToday from '../WarehouseToday';

const INBOUND = { expected: ['Confirmed', 'ok'], in_transit: ['On its way', 'ok'], received: ['Delivered', 'ok'], discrepancy: ['Delivered with a difference', 'bad'], cancelled: ['Declined or cancelled', 'muted'] };
const DOC = { pending: ['To review', 'warn'], approved: ['Approved', 'ok'], rejected: ['Sent back', 'muted'] };
const LIST = { pending: ['To review', 'warn'], approved: ['Approved', 'ok'], rejected: ['Sent back', 'muted'] };

export default function AdminHome({ me, openClient }) {
  const [b, reload, err] = useAdminBoard(me.isSalesOnly ? me : null);
  const [msg, setMsg] = useState(null); const [reviewing, setReviewing] = useState(null);
  if (!b) return <div className="card"><div className="empty">Loading…</div></div>;
  const first = (me.full_name || '').trim().split(/\s+/)[0];
  const open = (orgId, page) => { const o = b.orgs.find((x) => x.id === orgId); if (o) openClient(o, page); };
  const n = b.total.confirm;

  // What clients sent in themselves, newest first: deliveries and purchase orders, documents, inventory lists.
  const sent = [
    ...b.recentInbound.filter((r) => b.clientIds.has(r.created_by)).map((r) => ({ key: `i${r.id}`, at: r.created_at, org: r.org_id, by: r.created_by, kind: /^PO /.test(r.reference || '') ? 'Purchase order' : 'Shipment',
      what: [r.reference, r.expected_at && `arrives ${dayLong(r.expected_at)}`, r.pallets && many(r.pallets, 'pallet'), r.cartons && many(r.cartons, 'carton')].filter(Boolean).join(' · '), pill: isWaiting(r) ? ['To confirm', 'warn'] : partlyIn(r) ? ['Partially delivered', 'warn'] : awaiting(r) ? AWAITING : INBOUND[r.status] || [r.status, 'muted'], page: 'home' })),
    ...b.docs.filter((d) => b.clientIds.has(d.uploaded_by) && d.kind !== 'sku_catalog').map((d) => ({ key: `d${d.id}`, at: d.created_at, org: d.org_id, by: d.uploaded_by, kind: 'Document', what: String(d.title || '').replace(/ — .*$/, ''), pill: DOC[d.status] || ['On file', 'ok'], page: 'documents' })),
    ...b.lists.map((l) => ({ key: `l${l.id}`, at: l.submitted_at, org: l.org_id, byName: l.submitted_by_name, kind: 'Inventory list', what: `${many(l.products, 'product')} · ${many(l.units, 'unit')}`, pill: LIST[l.status] || [l.status, 'muted'], page: 'products', list: l.status === 'pending' ? l : null })),
  ].sort((x, y) => (new Date(y.at).getTime() || 0) - (new Date(x.at).getTime() || 0)).slice(0, 20);

  const attn = [[b.total.confirm, 'Shipments to confirm'], [b.total.docs, 'Documents to review'], [b.total.lists, 'Inventory lists to review'], [b.total.hold, 'Orders on hold'], [b.total.low, 'Products low on stock'], [b.total.problems, 'Problems found while picking']];
  const line = (p) => [p.confirm && `${num(p.confirm)} to confirm`, (p.docs + p.lists) && `${num(p.docs + p.lists)} to review`, `${many(p.open, 'open order')}`].filter(Boolean).join(' · ');

  return (
    <>
      <div className="cv-head">
        <div><div className="cv-eyebrow">{first ? `Welcome, ${first}` : 'ShipBay admin'}</div><h1>{n ? `You have ${many(n, 'shipment')} to confirm` : 'Nothing to confirm'}<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(b.total.confirm)}</b><small>To confirm</small></div>
          <div><b>{num(b.total.docs + b.total.lists)}</b><small>To review</small></div>
          <div><b>{num(b.total.open)}</b><small>Open orders</small></div>
          <div><b>{num(b.orgs.length)}</b><small>Clients</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}

      {!me.isSalesOnly && <WarehouseToday />}

      <div className="cv-two">
        <div className="cv-stack">
          <div className="card">
            <div className="cardhead"><h3>Shipments to confirm</h3></div>
            <ToConfirm me={me} rows={b.waiting} names={b.names} who={b.who} onOpen={(id) => open(id, 'home')} onChange={(text, ok) => { if (ok) setMsg({ kind: 'ok', text }); reload(); }} />
          </div>

          <div className="card">
            <div className="cardhead"><h3>Sent in by clients</h3></div>
            {sent.length === 0 ? <div className="empty">Nothing sent in yet.</div> : (
              <div className="tablewrap"><table className="ordertable cv-table">
                <thead><tr><th>When</th><th>Client</th><th>What</th><th>Details</th><th>Status</th><th /></tr></thead>
                <tbody>{sent.map((s) => (
                  <tr key={s.key}>
                    <td><b>{dayLong(s.at) || '—'}</b></td>
                    <td><button className="cv-link" onClick={() => open(s.org, s.page)}>{b.names[s.org] || 'Client'}</button><div className="ad-by">{s.byName || b.who[s.by] || ''}</div></td>
                    <td>{s.kind}</td><td>{s.what || '—'}</td>
                    <td><span className={`statuspill ${s.pill[1]}`}>{s.pill[0]}</span></td>
                    <td className="n">{s.list ? <button className="btn-xs" onClick={() => setReviewing(s.list)}>Review</button> : <button className="btn-xs" onClick={() => open(s.org, s.page)}>Open</button>}</td>
                  </tr>))}</tbody>
              </table></div>)}
          </div>
        </div>

        <aside className="cv-stack">
          <div className="card">
            <div className="cardhead"><h3>Needs you</h3></div>
            <ul className="cv-attn">{attn.map(([k, label]) => <li key={label} className={k ? '' : 'zero'}><b>{num(k)}</b><span>{label}</span></li>)}</ul>
          </div>
          <div className="card">
            <div className="cardhead"><h3>Clients</h3></div>
            <div className="ad-list">{b.orgs.map((o) => <button key={o.id} onClick={() => openClient(o, 'home')}><b>{o.name}</b><small>{line(b.per[o.id])}</small></button>)}</div>
          </div>
        </aside>
      </div>

      {reviewing && <ListReviewModal list={reviewing} org={b.orgs.find((o) => o.id === reviewing.org_id) || { id: reviewing.org_id, name: b.names[reviewing.org_id] || 'Client' }} onClose={() => setReviewing(null)} onDone={(m) => { setReviewing(null); setMsg(m); reload(); }} />}
    </>
  );
}
