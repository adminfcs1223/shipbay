// Client Products: every product with its picture and the count on hand, under an inventory bar that also filters.
// Packaging sits in its own group at the top and stays out of the unit totals.
// The brand can correct a product's own details (name, item number, variant, barcode, weight, size, declared value).
// Counts, units per case and the assembled mark are ShipBay's and are only shown here.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, Pic, usePics, joinStock, splitStock, isPackaging, stockTotals, stockState, unitWord, lowAt, Modal } from '../clientKit';

const FILTERS = [['in', 'In stock'], ['low', 'Low stock'], ['out', 'Out of stock'], ['all', 'All']];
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

export default function ClientProductsNew({ me }) {
  const org = me?.org_id;
  const [stock, setStock] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState(null);
  const [f, setF] = useState('in'); const [q, setQ] = useState(''); const [layout, setLayout] = useState('pictures'); const [sel, setSel] = useState(null); const [ticking, setTicking] = useState(false);
  const [more, setMore] = useState({});   // product id -> its own details (barcode, weight, size, declared value)
  const [draft, setDraft] = useState(null); const [saving, setSaving] = useState(false); const [formErr, setFormErr] = useState(null); const [saved, setSaved] = useState(null);
  useEffect(() => {
    if (!org) return;
    Promise.all([
      supabase.from('inventory_levels').select('sku_id, sku, name, variant, on_hand, reserved, active, assembled, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind, barcode, weight_oz, dims_in, declared_value').eq('org_id', org),
    ]).then(([lv, sk]) => { setErr((lv.error || sk.error)?.message || null); setStock(joinStock(lv.data, sk.data)); setMore(Object.fromEntries((sk.data || []).map((r) => [r.id, r]))); });
  }, [org]);
  const pics = usePics(stock);
  const { products, packaging } = useMemo(() => splitStock(stock), [stock]);
  const t = useMemo(() => stockTotals(products), [products]);
  const list = useMemo(() => products.filter((s) => (f === 'all' || (f === 'in' ? s.on_hand > 0 : stockState(s) === f)) && (!q || `${s.name} ${s.sku} ${s.variant || ''}`.toLowerCase().includes(q.toLowerCase()))), [products, f, q]);
  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  const count = { in: t.inStock, low: t.low, out: t.out, all: products.length };
  const picked = (stock || []).find((s) => s.sku_id === sel);
  // Assembled is ShipBay's mark: ticked while looking at the brand's portal as the client; the brand only sees it.
  const setAssembled = async (s, assembled) => {
    setTicking(true);
    const { data, error } = await supabase.from('skus').update({ assembled }).eq('id', s.sku_id).eq('org_id', org).select('id');
    setTicking(false);
    if (error || !data?.length) return setMsg(error?.message || 'That product could not be updated.');
    setStock((all) => all.map((r) => (r.sku_id === s.sku_id ? { ...r, assembled } : r)));
  };
  // The product's details as they are saved now, and the edit form built from them.
  const current = (s) => ({ name: s.name, sku: s.sku, variant: s.variant, barcode: more[s.sku_id]?.barcode, weight_oz: more[s.sku_id]?.weight_oz, dims_in: more[s.sku_id]?.dims_in, declared_value: more[s.sku_id]?.declared_value });
  const open = (id) => { setSel(id); setDraft(null); setFormErr(null); setSaved(null); };
  const close = () => { if (!saving) open(null); };
  const startEdit = (s) => { const c = current(s); setDraft(Object.fromEntries(DETAIL_FIELDS.map(([k]) => [k, c[k] == null ? '' : String(c[k])]))); setFormErr(null); setSaved(null); };
  const saveDetails = async (s) => {
    if (saving) return;
    const { row, error: bad } = cleanDetails(draft); if (bad) return setFormErr(bad);
    const c = current(s); const change = Object.fromEntries(Object.entries(row).filter(([k, v]) => !same(v, c[k])));
    if (!Object.keys(change).length) { setDraft(null); return undefined; }
    setSaving(true); setFormErr(null);
    const { data, error } = await supabase.from('skus').update(change).eq('id', s.sku_id).eq('org_id', org).select('id');
    setSaving(false);
    if (error || !data?.length) return setFormErr((error?.code === '23505' || error?.message?.includes('skus_org_id_sku_key')) ? `Item # ${row.sku} is already used by another of your products.` : error?.message || 'That product could not be updated.');
    setStock((all) => all.map((r) => (r.sku_id === s.sku_id ? { ...r, name: row.name, sku: row.sku, variant: row.variant } : r)));
    setMore((m) => ({ ...m, [s.sku_id]: { ...m[s.sku_id], barcode: row.barcode, weight_oz: row.weight_oz, dims_in: row.dims_in, declared_value: row.declared_value } }));
    setDraft(null); setSaved('Saved.');
    return undefined;
  };
  const pills = (s) => (
    <>
      {stockState(s) === 'low' && <span className="statuspill warn">Low stock</span>}
      {s.assembled && <span className="statuspill ok">Assembled</span>}
      {s.units_per_case ? <span className="statuspill muted">{num(s.units_per_case)} per case</span> : null}
    </>);

  return (
    <>
      <div className="cv-head">
        <div><h1>Products<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(t.units)}</b><small>Units on hand</small></div>
          <div><b>{num(t.inStock)}</b><small>In stock</small></div>
          <div><b>{num(products.length)}</b><small>Products</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {msg && <div className="msg err flash">{msg}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}

      <div className="card">
        <div className="cv-strip">
          <button aria-pressed={f === 'in'} onClick={() => setF('in')}><b>{num(t.inStock)}</b><small>In stock</small></button>
          <button aria-pressed={f === 'low'} className={t.low ? 'hot' : ''} onClick={() => setF('low')}><b>{num(t.low)}</b><small>Low stock</small></button>
          <button aria-pressed={f === 'out'} onClick={() => setF('out')}><b>{num(t.out)}</b><small>Out of stock</small></button>
          <div><b>{num(t.reserved)}</b><small>On open orders</small></div>
          <div><b>{num(t.units - t.reserved)}</b><small>Available</small></div>
        </div>
        {packaging.length > 0 && (
          <div className="cv-pack">
            <div className="cv-packhead"><b>Packaging</b><small>Not counted in units on hand</small></div>
            <div className="cv-chiprow wrap">
              {packaging.map((s) => (
                <button key={s.sku_id} className="cv-chip big" onClick={() => open(s.sku_id)}>
                  <Pic src={pics[s.sku_id]} small /><span>{s.name}</span><b>{num(s.on_hand)}<small>on hand</small></b>
                </button>))}
            </div>
          </div>)}
      </div>

      <div className="cv-tools">
        <input className="cv-search" type="search" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" />
        <div className="cv-seg" role="group" aria-label="Which products">{FILTERS.map(([k, l]) => <button key={k} aria-pressed={f === k} onClick={() => setF(k)}>{l}<i>{num(count[k])}</i></button>)}</div>
        <div className="spacer" />
        <div className="cv-seg" role="group" aria-label="Layout"><button aria-pressed={layout === 'pictures'} onClick={() => setLayout('pictures')}>Pictures</button><button aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>List</button></div>
      </div>

      {stock === null ? <div className="card"><div className="empty">Loading…</div></div>
        : list.length === 0 ? <div className="card"><div className="empty">{q ? 'No products match.' : f === 'in' ? 'Nothing is in stock yet.' : f === 'low' ? 'Nothing is running low.' : f === 'out' ? 'Nothing is out of stock.' : 'No products on file yet.'}</div></div>
        : layout === 'pictures' ? (
          <div className="cv-grid">{list.map((s) => (
            <button key={s.sku_id} className={`cv-prod${s.on_hand > 0 ? '' : ' zero'}`} onClick={() => open(s.sku_id)}>
              <Pic src={pics[s.sku_id]} />
              <span className="body"><span className="name">{s.name}</span><span className="sku">{s.sku}</span>
                <span className="cv-qty"><b>{num(s.on_hand)}</b><small>{unitWord(s) === 'cartons' ? 'cartons on hand' : 'on hand'}</small></span></span>
              <span className="cv-meta">{pills(s)}</span>
            </button>))}
          </div>
        ) : (
          <div className="card"><div className="tablewrap"><table className="ordertable cv-table">
            <thead><tr><th /><th>Product</th><th>Item #</th><th className="n">On hand</th><th className="n">On open orders</th><th className="n">Available</th><th /></tr></thead>
            <tbody>{list.map((s) => (
              <tr key={s.sku_id} className="cv-click" onClick={() => open(s.sku_id)}>
                <td className="cv-thumb"><Pic src={pics[s.sku_id]} small /></td><td><b>{s.name}</b></td><td className="sm">{s.sku}</td>
                <td className={`n${s.on_hand > 0 ? '' : ' cv-zero'}`}><b>{num(s.on_hand)}</b></td><td className="n">{num(s.reserved)}</td><td className="n">{num(s.on_hand - s.reserved)}</td><td><span className="cv-meta">{pills(s)}</span></td>
              </tr>))}</tbody>
          </table></div></div>
        )}

      {picked && (
        <Modal onClose={close} wide>
          <div className="cv-big"><Pic src={pics[picked.sku_id]} /></div>
          <h3>{picked.name}</h3>
          <div className="sm">{picked.sku}{picked.variant ? ` · ${picked.variant}` : ''}{isPackaging(picked) ? ' · Packaging' : ''}</div>
          <div className="cv-facts">
            <div><b>{num(picked.on_hand)}</b><small>{unitWord(picked) === 'cartons' ? 'Cartons on hand' : 'On hand'}</small></div>
            <div><b>{num(picked.reserved)}</b><small>On open orders</small></div>
            <div><b>{num(picked.on_hand - picked.reserved)}</b><small>Available</small></div>
            <div><b>{num(lowAt(picked))}</b><small>Low stock alert at</small></div>
            {picked.units_per_case ? <div><b>{num(picked.units_per_case)}</b><small>Per case</small></div> : null}
          </div>
          {draft ? (
            <form className="cv-form" onSubmit={(e) => { e.preventDefault(); saveDetails(picked); }}>
              {me.viewOnly && <div className="msg ok" style={{ margin: 0 }}>You are viewing this as the client. Saving here changes this brand’s real product details.</div>}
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
                <button type="button" className="btn-sm" disabled={saving} onClick={() => { setDraft(null); setFormErr(null); }}>Cancel</button>
                <button type="submit" className="btn-sm primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
              </div>
            </form>
          ) : (<>
            <dl className="cv-details">
              {[['Barcode / UPC', more[picked.sku_id]?.barcode], ['Weight', more[picked.sku_id]?.weight_oz != null ? `${Number(more[picked.sku_id].weight_oz)} oz` : null], ['Size, L × W × H', more[picked.sku_id]?.dims_in ? `${more[picked.sku_id].dims_in} in` : null], ['Declared value', more[picked.sku_id]?.declared_value != null ? `$${Number(more[picked.sku_id].declared_value).toFixed(2)}` : null]]
                .map(([l, v]) => <div key={l}><dt>{l}</dt><dd className={v ? '' : 'none'}>{v || 'Not set'}</dd></div>)}
            </dl>
            <div className="row" style={{ alignItems: 'center' }}>
              {me.canAssemble
                ? <label className="cv-check"><input type="checkbox" className="tick" checked={!!picked.assembled} disabled={ticking} onChange={(e) => setAssembled(picked, e.target.checked)} /> Assembled</label>
                : picked.assembled ? <span className="statuspill ok">Assembled</span> : null}
              {saved && <span className="cv-saved" role="status">{saved}</span>}
              <span style={{ flex: 1 }} />
              <button className="btn-sm" onClick={() => startEdit(picked)}>Edit details</button>
              <button className="btn-sm primary" onClick={close}>Done</button>
            </div>
          </>)}
        </Modal>)}
    </>
  );
}
