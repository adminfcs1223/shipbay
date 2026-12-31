// Client Settings: Product details, and the ShipStation connection for a brand whose orders come from there. The brand corrects a product's name, item number, variant, barcode, weight,
// size and declared value, and sets its low stock number: the product shows as Low stock once its count is at or under that
// number, and 0 turns the alert off. Counts, units per case, the assembled mark and pictures are ShipBay's and cannot be
// changed here.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import ShipStationCard from '../ShipStationCard';
import { num, Pic, usePics, joinStock, isPackaging, lowAt, stockState, unitWord, Modal } from '../clientKit';

// What the brand may change on a product: [column, label, kind, longest text or largest number, hint]. A 'whole' number is required.
export const DETAIL_FIELDS = [
  ['name', 'Product name', 'text', 200],
  ['sku', 'Item #', 'text', 80, 'Use the same code your store sends on orders.'],
  ['variant', 'Variant', 'text', 120],
  ['barcode', 'Barcode / UPC', 'text', 64],
  ['weight_oz', 'Weight (oz)', 'number', 100000],
  ['dims_in', 'Size, L × W × H (in)', 'text', 40],
  ['declared_value', 'Declared value ($)', 'number', 1000000],
  ['low_stock_threshold', 'Low stock alert at', 'whole', 1000000, 'Shows as Low stock at or under this count. 0 turns the alert off.'],
];
// Typed values -> what is saved. Returns { row } or { error }. Empty optional fields save as blank (null).
export const cleanDetails = (draft) => {
  const row = {};
  for (const [k, label, kind, max] of DETAIL_FIELDS) {
    const t = String(draft[k] ?? '').trim();
    if (kind === 'whole') {
      if (!/^\d+$/.test(t) || Number(t) > max) return { error: `${label}: use a whole number, 0 or more.` };
      row[k] = Number(t);
    } else if (kind === 'number') {
      if (!t) { row[k] = null; continue; }
      if (!/^\d+(\.\d{1,3})?$/.test(t)) return { error: `${label}: use a plain number, such as 12.5.` };
      const n = Number(t); if (n > max) return { error: `${label}: that number is too large.` };
      row[k] = n;
    } else {
      if (t.length > max) return { error: `${label}: keep it to ${max} characters.` };
      row[k] = t || null;
    }
  }
  if (!row.name) return { error: 'Product name is required.' };
  if (!row.sku) return { error: 'Item # is required.' };
  return { row };
};
const same = (a, b) => (a ?? null) === (b ?? null) || (typeof a === 'number' && b != null && Number(b) === a);
const shown = (k, v) => (v == null || v === '' ? null : k === 'weight_oz' ? `${Number(v)} oz` : k === 'dims_in' ? `${v} in` : k === 'declared_value' ? `$${Number(v).toFixed(2)}` : String(v));

