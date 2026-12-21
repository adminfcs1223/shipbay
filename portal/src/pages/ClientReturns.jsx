// Returns (Derek, 2026-12-21): every return ShipBay receives for a brand. ShipBay logs it here (order, customer, what came
// back and in what condition); the brand decides what happens to it (restock, dispose, hold, send back to them). A received
// return with no decision is on the brand's Needs attention until they choose. Same page in the client's portal and in
// ShipBay's view of the client; only ShipBay can log a return or mark it done.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, dayLong, Modal } from '../clientKit';

export const CHOICES = [['restock', 'Restock it'], ['dispose', 'Dispose of it'], ['hold', 'Hold it'], ['send_back', 'Send it back to us']];
// Postage due (Derek, 2026-12-21): a parcel that came back for unpaid postage can be re-sent to the customer with the postage
// due paid; that choice shows only on postage-due returns.
const POSTAGE_DUE = 'Postage due';
const RESEND = ['resend', 'Resend it with the postage due'];
const CHOICE = Object.fromEntries([...CHOICES, RESEND]);
const choicesFor = (r) => (r.reason === POSTAGE_DUE ? [RESEND, ...CHOICES] : CHOICES);
const CONDITION = [['like_new', 'Like new'], ['opened', 'Opened'], ['damaged', 'Damaged']];
const COND = Object.fromEntries(CONDITION);
const REASONS = [POSTAGE_DUE, 'Customer changed their mind', 'Wrong size or item', 'Damaged in transit', 'Defective', 'Undeliverable / returned to sender', 'Other'];
const DONE = { restock: 'restocked', dispose: 'disposed', hold: 'closed', send_back: 'closed', resend: 'closed' };
export const needsDecision = (r) => ['received', 'inspected'].includes(r.status) && !r.disposition;
const units = (r) => (r.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0);
const pill = (r, admin) => (needsDecision(r) ? [admin ? 'Waiting on the client' : 'Needs your decision', 'warn']
  : ['restocked', 'disposed', 'closed'].includes(r.status) ? [r.status === 'restocked' ? 'Restocked' : r.status === 'disposed' ? 'Disposed' : r.disposition === 'send_back' ? 'Sent back' : r.disposition === 'resend' ? 'Re-sent' : 'Closed', 'ok']
  : r.disposition ? [`${CHOICE[r.disposition]} · ShipBay to do`, 'navy'] : [r.status, 'muted']);

