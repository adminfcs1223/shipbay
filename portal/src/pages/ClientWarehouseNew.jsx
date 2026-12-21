// Client Warehouse as a picture: each pallet we hold for the brand, drawn with its cartons; pick one to see the products
// on it. The plain details sit underneath. Stock that has been counted but is not recorded on a pallet shows on its own row,
// with packaging (shipping boxes and the like) in its own group and out of the unit totals, the same as on Products.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num, dayLong, Pic, usePics, joinStock, splitStock, isPackaging, stockTotals, unitWord } from '../clientKit';
import { Connection } from './ClientWarehouse';

const STATUS = { open: ['Being counted in', 'warn'], counted: ['Counted, going to its position', 'warn'], stored: ['Put away', 'ok'], received: ['Received', 'ok'], off_floor: ['Left the floor', 'muted'] };
const pill = (p) => STATUS[p.status] || [p.status, 'muted'];

function PalletArt({ cartons }) {
  const unknown = !cartons; const n = unknown ? 8 : Math.max(1, Math.min(12, cartons));
  const cells = Array.from({ length: n }, (_, i) => ({ x: 12 + (i % 4) * 24, y: 62 - Math.floor(i / 4) * 20 }));
  return (
    <svg viewBox="0 0 120 100" className={`cv-palletart${unknown ? ' unknown' : ''}`} aria-hidden="true">
      {cells.map((c, i) => <rect key={i} x={c.x + 1} y={c.y + 1} width="22" height="18" rx="2.5" className="bx" />)}
      <rect x="8" y="84" width="104" height="5" rx="1.5" className="deck" />
      {[10, 55, 100].map((x) => <rect key={x} x={x} y="89" width="10" height="7" rx="1" className="deck" />)}
    </svg>
  );
}

