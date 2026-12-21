// Drops (Derek, 2026-12-21, Vinyl Moon only for now: orgs.drops_enabled). The brand builds a drop: which products go
// together in each order, and how many orders. ShipBay sees it on the brand's Orders page and schedules it.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { num, dayLong, Modal } from '../clientKit';

const STATUS = { draft: ['Draft', 'muted'], submitted: ['Sent to ShipBay', 'navy'], scheduled: ['Scheduled', 'ok'], shipped: ['Shipped', 'ok'], cancelled: ['Cancelled', 'muted'] };

export function useDropsEnabled(org) {
  const [on, setOn] = useState(false);
  useEffect(() => { if (org) supabase.from('orgs').select('drops_enabled').eq('id', org).maybeSingle().then(({ data }) => setOn(!!data?.drops_enabled)); }, [org]);
  return on;
}

export default function Drops({ me, building, setBuilding }) {
  const org = me.org_id; const staff = !!(me.isStaff || me.admin);
  const [rows, setRows] = useState(null); const [msg, setMsg] = useState(null); const [view, setView] = useState(null);
  const load = () => supabase.from('order_drops').select('*').eq('org_id', org).order('created_at', { ascending: false })
    .then(({ data, error }) => { if (error) setMsg({ kind: 'err', text: error.message }); setRows(data || []); });
  useEffect(() => { load(); }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const setStatus = async (r, status) => { const { error } = await supabase.from('order_drops').update({ status, updated_at: new Date().toISOString() }).eq('id', r.id); if (error) setMsg({ kind: 'err', text: error.message }); load(); };
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="cardhead"><h3>Drops</h3>{!me.viewOnly && <button className="btn-sm primary" onClick={() => setBuilding(true)}>New drop</button>}</div>
      {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
      {rows === null ? <div className="empty">Loading…</div> : rows.length === 0 ? <div className="empty">No drops yet. Press New drop to put together what goes in each order and how many orders to ship.</div> : (
        <div className="tablewrap"><table className="ordertable cv-table">
          <thead><tr><th>Drop</th><th>Ships</th><th>In each order</th><th className="n">Orders</th><th className="n">Units</th><th>Status</th><th /></tr></thead>
          <tbody>{rows.map((r) => { const per = (r.items || []).reduce((t, i) => t + (Number(i.qty) || 0), 0); const st = STATUS[r.status] || [r.status, 'muted']; return (
            <tr key={r.id} className="clickrow" onClick={() => setView(r)}>
              <td><b>{r.name}</b></td><td>{r.ship_date ? dayLong(r.ship_date) : '—'}</td>
              <td>{(r.items || []).map((i) => `${i.qty > 1 ? `${i.qty} × ` : ''}${i.name || i.sku}`).join(' + ') || '—'}</td>
              <td className="n">{num(r.order_qty)}</td><td className="n">{num(per * r.order_qty)}</td>
              <td><span className={`statuspill ${st[1]}`}>{st[0]}</span></td>
              <td onClick={(e) => e.stopPropagation()} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                {staff && r.status === 'submitted' && <button className="btn-xs" onClick={() => setStatus(r, 'scheduled')}>Mark scheduled</button>}
                {staff && r.status === 'scheduled' && <button className="btn-xs" onClick={() => setStatus(r, 'shipped')}>Mark shipped</button>}
                {['draft', 'submitted'].includes(r.status) && !me.viewOnly && <button className="btn-xs" onClick={() => confirm(`Cancel the drop ${r.name}?`) && setStatus(r, 'cancelled')}>Cancel</button>}
              </td>
            </tr>); })}</tbody>
        </table></div>)}
      {building && <DropBuilder org={org} onClose={() => setBuilding(false)} onSaved={(t) => { setBuilding(false); setMsg({ kind: 'ok', text: t }); load(); }} />}
      {view && <DropView r={view} onClose={() => setView(null)} />}
    </div>
  );
}

function DropBuilder({ org, onClose, onSaved }) {
  const [skus, setSkus] = useState(null); const [f, setF] = useState({ name: '', ship_date: '', order_qty: '', notes: '' });
  const [items, setItems] = useState([]); const [q, setQ] = useState(''); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  useEffect(() => { supabase.from('skus').select('id, sku, name, variant, image_url, kind').eq('org_id', org).neq('active', false).order('name').then(({ data }) => setSkus((data || []).filter((s) => s.kind !== 'packaging'))); }, [org]);
  const add = (s) => setItems((x) => (x.some((i) => i.sku_id === s.id) ? x : [...x, { sku_id: s.id, sku: s.sku, name: [s.name, s.variant].filter(Boolean).join(' · '), qty: 1 }]));
  const list = (skus || []).filter((s) => !items.some((i) => i.sku_id === s.id) && (!q.trim() || `${s.name} ${s.sku} ${s.variant || ''}`.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 40);
  const per = items.reduce((t, i) => t + (Number(i.qty) || 0), 0); const n = Number(f.order_qty) || 0;
  const save = async () => {
    const miss = [];
    if (!f.name.trim()) miss.push('a name for the drop');
    if (!items.length) miss.push('at least one product');
    if (!(n > 0)) miss.push('how many orders');
    if (miss.length) return setErr(`Add ${miss.join(', ')}.`);
    setBusy(true);
    const { error } = await supabase.from('order_drops').insert({ org_id: org, name: f.name.trim(), ship_date: f.ship_date || null, order_qty: Math.round(n), notes: f.notes.trim() || null, items: items.map((i) => ({ ...i, qty: Math.max(1, Math.round(Number(i.qty) || 1)) })), status: 'submitted' });
    setBusy(false);
    if (error) setErr(error.message); else onSaved(`${f.name.trim()} sent to ShipBay: ${num(n)} orders, ${num(per * n)} units.`);
  };
  return (
    <div className="overlay">
      <div className="modal xwide">
        <h3>New drop<span className="dot">.</span></h3>
        <div className="invitegrid">
          <div className="field wide"><label>Drop name</label><input value={f.name} placeholder="e.g. VM137 January" onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label>Ship date · optional</label><input type="date" value={f.ship_date} onChange={(e) => setF({ ...f, ship_date: e.target.value })} /></div>
          <div className="field"><label>Number of orders</label><input type="number" min="1" value={f.order_qty} onChange={(e) => setF({ ...f, order_qty: e.target.value })} /></div>
        </div>
        <div className="fr-parties">
          <div>
            <div className="lbl">In each order</div>
            {items.length === 0 ? <div className="empty">Pick the products that go together in one order.</div> : (
              <div className="tablewrap"><table className="ordertable cv-table">
                <thead><tr><th>Product</th><th className="n">Qty per order</th><th /></tr></thead>
                <tbody>{items.map((i, k) => (
                  <tr key={i.sku_id}><td><b>{i.name}</b><div className="sm">{i.sku}</div></td>
                    <td className="n"><input type="number" min="1" style={{ width: 70 }} value={i.qty} onChange={(e) => setItems((x) => x.map((y, j) => (j === k ? { ...y, qty: e.target.value } : y)))} /></td>
                    <td style={{ textAlign: 'right' }}><button className="btn-xs" onClick={() => setItems((x) => x.filter((_, j) => j !== k))}>Remove</button></td></tr>))}</tbody>
              </table></div>)}
            {items.length > 0 && <div className="sm" style={{ marginTop: 8 }}>{num(per)} unit{per === 1 ? '' : 's'} per order{n > 0 ? ` · ${num(per * n)} units across ${num(n)} orders` : ''}</div>}
          </div>
          <div>
            <div className="lbl">Your products</div>
            <input placeholder="Search by name or SKU" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
            {skus === null ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">No products match.</div> : (
              <ul className="drop-picks">{list.map((s) => <li key={s.id}><button type="button" onClick={() => add(s)}><b>{[s.name, s.variant].filter(Boolean).join(' · ')}</b><span>{s.sku}</span><i>+ Add</i></button></li>)}</ul>)}
          </div>
        </div>
        <div className="field"><label>Notes for ShipBay · optional</label><textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. insert goes on top, VIP orders get the slipmat" /></div>
        {err && <div className="msg err">{err}</div>}
        <div className="row"><button className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy} onClick={save}>{busy ? 'Sending…' : 'Send drop to ShipBay'}</button></div>
      </div>
    </div>
  );
}

function DropView({ r, onClose }) {
  const per = (r.items || []).reduce((t, i) => t + (Number(i.qty) || 0), 0);
  return (
    <Modal onClose={onClose} wide>
      <h3>{r.name}<span className="dot">.</span></h3>
      <div className="sm">{num(r.order_qty)} orders · {num(per)} units each · {num(per * r.order_qty)} units total{r.ship_date ? ` · ships ${dayLong(r.ship_date)}` : ''}</div>
      <div className="tablewrap" style={{ marginTop: 12 }}><table className="ordertable cv-table">
        <thead><tr><th>Product</th><th>SKU</th><th className="n">Per order</th><th className="n">Total</th></tr></thead>
        <tbody>{(r.items || []).map((i) => <tr key={i.sku_id}><td>{i.name}</td><td>{i.sku}</td><td className="n">{num(i.qty)}</td><td className="n">{num(i.qty * r.order_qty)}</td></tr>)}</tbody>
      </table></div>
      {r.notes && <><div className="lbl" style={{ marginTop: 14 }}>Notes</div><div className="mv-notes">{r.notes}</div></>}
      <div className="row"><button className="btn-sm" onClick={onClose}>Close</button></div>
    </Modal>);
}
