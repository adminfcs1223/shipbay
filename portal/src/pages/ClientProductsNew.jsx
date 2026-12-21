// Client Products: every product with its picture and the count on hand, under an inventory bar that also filters.
// Packaging sits in its own group at the top and stays out of the unit totals.
// A product opens with its own details (barcode, weight, size, declared value). The brand corrects those on its Settings page.
// With the client open as a ShipBay admin (me.admin) the page also adds products, pictures and the ShipBay-only settings.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, Pic, usePics, joinStock, splitStock, isPackaging, stockTotals, stockState, unitWord, lowAt, Modal } from '../clientKit';
import ProductPhotos from '../ProductPhotos';
import { AdminProductPanel, AddProduct, RemovedProducts } from '../AdminProduct';

const FILTERS = [['in', 'In stock'], ['low', 'Low stock'], ['out', 'Out of stock'], ['all', 'All']];

export default function ClientProductsNew({ me }) {
  const org = me?.org_id;
  const [stock, setStock] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState(null);
  const [f, setF] = useState('in'); const [q, setQ] = useState(''); const [layout, setLayout] = useState('pictures'); const [sel, setSel] = useState(null); const [ticking, setTicking] = useState(false);
  const [more, setMore] = useState({});   // product id -> its own details (barcode, weight, size, declared value)
  const [adding, setAdding] = useState(false); const [photos, setPhotos] = useState(false); const [ok, setOk] = useState(null); const [removed, setRemoved] = useState([]); const [restoring, setRestoring] = useState(null);
  const load = () => {
    if (!org) return;
    Promise.all([
      supabase.from('inventory_levels').select('sku_id, sku, name, variant, packaging, on_hand, reserved, active, assembled, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind, is_kit, barcode, weight_oz, dims_in, declared_value').eq('org_id', org),
      me.admin ? supabase.from('skus').select('id, sku, name').eq('org_id', org).eq('active', false).order('name') : Promise.resolve({ data: [] }),
    ]).then(([lv, sk, gone]) => { setErr((lv.error || sk.error)?.message || null); setStock(joinStock(lv.data, sk.data)); setMore(Object.fromEntries((sk.data || []).map((r) => [r.id, r]))); setRemoved(gone.data || []); });
  };
  useEffect(load, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const restore = async (r) => {
    setRestoring(r.id);
    const { data, error } = await supabase.from('skus').update({ active: true }).eq('id', r.id).eq('org_id', org).select('id');
    setRestoring(null);
    if (error || !data?.length) return setMsg(error?.message || 'That product could not be put back.');
    setOk(`${r.name} is back on the list.`); load();
  };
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
      {ok && <div className="msg ok flash">{ok}<button onClick={() => setOk(null)} aria-label="Dismiss">×</button></div>}
      {me.admin && (
        <div className="cv-actions">
          <button className="btn-sm primary" onClick={() => setAdding(true)}>+ Add product</button>
          <button className="btn-sm" aria-expanded={photos} onClick={() => setPhotos((v) => !v)}>{photos ? 'Hide pictures' : 'Add pictures'}</button>
        </div>)}
      {me.admin && photos && <div style={{ marginBottom: 16 }}><ProductPhotos orgId={org} /></div>}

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
                <button key={s.sku_id} className="cv-chip big" onClick={() => setSel(s.sku_id)}>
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
            <button key={s.sku_id} className={`cv-prod${s.on_hand > 0 ? '' : ' zero'}`} onClick={() => setSel(s.sku_id)}>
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
              <tr key={s.sku_id} className="cv-click" onClick={() => setSel(s.sku_id)}>
                <td className="cv-thumb"><Pic src={pics[s.sku_id]} small /></td><td><b>{s.name}</b></td><td className="sm">{s.sku}</td>
                <td className={`n${s.on_hand > 0 ? '' : ' cv-zero'}`}><b>{num(s.on_hand)}</b></td><td className="n">{num(s.reserved)}</td><td className="n">{num(s.on_hand - s.reserved)}</td><td><span className="cv-meta">{pills(s)}</span></td>
              </tr>))}</tbody>
          </table></div></div>
        )}

      {picked && (
        <Modal onClose={() => setSel(null)} wide>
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
          <dl className="cv-details">
            {[['Barcode / UPC', more[picked.sku_id]?.barcode], ['Weight', more[picked.sku_id]?.weight_oz != null ? `${Number(more[picked.sku_id].weight_oz)} oz` : null], ['Size, L × W × H', more[picked.sku_id]?.dims_in ? `${more[picked.sku_id].dims_in} in` : null], ['Declared value', more[picked.sku_id]?.declared_value != null ? `$${Number(more[picked.sku_id].declared_value).toFixed(2)}` : null]]
              .map(([l, v]) => <div key={l}><dt>{l}</dt><dd className={v ? '' : 'none'}>{v || 'Not set'}</dd></div>)}
          </dl>
          <div className="row" style={{ alignItems: 'center' }}>
            {me.canAssemble
              ? <label className="cv-check"><input type="checkbox" className="tick" checked={!!picked.assembled} disabled={ticking} onChange={(e) => setAssembled(picked, e.target.checked)} /> Assembled</label>
              : picked.assembled ? <span className="statuspill ok">Assembled</span> : null}
            <span style={{ flex: 1 }} />
            <button className="btn-sm primary" onClick={() => setSel(null)}>Done</button>
          </div>
          {me.admin && <AdminProductPanel key={picked.sku_id} me={me} s={picked}
            onSaved={(patch) => setStock((all) => all.map((r) => (r.sku_id === picked.sku_id ? { ...r, ...patch } : r)))}
            onRemoved={() => { setSel(null); setOk(`${picked.name} was removed from the list.`); load(); }} />}
        </Modal>)}
      {me.admin && <RemovedProducts rows={removed} onRestore={restore} busy={restoring} />}
      {adding && <AddProduct me={me} onClose={() => setAdding(false)} onDone={(text) => { setAdding(false); setOk(text); setF('all'); load(); }} />}
    </>
  );
}
