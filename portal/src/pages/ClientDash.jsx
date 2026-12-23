// Client Overview once a brand is past onboarding: what shipped, what is on hand, deliveries in and transfers out, and the two
// things a client adds here (a shipment on its way to us, or a purchase order). Read from the same rows the floor works on.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, day, dayLong, Pic, usePics, joinStock, splitStock, stockTotals, unitWord, orderPill, orderUnits, isOpen, Steps, orderDone, Modal, isTransfer, transferPill, useDeliveries, teamRows, useAccuracy } from '../clientKit';
import { pct, ACCURACY_AUDIT } from '../accuracy';
import { ToConfirm, isWaiting, awaiting, AWAITING } from '../adminKit';

const INBOUND = { expected: ['Confirmed', 'muted'], in_transit: ['On its way', 'warn'], received: ['Delivered', 'ok'], discrepancy: ['Delivered with a difference', 'bad'], cancelled: ['Cancelled', 'muted'] };
const inboundPill = (r) => (!r.approved_at && ['expected', 'in_transit'].includes(r.status) ? ['Waiting for ShipBay to confirm', 'warn'] : ['expected', 'in_transit'].includes(r.status) && (r.inbound_lines || []).some((l) => Number(l.qty_received) > 0) ? ['Partially delivered', 'warn'] : awaiting(r) ? AWAITING : INBOUND[r.status] || [r.status, 'muted']);
const MOVE = { adjust: 'Count updated', receive: 'Received', pick: 'Picked for an order', transfer: 'Moved in the warehouse' };

