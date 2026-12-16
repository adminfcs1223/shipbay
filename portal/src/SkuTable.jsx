// SKU list with inline editing — same component on the client's Products page and the staff SKUs page.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from './lib';

const PACKAGING = [['', '—'], ['mailer', 'Mailer'], ['box_single', 'Box (single)'], ['box_double', 'Box (double)'], ['client_supplied', 'Client-supplied']];
const COLS = [
  ['sku', 'SKU', 'text', 120], ['name', 'Product', 'text', 150], ['variant', 'Variant', 'text', 100], ['barcode', 'Barcode / UPC', 'text', 120],
  ['weight_oz', 'Wt (oz)', 'number', 70], ['dims_in', 'L×W×H (in)', 'text', 95], ['declared_value', 'Value ($)', 'number', 80],
  ['packaging', 'Packaging', 'select', 115], ['low_stock_threshold', 'Low-stock', 'number', 75],
];
const EMPTY = { sku: '', name: '', variant: '', barcode: '', weight_oz: '', dims_in: '', declared_value: '', packaging: '', low_stock_threshold: '' };
const clean = (row) => {
  const r = {};
  for (const [k, , type] of COLS) {
    let v = row[k];
    if (v === '' || v == null) v = null;
    else if (type === 'number') { v = Number(String(v).replace(/[^0-9.]/g, '')); if (!isFinite(v)) v = null; }
    else v = String(v).trim();
    r[k] = v;
  }
  if (r.low_stock_threshold != null) r.low_stock_threshold = Math.round(r.low_stock_threshold);
  if (!r.name) r.name = r.sku;
  return r;
};