export default function ClientReturns({ me }) {
  const org = me?.org_id; const admin = !!me?.admin;
  const [rows, setRows] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState(null);
  const [adding, setAdding] = useState(false); const [deciding, setDeciding] = useState(null);
  const load = () => supabase.from('returns').select('*').eq('org_id', org).order('received_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(300)
    .then(({ data, error }) => { setErr(error ? error.message : null); setRows(data || []); });
  useEffect(() => { if (org) load(); }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const list = [...(rows || [])].sort((a, b) => needsDecision(b) - needsDecision(a));   // the ones waiting on a decision first
  const waiting = list.filter(needsDecision);
  const thisMonth = useMemo(() => { const m = new Date().toISOString().slice(0, 7); return list.filter((r) => (r.received_at || r.created_at || '').slice(0, 7) === m); }, [rows]);   // eslint-disable-line react-hooks/exhaustive-deps

  const finish = async (r) => {
    const { error } = await supabase.from('returns').update({ status: DONE[r.disposition] || 'closed' }).eq('id', r.id);
    if (error) return setMsg({ kind: 'err', text: error.message });
    setMsg({ kind: 'ok', text: `Return ${r.order_number || r.rma || ''} marked done.` }); load();
  };
  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  return (
    <>
      <div className="cv-head">
        <div><h1>Returns<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(waiting.length)}</b><small>{admin ? 'Waiting on client' : 'Need your decision'}</small></div>
          <div><b>{num(thisMonth.length)}</b><small>This month</small></div>
          <div><b>{num(thisMonth.reduce((s, r) => s + units(r), 0))}</b><small>Units this month</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
      {admin && <div style={{ marginBottom: 16 }}><button className="btn-sm primary" onClick={() => setAdding(true)}>+ Log a return</button></div>}
      {!admin && waiting.length > 0 && <div className="msg warn"><b>{waiting.length} return{waiting.length === 1 ? '' : 's'} need{waiting.length === 1 ? 's' : ''} your decision.</b> Go through each one below and choose what we do with it. We hold it until you decide.</div>}

      <div className="card">
        {rows === null ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">No returns yet.</div> : (
          <div className="tablewrap"><table className="ordertable cv-table">
            <thead><tr><th>Received</th><th>Order</th><th>Customer</th><th>What came back</th><th>Reason</th><th>Status</th>{admin && <th className="n">Fee</th>}<th /></tr></thead>
            <tbody>{list.map((r) => { const [label, tone] = pill(r, admin); return (
              <tr key={r.id}>
                <td>{dayLong(r.received_at || r.created_at)}</td>
                <td><b>{r.order_number || r.rma || '—'}</b></td>
                <td>{r.customer_name || '—'}</td>
                <td>{(r.items || []).map((i, k) => <div key={k}><b>{num(i.qty)}</b> × {i.name || i.sku}{i.condition ? <span className="sm" style={{ color: 'var(--muted)' }}> · {COND[i.condition] || i.condition}</span> : null}{i.kit_parts?.length ? <div className="sm" style={{ color: 'var(--muted)' }}>includes {i.kit_parts.map((c) => `${num(c.qty)} × ${c.name || c.sku}`).join(', ')}</div> : null}</div>)}
                  {r.notes && <div className="sm" style={{ color: 'var(--muted)' }}>{r.notes}</div>}
                  {r.decision_note && <div className="sm">Your note: {r.decision_note}</div>}</td>
                <td>{r.reason || '—'}{r.reason === POSTAGE_DUE && r.postage_due != null ? <div className="sm" style={{ color: 'var(--muted)' }}>${Number(r.postage_due).toFixed(2)} due</div> : null}</td>
                <td><span className={`statuspill ${tone}`}>{label}</span></td>
                {admin && <td className="n">{r.fee != null ? `$${Number(r.fee).toFixed(2)}` : '—'}</td>}
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {needsDecision(r) && <button className={`btn-xs${admin ? '' : ' primary'}`} onClick={() => setDeciding(r)}>{admin ? 'Decide for them' : 'Decide'}</button>}
                  {admin && r.disposition && !['restocked', 'disposed', 'closed'].includes(r.status) && <button className="btn-xs" onClick={() => finish(r)}>Mark done</button>}
                </td>
              </tr>); })}</tbody>
          </table></div>)}
      </div>

      {adding && <LogReturn org={org} me={me} onClose={() => setAdding(false)} onDone={() => { setAdding(false); setMsg({ kind: 'ok', text: 'Return logged. It’s on the client’s Needs attention until they decide.' }); load(); }} />}
      {deciding && <Decide r={deciding} onClose={() => setDeciding(null)} onDone={(c) => { setDeciding(null); setMsg({ kind: 'ok', text: `Saved: ${CHOICE[c].toLowerCase()}.` }); load(); }} />}
    </>
  );
}

function Decide({ r, onClose, onDone }) {
  const [c, setC] = useState(''); const [note, setNote] = useState(''); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!c) return setErr('Pick what we should do with it.');
    setBusy(true); const { error } = await supabase.rpc('client_return_decision', { p_id: r.id, p_disposition: c, p_note: note }); setBusy(false);
    if (error) return setErr(error.message); onDone(c);
  };
  return (
    <Modal onClose={onClose}>
      <h3>What should we do with this return?</h3>
      <p className="sm" style={{ color: 'var(--muted)' }}>{r.order_number ? `Order ${r.order_number}` : 'Return'}{r.customer_name ? ` · ${r.customer_name}` : ''} · {(r.items || []).map((i) => `${i.qty} × ${i.name || i.sku}${i.condition ? ` (${COND[i.condition] || i.condition})` : ''}`).join(', ')}</p>
      <div className="modelrow" style={{ flexWrap: 'wrap', margin: '12px 0' }}>{choicesFor(r).map(([k, l]) => <button type="button" key={k} className={c === k ? 'on' : ''} onClick={() => setC(k)}>{l}</button>)}</div>
      {c === 'resend' && <p className="sm" style={{ margin: '0 0 10px' }}>We pay the postage due{r.postage_due != null ? ` ($${Number(r.postage_due).toFixed(2)})` : ''}, re-send the parcel to your customer and add the postage to your next invoice.</p>}
      <div className="field"><label>Note for ShipBay <span className="sm" style={{ color: 'var(--muted)' }}>· optional</span></label><textarea rows={2} style={{ width: '100%' }} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      {err && <div className="msg err">{err}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
    </Modal>);
}

