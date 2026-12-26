// Shared pieces for the client pages that are being reviewed in "View as client" (dashboard, Orders, Products, Warehouse,
// Freight). A real client login keeps the earlier pages until these are switched on for it (see `reviewed` in App.jsx).
import { useEffect, useState } from 'react';
import { supabase } from './lib';
import { accuracy } from './accuracy';

export const num = (n) => Number(n || 0).toLocaleString('en-US');
export const day = (d) => (d ? new Date(String(d).length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
export const dayLong = (d) => (d ? new Date(String(d).length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '');

const svg = (d) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
export const Glyph = {
  box: svg(<><path d="M21 8l-9-5-9 5v8l9 5 9-5z" /><path d="M3 8l9 5 9-5" /><path d="M12 13v8" /></>),
  check: svg(<path d="M5 12.5l4.5 4.5L19 7.5" />),
  truck: svg(<><path d="M2 6h11v10H2z" /><path d="M13 9h4l4 4v3h-8" /><circle cx="6.5" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></>),
};

/* ---------- Stock ---------- */
// A product counted in cartons says so in its name, e.g. "VM Tattoos (cartons)".
export const unitWord = (s) => (/\(cartons?\)/i.test(s?.name || '') ? 'cartons' : 'units');
export const lowAt = (s) => (s?.low_stock_threshold == null ? 5 : Number(s.low_stock_threshold));
export const stockState = (s) => (Number(s.on_hand || 0) <= 0 ? 'out' : Number(s.on_hand) <= lowAt(s) ? 'low' : 'in');
// inventory_levels rows joined to the product's own row (picture, units per case, product or packaging), in stock first.
export const joinStock = (levels, skus) => {
  const by = new Map((skus || []).map((s) => [s.id, s]));
  // kits (e.g. Vol 135 complete) hold no stock of their own: their parts are counted, so they're left out of stock lists
  return (levels || []).filter((l) => l.active !== false && !by.get(l.sku_id)?.is_kit).map((l) => ({ ...l, id: l.sku_id, image_url: by.get(l.sku_id)?.image_url || null, units_per_case: by.get(l.sku_id)?.units_per_case || null, kind: by.get(l.sku_id)?.kind || 'product', on_hand: Number(l.on_hand || 0), reserved: Number(l.reserved || 0) }))
    .sort((a, b) => (b.on_hand > 0) - (a.on_hand > 0) || b.on_hand - a.on_hand || String(a.name).localeCompare(String(b.name)));
};
// Packaging (shipping boxes and the like) is held for the brand but is not something it sells, so it is kept out of the unit totals.
export const isPackaging = (s) => s.kind === 'packaging';
export const splitStock = (stock) => ({ products: (stock || []).filter((s) => !isPackaging(s)), packaging: (stock || []).filter(isPackaging) });
export const stockTotals = (stock) => ({
  units: stock.reduce((t, s) => t + Math.max(0, s.on_hand), 0), reserved: stock.reduce((t, s) => t + s.reserved, 0),
  inStock: stock.filter((s) => s.on_hand > 0).length, low: stock.filter((s) => stockState(s) === 'low').length, out: stock.filter((s) => stockState(s) === 'out').length,
});

/* ---------- Product pictures ---------- */
// skus.image_url holds either a full web address or a path in the private product-photos bucket (<brand id>/<file>).
export const PHOTO_BUCKET = 'product-photos';
export function usePics(rows) {
  const [pics, setPics] = useState({});
  const key = (rows || []).filter((r) => r.image_url).map((r) => `${r.id}:${r.image_url}`).join('|');
  useEffect(() => {
    let live = true; const want = (rows || []).filter((r) => r.image_url);
    Promise.all(want.map(async (r) => {
      if (/^https?:\/\//.test(r.image_url)) return [r.id, r.image_url];
      const { data } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(r.image_url, 3600);
      return [r.id, data?.signedUrl || null];
    })).then((pairs) => { if (live) setPics(Object.fromEntries(pairs.filter((p) => p[1]))); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return pics;
}
export const Pic = ({ src, small }) => (
  <div className={`cv-pic${small ? ' small' : ''}`}>{src ? <img src={src} alt="" loading="lazy" /> : <div className="cv-ph">{Glyph.box}{!small && <span>No photo yet</span>}</div>}</div>
);

/* ---------- Orders ---------- */
export const ORDER_STEPS = ['Received', 'Picked', 'Packed', 'Shipped'];
const DONE = { new: 1, on_hold: 1, backordered: 1, picked: 2, packed: 3, shipped: 4 };
// Part of the order is packed (boxes logged in the WMS under Pack; order_lines.qty_verified).
export const partPacked = (o) => (['new', 'picked'].includes(o.status) && Number(o.units_verified) > 0 && Number(o.units_verified) < Number(o.units) ? Number(o.units_verified) : 0);
export const orderDone = (o) => (partPacked(o) ? 2 : DONE[o.status] || 0);
// A drop or a transfer shows the day it is due to leave, not how much of it is packed (Derek, 2026-12-26). The day is the
// order's ship_by; once that day has passed the order goes back to its plain status.
const isDrop = (o) => /\bDROP\b/i.test(o?.order_number || '');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
export const estShip = (o) => ((isDrop(o) || isTransfer(o)) && isOpen(o) && o.ship_by && o.ship_by >= today() ? o.ship_by : null);
export const orderPill = (o) => (estShip(o) ? [`Est. ship ${dayLong(estShip(o))}`, 'ok'] : partPacked(o) ? ['Packing', 'warn'] : { shipped: ['Shipped', 'ok'], packed: ['Packed', 'ok'], picked: ['Picked, ready to pack', 'warn'], new: ['Waiting to be picked', 'muted'], on_hold: ['On hold', 'warn'], backordered: ['Backordered', 'bad'], cancelled: ['Cancelled', 'muted'] }[o.status] || [o.status, 'muted']);
export const orderUnits = (o) => Number(o.units ?? o.total_units ?? 0);
export const isOpen = (o) => ['new', 'picked', 'packed'].includes(o.status);
// A drop's order number is a warehouse code (VM136-DROP-VIP). The brand reads its plain name; the code is shown when the order is open.
export const orderTitle = (o) => {
  const m = /^VM(\d+)-DROP-(STD|VIP)(-OUTSIDE)?$/i.exec(o?.order_number || '');
  return m ? `Vol. ${m[1]} ${m[2].toUpperCase() === 'VIP' ? 'VIP' : 'Standard'} drop${m[3] ? ', vinyl outside jacket' : ''}` : o?.order_number;
};
export const orderKind = (o) => (isTransfer(o) ? 'Transfer' : isDrop(o) ? 'Drop' : o.source === 'bulk' ? 'Bulk order' : o.marketplace || (o.channel === 'veeqo' ? 'Veeqo' : o.channel === 'manual' ? 'Manual order' : 'Online order'));
// One line in a list of orders: name, how far along it is, units and status.
export function OrderRow({ o, s, onClick }) {
  const p = isTransfer(o) ? transferPill(o, s) : orderPill(o); const shipped = o.status === 'shipped'; const at = s?.delivered_at || o.shipped_at;
  return (
    <button className={`cv-orow${shipped ? ' is-shipped' : ''}`} onClick={onClick}>
      <span className="who"><b title={orderTitle(o)}>{orderTitle(o)}</b><small>{orderKind(o)} · {shipped && at ? `${s?.delivered_at ? 'Delivered' : 'Shipped'} ${day(at)}` : `Came in ${day(o.placed_at)}`}</small></span>
      <Steps done={orderDone(o)} mini />
      <span className="u"><b>{num(orderUnits(o))}</b><small>{orderUnits(o) === 1 ? 'unit' : 'units'}</small></span>
      <span className="st"><span className={`statuspill ${p[1]}`}>{p[0]}</span></span>
    </button>);
}
export function Steps({ done, mini }) {
  return (
    <ol className={`cv-steps${mini ? ' mini' : ''}`} aria-label={`${ORDER_STEPS[Math.max(0, done - 1)]}`}>
      {ORDER_STEPS.map((label, i) => (
        <li key={label} className={i < done ? 'done' : i === done ? 'now' : ''} style={{ '--i': i }}><i>{i < done && !mini ? Glyph.check : null}</i>{!mini && <span>{label}</span>}</li>
      ))}
    </ol>
  );
}

/* ---------- Transfers and the ShipBay team ---------- */
// A transfer is stock sent on to another warehouse by freight. It is kept as an order (source 'transfer') so it sits with
// the brand's other orders, but it is not a customer shipment and stays out of the shipped totals.
export const isTransfer = (o) => o?.source === 'transfer';
export const transferPill = (o, s) => (s?.delivered_at ? ['Delivered', 'ok'] : o.status === 'shipped' ? ['On its way', 'warn'] : orderPill(o));
// The freight row behind each transfer (carrier, tracking, when it left and when it was delivered), keyed by order id.
export function useDeliveries(org, orders) {
  const ids = (orders || []).filter(isTransfer).map((o) => o.id).join(',');
  const [m, setM] = useState({});
  useEffect(() => {
    if (!org || !ids) { setM({}); return undefined; }
    let on = true;
    supabase.from('shipments').select('order_id, carrier, tracking, shipped_at, delivered_at').eq('org_id', org).in('order_id', ids.split(','))
      .then(({ data }) => { if (on) setM(Object.fromEntries((data || []).map((s) => [s.order_id, s]))); });
    return () => { on = false; };
  }, [org, ids]);
  return m;
}
// The ShipBay people on an account: one row a person, with every role that person holds.
export const teamRows = (org) => {
  const rows = [];
  [[org?.sales_rep, 'Sales and onboarding'], [org?.ops_manager, 'Account operations manager'], [org?.warehouse_manager, 'Warehouse manager']].forEach(([name, role]) => {
    const n = (name || '').trim(); if (!n) return;
    const hit = rows.find((r) => r.name.toLowerCase() === n.toLowerCase());
    if (hit) hit.roles.push(role); else rows.push({ name: n, roles: [role] });
  });
  return rows;
};

/* ---------- Dialog ---------- */
export function Modal({ onClose, wide, children }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return <div className="overlay" onClick={onClose}><div className={`modal cv-modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>{children}</div></div>;
}

// A number that counts up once when it first shows (skipped when the person has asked for less motion).
export function CountUp({ to }) {
  const [n, setN] = useState(to);
  useEffect(() => {
    if (!to || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setN(to); return undefined; }
    let raf; const t0 = performance.now(); const ms = 1100;
    const tick = (t) => { const p = Math.min(1, (t - t0) / ms); setN(Math.round(to * (1 - (1 - p) ** 3))); if (p < 1) raf = requestAnimationFrame(tick); };
    setN(0); raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{num(n)}</>;
}

/* ---------- Accuracy ---------- */
// Loads what the accuracy figure is worked out from (see accuracy.js): stock on hand, every delivery with its slip lines and
// every shipped order with its lines. Lines ride along with their parent row, which is also what View as client lets through.
const PAGE = 1000;
async function allRows(build) {
  const out = [];
  for (let i = 0; i < 20; i += 1) {
    const { data, error } = await build().range(i * PAGE, i * PAGE + PAGE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if ((data || []).length < PAGE) return { rows: out, capped: false };
  }
  return { rows: out, capped: true };
}
export function useAccuracy(org) {
  const [a, setA] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => {
    if (!org) return undefined;
    let on = true;
    (async () => {
      try {
        const [lv, sk, inb, ord] = await Promise.all([
          supabase.from('inventory_levels').select('sku_id, sku, name, on_hand, active').eq('org_id', org),
          supabase.from('skus').select('id, kind').eq('org_id', org),
          allRows(() => supabase.from('inbound_shipments').select('id, status, inbound_lines(sku_id, qty_expected, qty_received, posted)').eq('org_id', org).order('id')),
          allRows(() => supabase.from('orders').select('id, order_number, source, status, order_lines(sku_id, sku, name, qty)').eq('org_id', org).eq('status', 'shipped').order('id')),
        ]);
        if (lv.error || sk.error) throw (lv.error || sk.error);
        const res = accuracy({ stock: joinStock(lv.data, sk.data), deliveries: inb.rows, orders: ord.rows });
        if (on) { setA({ ...res, capped: inb.capped || ord.capped }); setErr(null); }
      } catch (e) { if (on) { setA(null); setErr(e.message || 'Could not load the counts.'); } }
    })();
    return () => { on = false; };
  }, [org]);
  return { a, err };
}