export default function ClientDash({ me, go }) {
  const org = me?.org_id;
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [adding, setAdding] = useState(null); const [msg, setMsg] = useState(null); const [moveOpen, setMoveOpen] = useState(null);
  const load = async () => {
    if (!org) return;
    const [o, q, lv, sk, inb, mv, pr, rt] = await Promise.all([
      supabase.from('orgs').select('id, name, status, contact_name, sales_rep, sales_rep_email, ops_manager, warehouse_manager').eq('id', org).maybeSingle(),
      supabase.from('v_orders_queue').select('id, order_number, status, source, channel, placed_at, shipped_at, line_count, units, units_verified, tracking, carrier, tracking_url').eq('org_id', org).order('placed_at', { ascending: false }).limit(1000),
      supabase.from('inventory_levels').select('sku_id, sku, name, on_hand, reserved, active, assembled, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind, is_kit').eq('org_id', org),
      supabase.from('inbound_shipments').select(`id, reference, status, carrier, tracking, expected_at, received_at, pallets, cartons, approved_at, delivered_at, created_at, inbound_lines(qty_expected, qty_received${me.admin ? ', skus(sku, name)' : ''})${me.admin ? ', org_id, notes, created_by' : ''}`).eq('org_id', org).order('expected_at', { ascending: false }).limit(100),
      supabase.from('inventory_moves').select('id, sku_id, qty, reason, created_at').eq('org_id', org).order('created_at', { ascending: false }).limit(8),
      supabase.from('wms_pick_problems').select('id').eq('org_id', org).is('resolved_at', null).limit(100),
      supabase.from('returns').select('id').eq('org_id', org).in('status', ['received', 'inspected']).is('disposition', null).limit(500),
    ]);
    const e = o.error || q.error || lv.error || sk.error || inb.error || mv.error;
    setErr(e ? e.message : null);
    setD({ org: o.data || {}, orders: q.data || [], stock: joinStock(lv.data, sk.data), inbound: inb.data || [], moves: mv.data || [], problems: (pr.data || []).length, returns: (rt.data || []).length });
  };
  useEffect(() => { load(); }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps

  const pics = usePics(d?.stock);
  const ship = useDeliveries(org, d?.orders);
  const { a: acc } = useAccuracy(ACCURACY_AUDIT ? null : org);
  // Packaging is held for the brand but is not sold, so the unit totals leave it out and it gets its own figure.
  const { products, packaging } = useMemo(() => splitStock(d?.stock), [d]);
  const t = useMemo(() => stockTotals(products), [products]);
  const packUnits = packaging.reduce((n, s) => n + Math.max(0, s.on_hand), 0);
  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  if (!d) return <div className="card"><div className="empty">Loading…</div></div>;

  // The brand's own contact is greeted by name; while ShipBay looks at the page as the client it shows that contact, not the admin.
  const first = ((me.viewOnly ? d.org.contact_name : me.full_name) || d.org.contact_name || '').trim().split(/\s+/)[0] || 'there';
  // Transfers to another warehouse are kept with the orders but are not customer shipments, so they have their own list.
  const transfers = d.orders.filter(isTransfer); const orders = d.orders.filter((o) => !isTransfer(o));
  const shipped = orders.filter((o) => o.status === 'shipped'); const open = orders.filter(isOpen); const hold = orders.filter((o) => o.status === 'on_hold');
  const many = (n, word) => `${num(n)} ${word}${Number(n) === 1 ? '' : 's'}`;
  const moves = [
    ...transfers.map((o) => { const s = ship[o.id]; return { id: o.id, at: s?.delivered_at || o.shipped_at || o.placed_at, kind: 'Transfer out', ref: o.order_number, via: [s?.carrier || o.carrier, s?.tracking || o.tracking].filter(Boolean).join(' · '), size: many(orderUnits(o), 'unit'), pill: transferPill(o, s) }; }),
    ...d.inbound.map((r) => ({ id: r.id, at: r.received_at || r.expected_at || r.created_at, kind: 'Delivery in', ref: r.reference, via: [r.carrier, r.tracking].filter(Boolean).join(' · '), size: [r.pallets && many(r.pallets, 'pallet'), r.cartons && many(r.cartons, 'carton')].filter(Boolean).join(' · '), pill: inboundPill(r) })),
  ].sort((a, b) => (new Date(b.at).getTime() || 0) - (new Date(a.at).getTime() || 0));
  const team = teamRows(d.org);
  const coming = d.inbound.filter((r) => !['received', 'discrepancy', 'cancelled'].includes(r.status));
  const waiting = coming.filter((r) => !r.approved_at);
  const inStock = products.filter((s) => s.on_hand > 0);
  const nameOf = (id) => d.stock.find((s) => s.sku_id === id)?.name || 'A product';
  const attn = [[hold.length, 'Orders on hold'], [t.low, 'Products low on stock'], [waiting.length, me.admin ? 'Deliveries to confirm' : 'Deliveries waiting for ShipBay to confirm'], [d.problems, 'Problems found while picking'], [d.returns, me.admin ? 'Returns waiting on the client' : 'Returns waiting on your decision', 'returns']];

  return (
    <>
      <div className="cv-head">
        {me.admin
          ? <div><div className="cv-eyebrow">Client{d.org.sales_rep ? <> · Sales rep <b>{d.org.sales_rep}</b></> : null}</div><h1>{d.org.name || me.orgName}<span className="dot">.</span></h1></div>
          : <div><div className="cv-eyebrow">{d.org.name || me.orgName}</div><h1>Welcome, {first}<span className="dot">.</span></h1></div>}
        <div className="cv-ticker">
          <button onClick={() => go('accuracy')}><b>{ACCURACY_AUDIT ? '---' : acc ? pct(acc.accuracy) : '—'}</b><small>Accuracy</small></button>
          <div><b>{num(open.length)}</b><small>Open orders</small></div>
          <div><b>{num(shipped.reduce((s, o) => s + orderUnits(o), 0))}</b><small>Units shipped</small></div>
          <div><b>{num(t.units)}</b><small>Units on hand</small></div>
          <div><b>{num(coming.length)}</b><small>Pending deliveries</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}
      <div className="cv-actions">
        <button className="btn-sm primary" onClick={() => setAdding('shipment')}>+ Add shipment</button>
        <button className="btn-sm" onClick={() => setAdding('po')}>+ Add PO</button>
      </div>

      <div className="cv-two">
        <div className="cv-stack">
          {me.admin && waiting.length > 0 && (
            <div className="card">
              <div className="cardhead"><h3>{waiting.length === 1 ? '1 shipment to confirm' : `${num(waiting.length)} shipments to confirm`}</h3></div>
              <ToConfirm me={me} rows={waiting.filter(isWaiting)} onChange={(text, ok) => { if (ok) setMsg({ kind: 'ok', text }); load(); }} />
            </div>)}
          <div className="card">
            <div className="cardhead"><h3>Inventory</h3><button className="cv-link" onClick={() => go('products')}>See all products</button></div>
            <div className="cv-strip">
              <div><b>{num(t.units)}</b><small>Units on hand</small></div>
              <div><b>{num(t.inStock)}</b><small>Products in stock</small></div>
              <div className={t.low ? 'hot' : ''}><b>{num(t.low)}</b><small>Low stock</small></div>
              <div><b>{num(t.out)}</b><small>Out of stock</small></div>
              <div><b>{num(t.reserved)}</b><small>On open orders</small></div>
              <div><b>{num(t.units - t.reserved)}</b><small>Available</small></div>
              {packaging.length > 0 && <div><b>{num(packUnits)}</b><small>Packaging on hand</small></div>}
            </div>
            {inStock.length > 0 && (
              <div className="cv-chiprow">
                {inStock.slice(0, 12).map((s) => (
                  <button key={s.sku_id} className="cv-chip" onClick={() => go('products')}>
                    <Pic src={pics[s.sku_id]} small /><span>{s.name}</span><b>{num(s.on_hand)}{unitWord(s) === 'cartons' && <small>cartons</small>}</b>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="cardhead"><h3>Recent orders</h3><button className="cv-link" onClick={() => go('corders')}>All orders</button></div>
            {orders.length === 0 ? <div className="empty">No orders yet.</div> : (
              <div className="cv-olist">{orders.slice(0, 5).map((o) => { const p = orderPill(o); return (
                <button key={o.id} className={`cv-orow${o.status === 'shipped' ? ' shipped' : ''}`} onClick={() => go('corders')}>
                  <span className="who"><b>{o.order_number}</b><small>{day(o.shipped_at || o.placed_at)}</small></span>
                  <span className="what">{num(o.line_count)} {Number(o.line_count) === 1 ? 'product' : 'products'}</span>
                  <Steps done={orderDone(o)} mini />
                  <span className="u"><b>{num(orderUnits(o))}</b><small>units</small></span>
                  <span className="st"><span className={`statuspill ${p[1]}`}>{p[0]}</span></span>
                </button>); })}
              </div>)}
          </div>

          <div className="card">
            <div className="cardhead"><h3>Recent deliveries/transfers</h3><button className="cv-link" onClick={() => setAdding('shipment')}>Add a delivery</button></div>
            {moves.length === 0 ? <div className="empty">No deliveries or transfers yet.</div> : (
              <div className="tablewrap"><table className="ordertable cv-table">
                <thead><tr><th>When</th><th>Type</th><th>Reference</th><th>Carrier</th><th>Size</th><th>Status</th></tr></thead>
                <tbody>{moves.slice(0, 8).map((m) => (
                  <tr key={m.id} className="clickrow" onClick={() => setMoveOpen(m)} title="See the full details">
                    <td><b>{dayLong(m.at) || '—'}</b></td><td>{m.kind}</td><td>{m.ref || '—'}</td><td>{m.via || '—'}</td><td>{m.size || '—'}</td>
                    <td><span className={`statuspill ${m.pill[1]}`}>{m.pill[0]}</span></td>
                  </tr>))}</tbody>
              </table></div>)}
          </div>

          {moveOpen && <MoveDetail m={moveOpen} onClose={() => setMoveOpen(null)} />}
          <div className="card">
            <div className="cardhead"><h3>Stock activity</h3></div>
            {d.moves.length === 0 ? <div className="empty">No stock changes yet.</div> : (
              <div className="tablewrap"><table className="ordertable cv-table">
                <thead><tr><th>When</th><th>Product</th><th>What happened</th><th className="n">Change</th></tr></thead>
                <tbody>{d.moves.map((m) => (
                  <tr key={m.id}><td>{day(m.created_at)}</td><td><b>{nameOf(m.sku_id)}</b></td><td>{MOVE[m.reason] || 'Stock change'}</td><td className={`n ${m.qty < 0 ? 'cv-down' : 'cv-up'}`}>{m.qty > 0 ? '+' : ''}{num(m.qty)}</td></tr>))}</tbody>
              </table></div>)}
          </div>
        </div>

        <aside className="cv-stack">
          <div className="card">
            <div className="cardhead"><h3>Needs attention</h3></div>
            <ul className="cv-attn">{attn.map(([n, label, to]) => <li key={label} className={n ? '' : 'zero'} style={to && go ? { cursor: 'pointer' } : null} onClick={to && go ? () => go(to) : undefined}><b>{num(n)}</b><span>{label}</span></li>)}</ul>
          </div>
          {team.length > 0 && (
            <div className="card">
              <div className="cardhead"><h3>{me.admin ? 'ShipBay team' : 'Your ShipBay team'}</h3></div>
              <div className="cv-people">{team.map((p) => <div key={p.name}><b>{p.name}</b><small>{p.roles.join(' · ')}</small></div>)}</div>
            </div>)}
          <div className="card">
            <div className="cardhead"><h3>Send inventory to</h3></div>
            <div className="cv-people"><div><b>ShipBay, {d.org.name}</b><small>115 Stryker Ln, Building 4, Hillsborough Township, NJ 08844</small></div></div>
          </div>
        </aside>
      </div>

      {adding && <AddInbound me={me} kind={adding} stock={d.stock} onClose={() => setAdding(null)} onDone={() => { setAdding(null); setMsg({ kind: 'ok', text: me.admin ? 'Added and confirmed. It is on the warehouse schedule.' : 'Sent. ShipBay confirms it, then it goes on the warehouse schedule.' }); load(); }} />}
    </>
  );
}

// A shipment already on its way, or a purchase order placed with a supplier. Both land as a delivery for ShipBay to confirm.
function AddInbound({ me, kind: startKind, stock, onClose, onDone }) {
  const [kind, setKind] = useState(startKind);
  const [f, setF] = useState({ expected_at: '', reference: '', carrier: '', tracking: '', pallets: '', cartons: '', notes: '' });
  const [lines, setLines] = useState([{ sku_id: '', qty: '' }]); const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const setLine = (i, k, v) => setLines((all) => all.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const po = kind === 'po';
  const save = async (e) => {
    e.preventDefault(); if (busy || me.viewOnly) return;
    const good = lines.filter((l) => l.sku_id && Number(l.qty) > 0);
    if (!f.expected_at) return setErr('Pick the day it arrives.');
    if (!Number(f.pallets) && !Number(f.cartons) && good.length === 0) return setErr('Enter how many pallets or cartons are coming, or add a product and quantity.');
    setBusy(true); setErr(null);
    const ref = f.reference.trim();
    const { data, error } = await supabase.from('inbound_shipments').insert({ org_id: me.org_id, status: 'expected', expected_at: f.expected_at, pallets: Math.round(Number(f.pallets)) || 0, cartons: Math.round(Number(f.cartons)) || 0,
      carrier: f.carrier.trim() || null, tracking: f.tracking.trim() || null, reference: po ? `PO ${ref || f.expected_at}` : ref || `Delivery ${f.expected_at}`, notes: f.notes.trim() || null, created_by: me.id }).select('id').single();
    if (error) { setBusy(false); return setErr(error.message); }
    if (good.length) {
      const res = await supabase.from('inbound_lines').insert(good.map((l) => ({ inbound_id: data.id, sku_id: l.sku_id, qty_expected: Math.round(Number(l.qty)) })));
      if (res.error) { setBusy(false); return setErr(`The delivery was saved, but its products were not: ${res.error.message}`); }
    }
    setBusy(false); onDone();
  };
  return (
    <Modal onClose={onClose} wide>
      <h3>{po ? 'Add a purchase order' : 'Add a shipment'}<span className="dot">.</span></h3>
      <form onSubmit={save} className="cv-form">
        <div className="cv-seg" role="group" aria-label="What are you adding">
          <button type="button" aria-pressed={!po} onClick={() => setKind('shipment')}>Shipment on its way</button>
          <button type="button" aria-pressed={po} onClick={() => setKind('po')}>Purchase order</button>
        </div>
        <div className="cv-fgrid">
          <div className="field"><label>Arrives</label><input type="date" value={f.expected_at} onChange={set('expected_at')} required /></div>
          <div className="field"><label>{po ? 'PO number' : 'Your reference'}</label><input value={f.reference} onChange={set('reference')} maxLength={100} /></div>
          <div className="field"><label>Carrier</label><input value={f.carrier} onChange={set('carrier')} maxLength={80} /></div>
          <div className="field"><label>Tracking or PRO #</label><input value={f.tracking} onChange={set('tracking')} maxLength={120} /></div>
          <div className="field"><label>Pallets</label><input type="number" min="0" inputMode="numeric" value={f.pallets} onChange={set('pallets')} /></div>
          <div className="field"><label>Cartons</label><input type="number" min="0" inputMode="numeric" value={f.cartons} onChange={set('cartons')} /></div>
        </div>
        <div>
          <div className="cv-lbl">What’s coming</div>
          <div className="cv-lines">
            {lines.map((l, i) => (
              <div className="cv-line" key={i}>
                <select value={l.sku_id} onChange={(e) => setLine(i, 'sku_id', e.target.value)} aria-label="Product"><option value="">Choose a product</option>{stock.map((s) => <option key={s.sku_id} value={s.sku_id}>{s.name}</option>)}</select>
                <input type="number" min="0" inputMode="numeric" placeholder="Qty" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} aria-label="Quantity" />
                {lines.length > 1 ? <button type="button" className="btn-xs" onClick={() => setLines((all) => all.filter((_, j) => j !== i))}>Remove</button> : <span />}
              </div>))}
          </div>
          <button type="button" className="cv-link" onClick={() => setLines((all) => [...all, { sku_id: '', qty: '' }])}>+ Another product</button>
        </div>
        <div className="field"><label>Notes for the warehouse</label><input value={f.notes} onChange={set('notes')} maxLength={500} /></div>
        {err && <div className="msg err">{err}</div>}
        {me.viewOnly && <div className="msg ok">You are viewing this as the client, so nothing saves from here.</div>}
        <div className="row"><button type="button" className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy || me.viewOnly}>{busy ? 'Sending…' : me.admin ? 'Add to the schedule' : po ? 'Send PO to ShipBay' : 'Send to ShipBay'}</button></div>
      </form>
    </Modal>
  );
}

// A recent delivery or transfer, in full (Derek, 2026-12-21): every field the client or ShipBay entered, notes included.
function MoveDetail({ m, onClose }) {
  const [r, setR] = useState(null); const inbound = m.kind === 'Delivery in';
  useEffect(() => {
    const q = inbound ? supabase.from('inbound_shipments').select('*, inbound_lines(qty_expected, qty_received, skus(sku, name))').eq('id', m.id).maybeSingle()
      : supabase.from('orders').select('id, order_number, status, ship_to, shipping_method, notes, placed_at, shipped_at, total_units').eq('id', m.id).maybeSingle();
    q.then(({ data }) => setR(data || {}));
  }, [m.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const row = (l, v) => (v || v === 0 ? <div className="mv-row" key={l}><span>{l}</span><b>{v}</b></div> : null);
  return (
    <Modal onClose={onClose} wide>
      <h3>{m.kind}{m.ref ? `: ${m.ref}` : ''}<span className="dot">.</span></h3>
      {r === null ? <div className="empty">Loading…</div> : <>
        <div className="mv-grid">
          {row('Status', m.pill?.[0])}{row('When', dayLong(m.at))}{row('Carrier / tracking', m.via)}{row('Size', m.size)}
          {inbound && row('Expected', r.expected_at && dayLong(r.expected_at))}{inbound && row('Received', r.received_at && dayLong(r.received_at))}
          {inbound && row('Pallets', r.pallets)}{inbound && row('Cartons', r.cartons)}
          {!inbound && row('Ship to', [r.ship_to?.name || r.ship_to?.company, r.ship_to?.city, r.ship_to?.province_code || r.ship_to?.state].filter(Boolean).join(', '))}{!inbound && row('Units', r.total_units)}
        </div>
        {inbound && (r.inbound_lines || []).length > 0 && (
          <div className="tablewrap" style={{ marginTop: 14 }}><table className="ordertable cv-table">
            <thead><tr><th>Product</th><th>SKU</th><th className="n">Expected</th><th className="n">Received</th></tr></thead>
            <tbody>{r.inbound_lines.map((l, i) => <tr key={i}><td>{l.skus?.name || '—'}</td><td>{l.skus?.sku || '—'}</td><td className="n">{num(l.qty_expected)}</td><td className="n">{l.qty_received == null ? '—' : num(l.qty_received)}</td></tr>)}</tbody>
          </table></div>)}
        <div className="lbl" style={{ marginTop: 16 }}>Notes</div>
        <div className="mv-notes">{r.notes || 'No notes.'}</div>
      </>}
      <div className="row"><button className="btn-sm" onClick={onClose}>Close</button></div>
    </Modal>);
}