// ShipBay logs a return it received. The fee prefills from the client's current rate card (first unit + each additional).
function LogReturn({ org, me, onClose, onDone }) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const [f, setF] = useState({ received_at: today, order_number: '', customer_name: '', reason: REASONS[1], notes: '', fee: '', postage_due: '' });
  const [items, setItems] = useState([{ sku_id: '', qty: 1, condition: 'like_new' }]);
  const [skus, setSkus] = useState([]); const [card, setCard] = useState(null); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false); const [feeTouched, setFeeTouched] = useState(false);
  useEffect(() => {
    // products and kit parts are read separately, so a hiccup reading kits never empties the product list
    Promise.all([
      supabase.from('skus').select('id, sku, name, is_kit, active').eq('org_id', org).order('name'),
      supabase.from('sku_components').select('kit_sku_id, component_sku_id, qty').eq('org_id', org),
    ]).then(([{ data: list }, { data: comps }]) => {
      const by = new Map((list || []).map((x) => [x.id, x]));
      setSkus((list || []).filter((x) => x.active !== false).map((x) => ({ ...x, parts: (comps || []).filter((c) => c.kit_sku_id === x.id).map((c) => ({ sku: by.get(c.component_sku_id)?.sku, name: by.get(c.component_sku_id)?.name, qty: c.qty })) })));
    });
    supabase.from('rate_cards').select('returns_fee, extras').eq('org_id', org).eq('scope', 'org').eq('status', 'current').order('effective_from', { ascending: false }).limit(1).then(({ data }) => setCard(data?.[0] || null));
  }, [org]);
  const totalUnits = items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
  const autoFee = card ? (Number(card.returns_fee) || 0) + Math.max(0, totalUnits - 1) * (Number(card.extras?.returns_addl) || 0) : null;
  useEffect(() => { if (!feeTouched && autoFee != null) setF((x) => ({ ...x, fee: autoFee.toFixed(2) })); }, [autoFee, feeTouched]);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setItem = (i, k, v) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    const good = items.filter((i) => i.sku_id && Number(i.qty) > 0);
    if (!good.length) return setErr('Add at least one product and quantity.');
    setBusy(true); setErr(null);
    let order_id = null;
    if (f.order_number.trim()) {
      const { data } = await supabase.from('orders').select('id').eq('org_id', org).eq('order_number', f.order_number.trim()).limit(1);
      order_id = data?.[0]?.id || null;
    }
    // a kit (e.g. Vol 135 complete) records its parts too, so restocking puts back each part (Derek, 2026-12-21)
    const lines = good.map((i) => { const s = skus.find((x) => x.id === i.sku_id) || {}; return { sku_id: i.sku_id, sku: s.sku, name: s.name, qty: Number(i.qty), condition: i.condition, ...(s.parts?.length ? { kit_parts: s.parts.map((c) => ({ sku: c.sku, name: c.name, qty: c.qty * Number(i.qty) })) } : {}) }; });
    const { error } = await supabase.from('returns').insert({ org_id: org, order_id, order_number: f.order_number.trim() || null, customer_name: f.customer_name.trim() || null, reason: f.reason, notes: f.notes.trim() || null,
      items: lines, status: 'received', received_at: new Date(`${f.received_at}T12:00:00`).toISOString(), fee: f.fee === '' ? null : Number(f.fee), postage_due: f.reason === POSTAGE_DUE && f.postage_due !== '' ? Number(f.postage_due) : null, created_by: me.id });
    setBusy(false); if (error) return setErr(error.message); onDone();
  };
  return (
    <Modal wide onClose={onClose}>
      <h3>Log a return</h3>
      <div className="grid2">
        <div className="field"><label>Received</label><input type="date" value={f.received_at} onChange={(e) => set('received_at', e.target.value)} /></div>
        <div className="field"><label>Order number</label><input value={f.order_number} onChange={(e) => set('order_number', e.target.value)} placeholder="e.g. #1042" /></div>
        <div className="field"><label>Customer</label><input value={f.customer_name} onChange={(e) => set('customer_name', e.target.value)} /></div>
        <div className="field"><label>Reason</label><select value={f.reason} onChange={(e) => set('reason', e.target.value)}>{REASONS.map((x) => <option key={x}>{x}</option>)}</select></div>
        {f.reason === POSTAGE_DUE && <div className="field"><label>Postage due ($)</label><input type="number" step="0.01" value={f.postage_due} onChange={(e) => set('postage_due', e.target.value)} placeholder="amount on the carrier notice" /></div>}
      </div>
      <div className="grouplabel" style={{ marginTop: 8 }}>What came back</div>
      {items.map((it, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,3fr) 90px minmax(0,1.3fr) 32px', gap: 8, marginBottom: 6 }}>
          <ProductSearch skus={skus} value={it.sku_id} onPick={(id) => setItem(i, 'sku_id', id)} />
          <input type="number" min="1" value={it.qty} onChange={(e) => setItem(i, 'qty', e.target.value)} />
          <select value={it.condition} onChange={(e) => setItem(i, 'condition', e.target.value)}>{CONDITION.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <button className="btn-xs" type="button" disabled={items.length === 1} onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}>×</button>
        </div>))}
      <button className="btn-xs" type="button" onClick={() => setItems((xs) => [...xs, { sku_id: '', qty: 1, condition: 'like_new' }])}>+ Another product</button>
      <div className="grid2" style={{ marginTop: 10 }}>
        <div className="field"><label>Notes the client sees</label><textarea rows={2} style={{ width: '100%' }} value={f.notes} onChange={(e) => set('notes', e.target.value)} placeholder="e.g. Box crushed, product intact" /></div>
        <div className="field"><label>Return fee ($){card ? '' : <span className="sm" style={{ color: 'var(--muted)' }}> · no rate card</span>}</label><input type="number" step="0.01" value={f.fee} onChange={(e) => { setFeeTouched(true); set('fee', e.target.value); }} /></div>
      </div>
      {err && <div className="msg err">{err}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Log return'}</button></div>
    </Modal>);
}