export default function SkuTable({ orgId, title = 'Products', staff = false, canAssemble = false, onCount }) {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // id or 'new'
  const [draft, setDraft] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [showInactive, setShowInactive] = useState(false);
  const [onHand, setOnHand] = useState(() => new Map());   // sku id -> units on hand (inventory_levels)

  const load = async () => {
    if (!orgId) return;
    const [{ data }, lv] = await Promise.all([
      supabase.from('skus').select('*').eq('org_id', orgId).order('sku'),
      supabase.from('inventory_levels').select('sku_id, on_hand').eq('org_id', orgId),
    ]);
    setOnHand(new Map((lv.data || []).map((l) => [l.sku_id, Number(l.on_hand || 0)])));
    setRows(data || []);
    onCount?.((data || []).filter((r) => r.active).length);
  };
  useEffect(() => { load(); setEditing(null); }, [orgId]);

  const qty = (id) => onHand.get(id) || 0;
  // In stock first, then everything at zero; each group keeps its SKU order.
  const list = useMemo(() => (rows || []).filter((r) => (showInactive || r.active) && (!q || [r.sku, r.name, r.variant, r.barcode, r.supplier, ...(r.asins || [])].join(' ').toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (qty(b.id) > 0) - (qty(a.id) > 0)), [rows, q, showInactive, onHand]);
  const active = (rows || []).filter((r) => r.active).length;
  // products that came from an inventory list carry ASINs, a supplier and expected units; show those columns only then
  const listed = (rows || []).some((r) => r.expected_qty != null || r.asins?.length || r.supplier);

  const startEdit = (r) => { setEditing(r.id); setDraft(Object.fromEntries(COLS.map(([k]) => [k, r[k] ?? '']))); setMsg(null); };
  const startNew = () => { setEditing('new'); setDraft(EMPTY); setMsg(null); };
  const cancel = () => { setEditing(null); setDraft(EMPTY); };
  const save = async () => {
    const r = clean(draft);
    if (!r.sku) return setMsg({ kind: 'err', text: 'SKU code is required.' });
    setBusy(true); setMsg(null);
    const { error } = editing === 'new'
      ? await supabase.from('skus').insert({ ...r, org_id: orgId, active: true })
      : await supabase.from('skus').update(r).eq('id', editing);
    setBusy(false);
    if (error) return setMsg({ kind: 'err', text: error.message.includes('skus_org_id_sku_key') ? `SKU ${r.sku} already exists on this account.` : error.message });
    cancel(); load();
  };
  const setActive = async (r, active) => {
    if (!active && !confirm(`Remove ${r.sku} from the catalog? Order history is kept; you can restore it later.`)) return;
    await supabase.from('skus').update({ active }).eq('id', r.id); load();
  };
  const onKey = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel(); };
  // Assembled: ShipBay ticks it (the staff catalog, and while viewing the brand's portal as the client); the brand sees the mark.
  const canTick = staff || canAssemble; const showMark = canTick || (rows || []).some((r) => r.assembled);
  const [ticking, setTicking] = useState(null);
  const setAssembled = async (r, assembled) => {
    setTicking(r.id); setMsg(null);
    const { data, error } = await supabase.from('skus').update({ assembled }).eq('id', r.id).eq('org_id', orgId).select('id');
    setTicking(null);
    if (error || !data?.length) return setMsg({ kind: 'err', text: error?.message || 'That product could not be updated.' });
    setRows((all) => all.map((x) => (x.id === r.id ? { ...x, assembled } : x)));
  };

  const cell = (k, type) => type === 'select'
    ? <select value={draft[k] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}>{PACKAGING.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    : <input type={type === 'number' ? 'text' : 'text'} inputMode={type === 'number' ? 'decimal' : undefined} value={draft[k] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} onKeyDown={onKey} autoFocus={k === 'sku'} />;

  const editRow = (
    <tr className="editing">
      {COLS.map(([k, , type]) => [<td key={k}>{cell(k, type)}</td>, k === 'name' && <td key="on_hand" className="n">{editing === 'new' ? '' : qty(editing).toLocaleString('en-US')}</td>])}
      {showMark && <td />}
      {listed && <td colSpan={3} />}
      <td className="r"><button className="btn-xs primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button> <button className="btn-xs" onClick={cancel}>Cancel</button></td>
    </tr>
  );

  return (
    <div className="card skucard">
      <div className="cardhead">
        <h3>{title}</h3><span className="tag">{active} active</span>
        <div className="spacer" />
        <input className="search" placeholder="Search SKU, name, barcode…" value={q} onChange={(e) => setQ(e.target.value)} />
        {rows?.some((r) => !r.active) && <label className="check small"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> show removed</label>}
        <button className="btn-sm primary" onClick={startNew} disabled={editing === 'new'}>+ Add SKU</button>
      </div>
      {msg && <div className={`msg ${msg.kind}`} style={{ margin: '12px 18px 0' }}>{msg.text}</div>}
      <div className="tablewrap">
        <table className="skus">
          <thead><tr>{COLS.map(([k, l, , w]) => [<th key={k} style={{ minWidth: w }}>{l}</th>, k === 'name' && <th key="on_hand" className="n" style={{ minWidth: 80 }}>On hand</th>])}{showMark && <th style={{ minWidth: 90 }}>Assembled</th>}{listed && <><th style={{ minWidth: 110 }}>ASIN</th><th style={{ minWidth: 100 }}>Supplier</th><th style={{ minWidth: 90 }}>Expected</th></>}<th style={{ minWidth: 110 }} /></tr></thead>
          <tbody>
            {editing === 'new' && editRow}
            {rows === null ? <tr><td colSpan={COLS.length + 6} className="empty">Loading…</td></tr>
              : list.length === 0 && editing !== 'new' ? <tr><td colSpan={COLS.length + 6} className="empty">{q ? 'No SKUs match.' : staff ? 'No SKUs yet — upload the client’s CSV from Onboarding → Inventory, or add one here.' : 'No products yet. Add them here or upload your inventory list from the Overview.'}</td></tr>
              : list.map((r) => editing === r.id ? <EditRowWrapper key={r.id}>{editRow}</EditRowWrapper> : (
                <tr key={r.id} className={r.active ? '' : 'inactive'}>
                  <td><b>{r.sku}</b></td><td>{r.name}</td><td className={qty(r.id) > 0 ? 'n' : 'n zero'}>{qty(r.id) > 0 ? <b>{qty(r.id).toLocaleString('en-US')}</b> : qty(r.id).toLocaleString('en-US')}</td><td>{r.variant || ''}</td><td>{r.barcode || ''}</td>
                  <td>{r.weight_oz ?? ''}</td><td>{r.dims_in || ''}</td><td>{r.declared_value != null ? `$${Number(r.declared_value).toFixed(2)}` : ''}</td>
                  <td>{PACKAGING.find((p) => p[0] === (r.packaging || ''))?.[1] || ''}</td><td>{r.low_stock_threshold ?? ''}</td>
                  {showMark && <td>{canTick
                    ? <input type="checkbox" className="tick" checked={!!r.assembled} disabled={ticking === r.id} onChange={(e) => setAssembled(r, e.target.checked)} aria-label={`${r.sku} assembled`} />
                    : r.assembled ? <span className="statuspill ok">Assembled</span> : null}</td>}
                  {listed && <><td className="sm">{(r.asins || []).join(' / ')}</td><td>{r.supplier || ''}</td><td title={r.expected_qty != null ? `FBA ${r.expected_fba || 0} · FBM ${r.expected_fbm || 0}` : ''}>{r.expected_qty != null ? Number(r.expected_qty).toLocaleString() : ''}</td></>}
                  <td className="r">
                    {r.active ? <><button className="edit" onClick={() => startEdit(r)}>edit</button> · <button className="edit" onClick={() => setActive(r, false)}>remove</button></> : <button className="edit" onClick={() => setActive(r, true)}>restore</button>}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
const EditRowWrapper = ({ children }) => children;
