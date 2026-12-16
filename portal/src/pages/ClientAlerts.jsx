// Client Settings: the brand sets its own low stock number for each product. A product shows as Low stock once its count is
// at or under that number; 0 turns the alert off for it. Saves `skus.low_stock_threshold`, the same number staff can set.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, Pic, usePics, joinStock, isPackaging, lowAt, stockState, unitWord } from '../clientKit';

const MAX = 1000000;
const clean = (v) => { const t = String(v ?? '').trim(); if (!/^\d+$/.test(t)) return null; const n = Number(t); return n <= MAX ? n : null; };
const STATE = { in: ['In stock', 'ok'], low: ['Low stock', 'warn'], out: ['Out of stock', 'muted'] };

export default function ClientAlerts({ me }) {
  const org = me?.org_id;
  const [stock, setStock] = useState(null); const [err, setErr] = useState(null); const [msg, setMsg] = useState(null);
  const [edit, setEdit] = useState({}); const [busy, setBusy] = useState(false);
  const [q, setQ] = useState(''); const [show, setShow] = useState('in'); const [all, setAll] = useState('');
  const load = async () => {
    if (!org) return;
    const [lv, sk] = await Promise.all([
      supabase.from('inventory_levels').select('sku_id, sku, name, on_hand, reserved, active, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind').eq('org_id', org),
    ]);
    const e = lv.error || sk.error; setErr(e ? e.message : null);
    setStock(joinStock(lv.data, sk.data));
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
      {me.viewOnly && <div className="msg ok">You are viewing this as the client. Saving here changes this brand’s real low stock numbers.</div>}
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
    </>
  );
}