// Search for a product by name or item number; matches show as you type (Derek, 2026-12-21: not a dropdown).
function ProductSearch({ skus, value, onPick }) {
  const picked = skus.find((x) => x.id === value);
  const [q, setQ] = useState(''); const [open, setOpen] = useState(false);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? skus.filter((x) => { const t = `${x.name || ''} ${x.sku || ''}`.toLowerCase(); return words.every((w) => t.includes(w)); }).slice(0, 8) : skus.slice(0, 8);
  if (picked && !open) return (
    <button type="button" className="btn-sm" style={{ textAlign: 'left', justifyContent: 'flex-start', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={() => { setQ(''); setOpen(true); }} title="Change product">
      <b>{picked.name}</b>{picked.sku ? <span className="sm" style={{ color: 'var(--muted)' }}> · {picked.sku}</span> : null}{picked.is_kit ? <span className="sm" style={{ color: 'var(--muted)' }}> · kit</span> : null}
    </button>);
  return (
    <div style={{ position: 'relative' }}>
      <input autoFocus={open} value={q} placeholder="Search product name or item #" onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} style={{ width: '100%' }} autoComplete="off" />
      {open && (
        <div style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: '100%', marginTop: 2, background: '#fff', border: '1px solid #E6E3DC', borderRadius: 8, boxShadow: '0 8px 24px rgba(15,27,42,.12)', maxHeight: 280, overflowY: 'auto' }}>
          {hits.length === 0 ? <div className="sm" style={{ padding: '10px 12px', color: 'var(--muted)' }}>No product matches “{q}”.</div>
            : hits.map((x) => (
              <button type="button" key={x.id} onMouseDown={(e) => { e.preventDefault(); onPick(x.id); setOpen(false); setQ(''); }}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', border: 0, borderBottom: '1px solid #F1EFEA', background: x.id === value ? '#FFF5EE' : '#fff', cursor: 'pointer' }}>
                <b>{x.name}</b>{x.is_kit ? <span className="sm" style={{ color: '#D14E00' }}> · kit</span> : null}
                <div className="sm" style={{ color: 'var(--muted)' }}>{x.sku}{x.parts?.length ? ` · includes ${x.parts.map((c) => c.name || c.sku).join(', ')}` : ''}</div>
              </button>))}
        </div>)}
    </div>);
}