export default function ClientAlerts({ me }) {
  const org = me?.org_id;
  const [stock, setStock] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState(null);
  const [more, setMore] = useState({});   // product id -> its own details (barcode, weight, size, declared value)
  const [q, setQ] = useState(''); const [show, setShow] = useState('in');
  const [pick, setPick] = useState(null); const [draft, setDraft] = useState(null); const [saving, setSaving] = useState(false); const [formErr, setFormErr] = useState(null);
  useEffect(() => {
    if (!org) return;
    Promise.all([
      supabase.from('inventory_levels').select('sku_id, sku, name, variant, on_hand, reserved, active, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind, is_kit, barcode, weight_oz, dims_in, declared_value').eq('org_id', org),
    ]).then(([lv, sk]) => {
      const e = lv.error || sk.error; setErr(e ? e.message : null);
      setStock(joinStock(lv.data, sk.data)); setMore(Object.fromEntries((sk.data || []).map((r) => [r.id, r])));
    });
  }, [org]);
  const pics = usePics(stock);
  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;

  // The saved values of one product, the edit form built from them, and the save of what changed.
  const current = (s) => ({ name: s.name, sku: s.sku, variant: s.variant, barcode: more[s.sku_id]?.barcode, weight_oz: more[s.sku_id]?.weight_oz, dims_in: more[s.sku_id]?.dims_in, declared_value: more[s.sku_id]?.declared_value, low_stock_threshold: lowAt(s) });
  const term = q.trim().toLowerCase();
  const list = (stock || []).filter((s) => (show === 'all' || s.on_hand > 0) && (!term || `${s.name} ${s.sku} ${s.variant || ''} ${more[s.sku_id]?.barcode || ''}`.toLowerCase().includes(term)));
  const inCount = (stock || []).filter((s) => s.on_hand > 0).length;
  const lowNow = (stock || []).filter((s) => stockState(s) === 'low').length;
  const picked = pick && (stock || []).find((s) => s.sku_id === pick);
  const startEdit = (s) => { const c = current(s); setDraft(Object.fromEntries(DETAIL_FIELDS.map(([k]) => [k, c[k] == null ? '' : String(c[k])]))); setFormErr(null); setPick(s.sku_id); };
  const stopEdit = () => { if (!saving) { setPick(null); setDraft(null); setFormErr(null); } };
  const saveDetails = async (s) => {
    if (saving) return;
    const { row, error: wrong } = cleanDetails(draft); if (wrong) { setFormErr(wrong); return; }
    const c = current(s); const change = Object.fromEntries(Object.entries(row).filter(([k, v]) => !same(v, c[k])));
    if (!Object.keys(change).length) { stopEdit(); return; }
    setSaving(true); setFormErr(null);
    const { data, error } = await supabase.from('skus').update(change).eq('id', s.sku_id).eq('org_id', org).select('id');
    setSaving(false);
    if (error || !data?.length) { setFormErr((error?.code === '23505' || error?.message?.includes('skus_org_id_sku_key')) ? `Item # ${row.sku} is already used by another of your products.` : error?.message || 'That product could not be updated.'); return; }
    setStock((rowsNow) => rowsNow.map((r) => (r.sku_id === s.sku_id ? { ...r, name: row.name, sku: row.sku, variant: row.variant, low_stock_threshold: row.low_stock_threshold } : r)));
    setMore((m) => ({ ...m, [s.sku_id]: { ...m[s.sku_id], barcode: row.barcode, weight_oz: row.weight_oz, dims_in: row.dims_in, declared_value: row.declared_value } }));
    setPick(null); setDraft(null); setMsg({ kind: 'ok', text: `Saved. ${row.name} updated.` });
  };

  return (
    <>
      <div className="cv-head">
        <div><h1>Settings<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(lowNow)}</b><small>Low stock now</small></div>
          <div><b>{num(inCount)}</b><small>Products in stock</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {me.viewOnly && <div className="msg ok">You are viewing this as the client. Saving here changes this brand’s real product details.</div>}
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}
      <ShipStationCard me={me} />

      <div className="card">
        <div className="cardhead"><h3>Product details</h3></div>
        <div className="cv-tools pad">
          <input className="cv-search" type="search" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" />
          <div className="cv-seg" role="group" aria-label="Which products">
            <button aria-pressed={show === 'in'} onClick={() => setShow('in')}>In stock<i>{num(inCount)}</i></button>
            <button aria-pressed={show === 'all'} onClick={() => setShow('all')}>All<i>{num((stock || []).length)}</i></button>
          </div>
        </div>
        {stock === null ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">{term ? 'No products match.' : 'Nothing is in stock yet.'}</div> : (
          <div className="tablewrap"><table className="ordertable cv-table cv-acctable">
            <thead><tr><th /><th>Product</th><th className="n">On hand</th><th className="n">Low stock alert at</th><th>Variant</th><th>Barcode / UPC</th><th className="n">Weight</th><th>Size</th><th className="n">Declared value</th><th /></tr></thead>
            <tbody>{list.map((s) => { const c = current(s); const cell = (k) => shown(k, c[k]) || <span className="cv-none">Not set</span>; return (
              <tr key={s.sku_id}>
                <td className="cv-thumb"><Pic src={pics[s.sku_id]} small /></td>
                <td><b>{s.name}</b><small>{s.sku}{isPackaging(s) ? ' · Packaging' : ''}</small></td>
                <td className="n"><b>{num(s.on_hand)}</b>{unitWord(s) === 'cartons' && <small>cartons</small>}</td>
                <td className="n">{lowAt(s) > 0 ? num(lowAt(s)) : <span className="cv-none">Off</span>}{stockState(s) === 'low' && <> <span className="statuspill warn">Low stock</span></>}</td>
                <td>{cell('variant')}</td><td>{cell('barcode')}</td><td className="n">{cell('weight_oz')}</td><td>{cell('dims_in')}</td><td className="n">{cell('declared_value')}</td>
                <td className="n"><button className="btn-sm" onClick={() => startEdit(s)} aria-label={`Edit ${s.name}`}>Edit</button></td>
              </tr>); })}</tbody>
          </table></div>)}
      </div>

      {picked && draft && (
        <Modal onClose={stopEdit} wide>
          <h3>Edit product details</h3>
          <div className="sm">{picked.name} · {picked.sku}</div>
          <form className="cv-form" onSubmit={(e) => { e.preventDefault(); saveDetails(picked); }}>
            <div className="cv-fgrid">
              {DETAIL_FIELDS.map(([k, label, kind, max, hint]) => (
                <div className="field" key={k} style={k === 'name' ? { gridColumn: '1 / -1' } : undefined}>
                  <label htmlFor={`pd-${k}`}>{label}</label>
                  <input id={`pd-${k}`} type="text" inputMode={kind === 'whole' ? 'numeric' : kind === 'number' ? 'decimal' : undefined} maxLength={kind === 'text' ? max : 12} value={draft[k]} autoFocus={k === 'name'}
                    onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} />
                  {hint && <small className="cv-hint">{hint}</small>}
                </div>))}
            </div>
            {formErr && <div className="msg err" style={{ margin: 0 }}>{formErr}</div>}
            <div className="row" style={{ alignItems: 'center', marginTop: 0 }}>
              <span style={{ flex: 1 }} />
              <button type="button" className="btn-sm" disabled={saving} onClick={stopEdit}>Cancel</button>
              <button type="submit" className="btn-sm primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>)}
    </>
  );
}