export default function ClientWarehouseNew({ me }) {
  const org = me?.org_id;
  const [d, setD] = useState(null); const [err, setErr] = useState(null); const [sel, setSel] = useState(null); const [showConn, setShowConn] = useState(false); const [msg, setMsg] = useState(null);
  const load = async () => {
    if (!org) return;
    const [p, c, lv, sk, cn] = await Promise.all([
      supabase.from('wms_pallets').select('id, psku, status, sku_id, item_no, item_name, cartons, units_per_carton, units_total, reference, received_at, stored_at').eq('org_id', org).neq('status', 'void').order('received_at', { ascending: false }).limit(300),
      supabase.from('wms_cartons').select('pallet_id, sku_id, item_no, item_name, units_per_carton').eq('org_id', org).limit(5000),
      supabase.from('inventory_levels').select('sku_id, sku, name, on_hand, reserved, active, assembled, low_stock_threshold').eq('org_id', org),
      supabase.from('skus').select('id, image_url, units_per_case, kind, is_kit').eq('org_id', org),
      supabase.rpc('wms_org_connector', { p_org: org }),
    ]);
    const e = p.error || c.error || lv.error || sk.error;
    setErr(e ? e.message : null);
    setD({ pallets: p.data || [], cartons: c.data || [], stock: joinStock(lv.data, sk.data), conn: cn.data || { client_code: null, keys: [] } });
  };
  useEffect(() => { load(); }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pics = usePics(d?.stock);

  // What is on each pallet: its scanned cartons grouped by product, or the one product the pallet was received as.
  const pallets = useMemo(() => {
    if (!d) return [];
    const byPallet = new Map();
    // A pallet received as whole cartons is worked out as cartons x units a carton. A last carton can be short, so that
    // figure never goes above the count we hold for the product.
    const held = new Map(d.stock.map((s) => [s.sku_id, s.on_hand]));
    const worked = (p) => { const n = p.cartons * p.units_per_carton; const h = held.get(p.sku_id); return h > 0 ? Math.min(n, h) : n; };
    d.cartons.forEach((c) => { if (!byPallet.has(c.pallet_id)) byPallet.set(c.pallet_id, []); byPallet.get(c.pallet_id).push(c); });
    return d.pallets.map((p) => {
      const groups = new Map();
      (byPallet.get(p.id) || []).forEach((c) => {
        const k = c.sku_id || c.item_no || c.item_name || 'x'; const g = groups.get(k) || { key: k, sku_id: c.sku_id, name: c.item_name || 'Not recorded', item_no: c.item_no, cartons: 0, units: 0, known: true };
        g.cartons += 1; if (c.units_per_carton == null) g.known = false; else g.units += Number(c.units_per_carton); groups.set(k, g);
      });
      let items = [...groups.values()].map((g) => ({ ...g, units: g.known ? g.units : null }));
      if (!items.length && (p.sku_id || p.item_no)) items = [{ key: p.id, sku_id: p.sku_id, name: p.item_name || 'Not recorded', item_no: p.item_no, cartons: p.cartons, units: p.units_total ?? (p.cartons && p.units_per_carton ? worked(p) : null) }];
      const cartons = items.reduce((t, i) => t + Number(i.cartons || 0), 0) || p.cartons || 0;
      const units = items.length && items.every((i) => i.units != null) ? items.reduce((t, i) => t + i.units, 0) : null;
      return { ...p, items, cartonCount: cartons, unitCount: units, title: items.length === 1 ? items[0].name : items.length > 1 ? `${items.length} products` : p.reference || p.item_name || 'Not recorded' };
    });
  }, [d]);
  // Units of each product that the pallet records account for; whatever is left of the count is shown as not on a pallet.
  const onPallets = useMemo(() => { const m = new Map(); pallets.forEach((p) => p.items.forEach((i) => { if (i.sku_id) m.set(i.sku_id, (m.get(i.sku_id) || 0) + Number(i.units || 0)); })); return m; }, [pallets]);
  const loose = useMemo(() => (d?.stock || []).map((s) => ({ ...s, rest: s.on_hand - (onPallets.get(s.sku_id) || 0) })).filter((s) => s.rest > 0), [d, onPallets]);
  const { products, packaging } = useMemo(() => splitStock(d?.stock), [d]);
  const t = useMemo(() => stockTotals(products), [products]);
  const packUnits = packaging.reduce((n, s) => n + Math.max(0, s.on_hand), 0);
  const packIds = useMemo(() => new Set(packaging.map((s) => s.sku_id)), [packaging]);
  const looseProducts = loose.filter((s) => !isPackaging(s)); const loosePack = loose.filter(isPackaging);

  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  if (!d) return <div className="card"><div className="empty">Loading…</div></div>;
  const picked = pallets.find((p) => p.id === sel) || pallets[0] || null;
  const say = (m) => setMsg(m);

  return (
    <>
      <div className="cv-head">
        <div><h1>Warehouse<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(pallets.length)}</b><small>Pallets</small></div>
          <div><b>{num(t.units)}</b><small>Units on hand</small></div>
          <div><b>{num(t.inStock)}</b><small>Products in stock</small></div>
          {packaging.length > 0 && <div><b>{num(packUnits)}</b><small>Packaging on hand</small></div>}
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}

      <div className="card">
        <div className="cardhead"><h3>Your pallets</h3></div>
        {pallets.length === 0 ? <div className="empty">No pallets received yet.</div> : (
          <div className="cv-floor">{pallets.map((p) => { const st = pill(p); return (
            <button key={p.id} className="cv-pallet" aria-pressed={picked?.id === p.id} onClick={() => setSel(p.id)}>
              <PalletArt cartons={p.cartonCount} />
              <span className="code">{p.psku}</span>
              <span className="name">{p.title}</span>
              <span className="cnt">{p.unitCount != null ? <><b>{num(p.unitCount)}</b> units</> : p.cartonCount ? <><b>{num(p.cartonCount)}</b> cartons</> : 'Not counted yet'}</span>
              <span className={`statuspill ${st[1]}`}>{st[0]}</span>
            </button>); })}
          </div>)}
      </div>

      {loose.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="cardhead"><h3>In the warehouse, not on a pallet in our records</h3></div>
          {looseProducts.length > 0 && (
            <div className="cv-chiprow wrap">{looseProducts.map((s) => (
              <div key={s.sku_id} className="cv-chip"><Pic src={pics[s.sku_id]} small /><span>{s.name}</span><b>{num(s.rest)}{unitWord(s) === 'cartons' && <small>cartons</small>}</b></div>))}
            </div>)}
          {loosePack.length > 0 && (
            <div className={looseProducts.length ? 'cv-pack' : undefined}>
              <div className="cv-packhead"><b>Packaging</b><small>Not counted in units on hand</small></div>
              <div className="cv-chiprow wrap">{loosePack.map((s) => (
                <div key={s.sku_id} className="cv-chip"><Pic src={pics[s.sku_id]} small /><span>{s.name}</span><b>{num(s.rest)}</b></div>))}
              </div>
            </div>)}
        </div>)}

      {picked && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="cardhead"><h3>On pallet {picked.psku}</h3><span className={`statuspill ${pill(picked)[1]}`}>{pill(picked)[0]}</span></div>
          <div className="cv-facts flush">
            <div><b>{picked.cartonCount ? num(picked.cartonCount) : '—'}</b><small>Cartons</small></div>
            <div><b>{picked.unitCount != null ? num(picked.unitCount) : '—'}</b><small>Units</small></div>
            <div><b>{dayLong(picked.received_at) || '—'}</b><small>Received</small></div>
            <div><b>{dayLong(picked.stored_at) || '—'}</b><small>Put away</small></div>
          </div>
          {picked.items.length === 0 ? <div className="empty">{picked.reference || picked.item_name ? `${picked.reference || picked.item_name}. The products on it have not been counted yet.` : 'The products on this pallet have not been counted yet.'}</div> : (
            <div className="tablewrap"><table className="ordertable cv-table">
              <thead><tr><th /><th>Product</th><th>Item #</th><th className="n">Cartons</th><th className="n">Units</th></tr></thead>
              <tbody>{picked.items.map((i) => (
                <tr key={i.key}><td className="cv-thumb"><Pic src={pics[i.sku_id]} small /></td><td><b>{i.name}</b>{packIds.has(i.sku_id) && <span className="sm"> · Packaging</span>}</td><td className="sm">{i.item_no || ''}</td><td className="n">{i.cartons ? num(i.cartons) : '—'}</td><td className="n"><b>{i.units != null ? num(i.units) : '—'}</b></td></tr>))}</tbody>
            </table></div>)}
        </div>)}

      <div className="card" style={{ marginTop: 16 }}>
        <div className="cardhead"><h3>Send orders from your own program</h3><button className="cv-link" onClick={() => setShowConn((v) => !v)}>{showConn ? 'Hide' : 'Show'}</button></div>
        {showConn && <Connection me={me} conn={d.conn} reload={load} say={say} />}
      </div>
    </>
  );
}
