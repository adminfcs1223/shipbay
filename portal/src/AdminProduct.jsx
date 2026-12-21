// The parts of a product only ShipBay changes: SKU and name (pushed to ShipHero), the count on hand, units per case, product or packaging, what it ships in,
// whether it is on the client's list at all, and adding a new one. Shown on a client's Products page when an admin has the
// client open. The client corrects its own product details (name, item number, barcode, weight, size, value) on Settings.
import { useState } from 'react';
import { supabase } from './lib';
import { num, Modal } from './clientKit';

const SHIPS_IN = [['', 'Not set'], ['mailer', 'Mailer'], ['box_single', 'Box (single)'], ['box_double', 'Box (double)'], ['client_supplied', 'Client-supplied']];
const whole = (v) => (String(v).trim() === '' ? null : Math.round(Number(v)));

// s: the product row from joinStock (sku_id, on_hand, units_per_case, kind, packaging…). onSaved(patch) updates the page.
export function AdminProductPanel({ me, s, onSaved, onRemoved }) {
  const org = me.org_id;
  const [count, setCount] = useState(''); const [note, setNote] = useState('');
  const [f, setF] = useState({ units_per_case: s.units_per_case ?? '', kind: s.kind || 'product', packaging: s.packaging || '' });
  const [busy, setBusy] = useState(null); const [msg, setMsg] = useState(null); const [asking, setAsking] = useState(false);
  const [names, setNames] = useState({ sku: s.sku || '', name: s.name || '' });
  const say = (kind, text) => setMsg({ kind, text });

  // SKU code and product name; ShipHero gets the change on the next sync (every 5 minutes).
  const saveNames = async (e) => {
    e.preventDefault(); if (busy) return;
    const patch = { sku: names.sku.trim(), name: names.name.trim() };
    if (!patch.sku || !patch.name) return say('err', 'SKU and product name are both required.');
    if (patch.sku === s.sku && patch.name === s.name) return say('ok', 'Nothing changed.');
    setBusy('names');
    const { data, error } = await supabase.from('skus').update(patch).eq('id', s.sku_id).eq('org_id', org).select('id');
    setBusy(null);
    if (error || !data?.length) return say('err', error?.message?.includes('skus_org_id_sku_key') ? `SKU ${patch.sku} is already used on this account.` : (error?.message || 'That product could not be updated.'));
    say('ok', patch.sku !== s.sku
      ? `Saved. ShipHero gets the new SKU within 5 minutes. ShipHero can't rename a SKU, so ${patch.sku} becomes its own product there; stock still on ${s.sku} has to be moved to it in ShipHero.`
      : 'Saved. ShipHero gets the new name within 5 minutes.');
    onSaved(patch);
  };

  const saveCount = async (e) => {
    e.preventDefault(); if (busy) return;
    const to = whole(count);
    if (to == null || !Number.isFinite(to) || to < 0) return say('err', 'Enter the count on hand as a whole number, 0 or more.');
    const delta = to - Number(s.on_hand || 0);
    if (delta === 0) return say('ok', 'That is already the count on hand.');
    setBusy('count');
    const { error } = await supabase.from('inventory_moves').insert({ org_id: org, sku_id: s.sku_id, qty: delta, reason: 'adjust', note: note.trim() || `Count set to ${to} by ${me.full_name || me.email}`, created_by: me.id });
    setBusy(null);
    if (error) return say('err', error.message);
    setCount(''); setNote(''); say('ok', `Count set to ${num(to)} (${delta > 0 ? '+' : ''}${num(delta)}).`); onSaved({ on_hand: to });
  };
  const saveSetup = async (e) => {
    e.preventDefault(); if (busy) return;
    const per = whole(f.units_per_case);
    if (per != null && (!Number.isFinite(per) || per < 1 || per > 100000)) return say('err', 'Units per case is a whole number from 1 to 100,000, or blank.');
    const patch = { units_per_case: per, kind: f.kind, packaging: f.packaging || null };
    setBusy('setup');
    const { data, error } = await supabase.from('skus').update(patch).eq('id', s.sku_id).eq('org_id', org).select('id');
    setBusy(null);
    if (error || !data?.length) return say('err', error?.message || 'That product could not be updated.');
    say('ok', 'Saved.'); onSaved(patch);
  };
  const remove = async () => {
    setBusy('remove');
    const { data, error } = await supabase.from('skus').update({ active: false }).eq('id', s.sku_id).eq('org_id', org).select('id');
    setBusy(null); setAsking(false);
    if (error || !data?.length) return say('err', error?.message || 'That product could not be removed.');
    onRemoved();
  };

  return (
    <div className="ad-panel">
      <div className="ad-panelhead"><b>ShipBay only</b><small>The client sees these but cannot change them</small></div>
      {msg && <div className={`msg ${msg.kind}`} style={{ margin: 0 }}>{msg.text}</div>}
      <form className="ad-prow" onSubmit={saveNames}>
        <div className="field"><label>SKU</label><input value={names.sku} onChange={(e) => setNames({ ...names, sku: e.target.value })} maxLength={100} /></div>
        <div className="field grow"><label>Product name</label><input value={names.name} onChange={(e) => setNames({ ...names, name: e.target.value })} maxLength={200} /></div>
        <button className="btn-sm" disabled={busy === 'names'}>{busy === 'names' ? 'Saving…' : 'Save name'}</button>
      </form>
      <form className="ad-prow" onSubmit={saveCount}>
        <div className="field"><label>Set count on hand</label><input type="number" min="0" inputMode="numeric" placeholder={num(s.on_hand)} value={count} onChange={(e) => setCount(e.target.value)} /></div>
        <div className="field grow"><label>Reason (kept in stock activity)</label><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></div>
        <button className="btn-sm" disabled={busy === 'count' || count === ''}>{busy === 'count' ? 'Saving…' : 'Save count'}</button>
      </form>
      <form className="ad-prow" onSubmit={saveSetup}>
        <div className="field"><label>Units per case</label><input type="number" min="1" inputMode="numeric" value={f.units_per_case} onChange={(e) => setF({ ...f, units_per_case: e.target.value })} /></div>
        <div className="field"><label>Type</label><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="product">Product</option><option value="packaging">Packaging</option></select></div>
        <div className="field"><label>Ships in</label><select value={f.packaging} onChange={(e) => setF({ ...f, packaging: e.target.value })}>{SHIPS_IN.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <button className="btn-sm" disabled={busy === 'setup'}>{busy === 'setup' ? 'Saving…' : 'Save'}</button>
      </form>
      <div className="ad-prow end">
        {asking
          ? <><span>Take {s.name} off this client’s list? Its history stays, and it can be put back.</span><button className="btn-sm reject" disabled={busy === 'remove'} onClick={remove}>{busy === 'remove' ? 'Removing…' : 'Yes, remove'}</button><button className="btn-sm" onClick={() => setAsking(false)}>Keep</button></>
          : <button className="cv-link" onClick={() => setAsking(true)}>Remove this product</button>}
      </div>
    </div>
  );
}

// A new product on a client's list, with a starting count if the stock is already here.
export function AddProduct({ me, onClose, onDone }) {
  const [f, setF] = useState({ name: '', sku: '', variant: '', barcode: '', kind: 'product', packaging: '', units_per_case: '', on_hand: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async (e) => {
    e.preventDefault(); if (busy) return;
    const name = f.name.trim(); const sku = f.sku.trim(); const per = whole(f.units_per_case); const start = whole(f.on_hand);
    if (!name || !sku) return setErr('Enter the product name and its item number.');
    if (per != null && (!Number.isFinite(per) || per < 1 || per > 100000)) return setErr('Units per case is a whole number from 1 to 100,000, or blank.');
    if (start != null && (!Number.isFinite(start) || start < 0)) return setErr('The starting count is a whole number, 0 or more, or blank.');
    setBusy(true); setErr(null);
    const { data, error } = await supabase.from('skus').insert({ org_id: me.org_id, sku, name, variant: f.variant.trim() || null, barcode: f.barcode.trim() || null, kind: f.kind, packaging: f.packaging || null, units_per_case: per, active: true }).select('id').single();
    if (error) { setBusy(false); return setErr(/duplicate|unique/i.test(error.message) ? `This client already has a product with item number ${sku}.` : error.message); }
    if (start) {
      const res = await supabase.from('inventory_moves').insert({ org_id: me.org_id, sku_id: data.id, qty: start, reason: 'adjust', note: `Starting count set by ${me.full_name || me.email}`, created_by: me.id });
      if (res.error) { setBusy(false); return setErr(`The product was added, but its count was not saved: ${res.error.message}`); }
    }
    setBusy(false); onDone(`${name} added${start ? ` with ${num(start)} on hand` : ''}.`);
  };
  return (
    <Modal onClose={onClose} wide>
      <h3>Add a product<span className="dot">.</span></h3>
      <form onSubmit={save} className="cv-form">
        <div className="cv-fgrid">
          <div className="field"><label>Product name</label><input value={f.name} onChange={set('name')} maxLength={200} required autoFocus /></div>
          <div className="field"><label>Item number (SKU)</label><input value={f.sku} onChange={set('sku')} maxLength={100} required /></div>
          <div className="field"><label>Variant</label><input value={f.variant} onChange={set('variant')} maxLength={100} /></div>
          <div className="field"><label>Barcode / UPC</label><input value={f.barcode} onChange={set('barcode')} maxLength={100} /></div>
          <div className="field"><label>Type</label><select value={f.kind} onChange={set('kind')}><option value="product">Product</option><option value="packaging">Packaging</option></select></div>
          <div className="field"><label>Ships in</label><select value={f.packaging} onChange={set('packaging')}>{SHIPS_IN.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <div className="field"><label>Units per case</label><input type="number" min="1" inputMode="numeric" value={f.units_per_case} onChange={set('units_per_case')} /></div>
          <div className="field"><label>Count on hand now</label><input type="number" min="0" inputMode="numeric" value={f.on_hand} onChange={set('on_hand')} /></div>
        </div>
        {err && <div className="msg err">{err}</div>}
        <div className="row"><button type="button" className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy}>{busy ? 'Adding…' : 'Add product'}</button></div>
      </form>
    </Modal>
  );
}

// Products taken off a client's list, with the way back.
export function RemovedProducts({ rows, onRestore, busy }) {
  if (!rows.length) return null;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="cardhead"><h3>Removed products</h3></div>
      <div className="tablewrap"><table className="ordertable cv-table">
        <thead><tr><th>Product</th><th>Item #</th><th /></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td><b>{r.name}</b></td><td className="sm">{r.sku}</td><td className="n"><button className="btn-xs" disabled={busy === r.id} onClick={() => onRestore(r)}>{busy === r.id ? 'Restoring…' : 'Put back'}</button></td></tr>)}</tbody>
      </table></div>
    </div>
  );
}
