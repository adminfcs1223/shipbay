// Client Settings: the brand sets its own low stock number for each product. A product shows as Low stock once its count is
// at or under that number; 0 turns the alert off for it. Saves `skus.low_stock_threshold`, the same number staff can set.
// Under it, Product details: the brand corrects a product's name, item number, variant, barcode, weight, size and declared value.
// Counts, units per case, the assembled mark and pictures are ShipBay's and cannot be changed here.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, Pic, usePics, joinStock, isPackaging, lowAt, stockState, unitWord, Modal } from '../clientKit';

const MAX = 1000000;
const clean = (v) => { const t = String(v ?? '').trim(); if (!/^\d+$/.test(t)) return null; const n = Number(t); return n <= MAX ? n : null; };
const STATE = { in: ['In stock', 'ok'], low: ['Low stock', 'warn'], out: ['Out of stock', 'muted'] };
// What the brand may change on a product: [column, label, kind, longest text or largest number, hint].
export const DETAIL_FIELDS = [
  ['name', 'Product name', 'text', 200],
  ['sku', 'Item #', 'text', 80, 'Use the same code your store sends on orders.'],
  ['variant', 'Variant', 'text', 120],
  ['barcode', 'Barcode / UPC', 'text', 64],
  ['weight_oz', 'Weight (oz)', 'number', 100000],
  ['dims_in', 'Size, L × W × H (in)', 'text', 40],
  ['declared_value', 'Declared value ($)', 'number', 1000000],
];
// Typed values -> what is saved. Returns { row } or { error }. Empty optional fields save as blank (null).
export const cleanDetails = (draft) => {
  const row = {};
  for (const [k, label, kind, max] of DETAIL_FIELDS) {
    const t = String(draft[k] ?? '').trim();
    if (kind === 'number') {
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
  const [edit, setEdit] = useState({}); const [busy, setBusy] = useState(false);
  const [q, setQ] = useState(''); const [show, setShow] = useState('in'); const [all, setAll] = useState('');
  const [more, setMore] = useState({});   // product id -> its own details (barcode, weight, size, declared value)
  const [dq, setDq] = useState(''); const [dshow, setDshow] = useState('in');
  const [pick, setPick] = useState(null); const [draft, setDraft] = useState(null); const [saving, setSaving] = useState(false); const [formErr, setFormErr] = useState(null);
  const load = async () => {
    if (!org) return;
    const [lv, sk] = await Promise.all([
      supabase.from('inventory_levels').select('sku_id, sku, name, variant, on_hand, reserved, active, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind, barcode, weight_oz, dims_in, declared_value').eq('org_id', org),
    ]);
    const e = lv.error || sk.error; setErr(e ? e.message : null);
    setStock(joinStock(lv.data, sk.data)); setMore(Object.fromEntries((sk.data || []).map((r) => [r.id, r])));
  };
  useEffect(() => { load(); }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pics = usePics(stock);

  // What each product's number will be once saved: the typed value where it is a whole number, the saved one otherwise.
  const next = (s) => { const v = clean(edit[s.sku_id]); return s.sku_id in edit && v != null ? v : lowAt(s); };
  const changed = useMemo(() => (stock || []).filter((s) => s.sku_id in edit && clean(edit[s.sku_id]) != null && clean(edit[s.sku_id]) !== lowAt(s)), [stock, edit]);
  const bad = (stock || []).filter((s) => s.sku_id in edit && clean(edit[s.sku_id]) == null);
  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;

  const term = q.trim().toLowerCase();
  const list = (stock || []).filter((s) => (show === 'all' || s.on_hand > 0 || s.sku_id in edit) && (!term || `${s.name} ${s.sku}`.toLowerCase().includes(term)));
  const products = list.filter((s) => !isPackaging(s)); const packaging = list.filter(isPackaging);
  const inCount = (stock || []).filter((s) => s.on_hand > 0).length;
  const lowNow = (stock || []).filter((s) => stockState({ ...s, low_stock_threshold: next(s) }) === 'low').length;

  const setEvery = () => {
    const v = clean(all); if (v == null) return;
    setEdit((e) => ({ ...e, ...Object.fromEntries(list.map((s) => [s.sku_id, String(v)])) }));
  };
  const save = async () => {
    if (busy || !changed.length || bad.length) return;
    setBusy(true); setMsg(null);
    const failed = []; const done = [];
    for (let i = 0; i < changed.length; i += 8) {
      await Promise.all(changed.slice(i, i + 8).map(async (s) => {
        const v = clean(edit[s.sku_id]);
        const { data, error } = await supabase.from('skus').update({ low_stock_threshold: v }).eq('id', s.sku_id).eq('org_id', org).select('id');
        if (error || !(data || []).length) failed.push(s.name); else done.push([s.sku_id, v]);
      }));
    }
    const saved = new Map(done);
    setStock((rows) => rows.map((r) => (saved.has(r.sku_id) ? { ...r, low_stock_threshold: saved.get(r.sku_id) } : r)));
    setEdit((e) => Object.fromEntries(Object.entries(e).filter(([id]) => !saved.has(id))));
    setBusy(false);
    setMsg(failed.length ? { kind: 'err', text: `${num(done.length)} saved. ${num(failed.length)} did not save: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ' and more' : ''}.` } : { kind: 'ok', text: `Saved. ${num(done.length)} ${done.length === 1 ? 'product' : 'products'} updated.` });
  };

  // Product details: the saved values of one product, the edit form built from them, and the save of what changed.
  const current = (s) => ({ name: s.name, sku: s.sku, variant: s.variant, barcode: more[s.sku_id]?.barcode, weight_oz: more[s.sku_id]?.weight_oz, dims_in: more[s.sku_id]?.dims_in, declared_value: more[s.sku_id]?.declared_value });
  const dterm = dq.trim().toLowerCase();
  const dlist = (stock || []).filter((s) => (dshow === 'all' || s.on_hand > 0) && (!dterm || `${s.name} ${s.sku} ${s.variant || ''} ${more[s.sku_id]?.barcode || ''}`.toLowerCase().includes(dterm)));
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
    setStock((rowsNow) => rowsNow.map((r) => (r.sku_id === s.sku_id ? { ...r, name: row.name, sku: row.sku, variant: row.variant } : r)));
    setMore((m) => ({ ...m, [s.sku_id]: { ...m[s.sku_id], barcode: row.barcode, weight_oz: row.weight_oz, dims_in: row.dims_in, declared_value: row.declared_value } }));
    setPick(null); setDraft(null); setMsg({ kind: 'ok', text: `Saved. ${row.name} updated.` });
  };

  const rows = (items) => items.map((s) => { const v = next(s); const st = STATE[stockState({ ...s, low_stock_threshold: v })]; const wrong = s.sku_id in edit && clean(edit[s.sku_id]) == null; return (
    <tr key={s.sku_id}>
      <td className="cv-thumb"><Pic src={pics[s.sku_id]} small /></td>
      <td><b>{s.name}</b><small>{s.sku}</small></td>
      <td className="n"><b>{num(s.on_hand)}</b>{unitWord(s) === 'cartons' && <small>cartons</small>}</td>
      <td className="n"><input className={`cv-numin${wrong ? ' bad' : ''}`} type="number" inputMode="numeric" min="0" max={MAX} step="1" value={s.sku_id in edit ? edit[s.sku_id] : String(lowAt(s))}
        onChange={(e) => setEdit((x) => ({ ...x, [s.sku_id]: e.target.value }))} aria-label={`Low stock number for ${s.name}`} /></td>
      <td className="n"><span className={`statuspill ${st[1]}`}>{st[0]}</span></td>
    </tr>); });
  const head = <thead><tr><th /><th>Product</th><th className="n">On hand</th><th className="n">Alert at or under</th><th className="n">Right now</th></tr></thead>;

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
      {me.viewOnly && <div className="msg ok">You are viewing this as the client. Saving here changes this brand’s real low stock numbers and product details.</div>}
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}

      <div className="card">
        <div className="cardhead"><h3>Low stock alerts</h3></div>
        <div className="cv-tools pad">
          <input className="cv-search" type="search" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" />
          <div className="cv-seg" role="group" aria-label="Which products">
            <button aria-pressed={show === 'in'} onClick={() => setShow('in')}>In stock<i>{num(inCount)}</i></button>
            <button aria-pressed={show === 'all'} onClick={() => setShow('all')}>All<i>{num((stock || []).length)}</i></button>
          </div>
          <div className="spacer" />
          <label className="cv-setall">Set all shown to<input className="cv-numin" type="number" inputMode="numeric" min="0" max={MAX} step="1" value={all} onChange={(e) => setAll(e.target.value)} aria-label="Number for all shown products" /></label>
          <button className="btn-sm" onClick={setEvery} disabled={clean(all) == null || !list.length}>Apply</button>
        </div>
        {stock === null ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">{term ? 'No products match.' : 'Nothing is in stock yet.'}</div> : (<>
          {products.length > 0 && <div className="tablewrap"><table className="ordertable cv-table cv-acctable">{head}<tbody>{rows(products)}</tbody></table></div>}
          {packaging.length > 0 && (
            <div className="cv-pack">
              <div className="cv-packhead"><b>Packaging</b><small>Not counted in units on hand</small></div>
              <div className="tablewrap"><table className="ordertable cv-table cv-acctable">{head}<tbody>{rows(packaging)}</tbody></table></div>
            </div>)}
        </>)}
        <div className="cv-savebar">
          <span>{bad.length ? 'Use whole numbers, 0 or more.' : changed.length ? `${num(changed.length)} ${changed.length === 1 ? 'change' : 'changes'} not saved yet` : 'No changes'}</span>
          <button className="btn-sm" onClick={() => setEdit({})} disabled={busy || !Object.keys(edit).length}>Undo</button>
          <button className="btn-sm primary" onClick={save} disabled={busy || !changed.length || bad.length > 0}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>

      <div className="card">
        <div className="cardhead"><h3>Product details</h3></div>
        <div className="cv-tools pad">
          <input className="cv-search" type="search" placeholder="Search products" value={dq} onChange={(e) => setDq(e.target.value)} aria-label="Search product details" />
          <div className="cv-seg" role="group" aria-label="Which products">
            <button aria-pressed={dshow === 'in'} onClick={() => setDshow('in')}>In stock<i>{num(inCount)}</i></button>
            <button aria-pressed={dshow === 'all'} onClick={() => setDshow('all')}>All<i>{num((stock || []).length)}</i></button>
          </div>
        </div>
        {stock === null ? <div className="empty">Loading…</div> : dlist.length === 0 ? <div className="empty">{dterm ? 'No products match.' : 'Nothing is in stock yet.'}</div> : (
          <div className="tablewrap"><table className="ordertable cv-table cv-acctable">
            <thead><tr><th /><th>Product</th><th>Variant</th><th>Barcode / UPC</th><th className="n">Weight</th><th>Size</th><th className="n">Declared value</th><th /></tr></thead>
            <tbody>{dlist.map((s) => { const c = current(s); const cell = (k) => shown(k, c[k]) || <span className="cv-none">Not set</span>; return (
              <tr key={s.sku_id}>
                <td className="cv-thumb"><Pic src={pics[s.sku_id]} small /></td>
                <td><b>{s.name}</b><small>{s.sku}{isPackaging(s) ? ' · Packaging' : ''}</small></td>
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
                  <input id={`pd-${k}`} type="text" inputMode={kind === 'number' ? 'decimal' : undefined} maxLength={kind === 'number' ? 12 : max} value={draft[k]} autoFocus={k === 'name'}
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
