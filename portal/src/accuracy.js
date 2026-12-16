// Accuracy for one brand: does what ShipBay reports for each product add up to what was delivered to us?
//
//   expected   units on the supplier's packing slips: the lines of every delivery that was not cancelled
//   delivered  units on deliveries marked delivered: the count made at the dock where one was recorded, the slip count where not
//   reported   what ShipBay accounts for: shipped on orders + sent on transfers + on hand now
//   accuracy   1 - (units off / units delivered), never under 0, where units off is the sum of |reported - delivered|
//
// A product with nothing delivered on a slip has nothing to be checked against, so it stays out of the figure and is listed
// apart. Units shipped on an order line that names no product (a drop counted in boxes) cannot be put on one product, so they
// are checked together with the products whose own reported count falls short of what was delivered.
// Pure: no reads here. `useAccuracy` in clientKit.jsx loads the rows.

const n = (v) => Number(v) || 0;
const DELIVERED = ['received', 'discrepancy'];
const counted = (l) => (l.posted || n(l.qty_received) > 0 ? n(l.qty_received) : n(l.qty_expected));

// While this is true the client pages show no accuracy figure: the dashboard tile reads --- and the Accuracy tab shows
// the audit notice (Derek, 2026-12-16). Set it to false to bring the worked figures back.
export const ACCURACY_AUDIT = true;

export function accuracy({ stock = [], deliveries = [], orders = [] } = {}) {
  const by = new Map();
  const row = (id, seed = {}) => {
    if (!by.has(id)) by.set(id, { sku_id: id, sku: seed.sku || '', name: seed.name || seed.sku || 'A product', kind: seed.kind || 'product', expected: 0, delivered: 0, shipped: 0, transferred: 0, onHand: 0 });
    return by.get(id);
  };
  stock.forEach((s) => { row(s.sku_id, s).onHand = Math.max(0, n(s.on_hand)); });

  deliveries.forEach((d) => {
    if (d.status === 'cancelled') return;
    (d.inbound_lines || []).forEach((l) => {
      if (!l.sku_id) return;
      const r = row(l.sku_id);
      r.expected += n(l.qty_expected);
      if (DELIVERED.includes(d.status)) r.delivered += counted(l);
    });
  });

  const unsplit = [];
  orders.forEach((o) => {
    if (o.status !== 'shipped') return;
    const transfer = o.source === 'transfer';
    (o.order_lines || []).forEach((l) => {
      const q = n(l.qty); if (!q) return;
      if (!l.sku_id) { unsplit.push({ name: l.name || o.order_number || 'An order', order: o.order_number || '', qty: q, transfer }); return; }
      const r = row(l.sku_id, l);
      if (transfer) r.transferred += q; else r.shipped += q;
    });
  });

  const rows = [...by.values()].map((r) => { const reported = r.shipped + r.transferred + r.onHand; return { ...r, reported, diff: reported - r.delivered }; });
  const checked = rows.filter((r) => r.delivered > 0).sort((a, b) => b.delivered - a.delivered || String(a.name).localeCompare(String(b.name)));
  const left = rows.filter((r) => r.delivered <= 0 && (r.reported > 0 || r.expected > 0)).sort((a, b) => b.reported - a.reported || String(a.name).localeCompare(String(b.name)));

  const loose = unsplit.reduce((t, u) => t + u.qty, 0);
  let pool = null;
  if (loose > 0) {
    const short = checked.filter((r) => r.reported < r.delivered);
    const delivered = short.reduce((t, r) => t + r.delivered, 0);
    const reported = short.reduce((t, r) => t + r.reported, 0) + loose;
    pool = { rows: short, unsplit, loose, delivered, reported, diff: reported - delivered, match: match(delivered, reported - delivered) };
  }
  const inPool = new Set((pool?.rows || []).map((r) => r.sku_id));
  const single = checked.filter((r) => !inPool.has(r.sku_id)).map((r) => ({ ...r, match: match(r.delivered, r.diff) }));

  const delivered = checked.reduce((t, r) => t + r.delivered, 0);
  const off = single.reduce((t, r) => t + Math.abs(r.diff), 0) + (pool ? Math.abs(pool.diff) : 0);
  return {
    accuracy: match(delivered, off),
    expected: rows.reduce((t, r) => t + r.expected, 0),
    delivered,
    reported: checked.reduce((t, r) => t + r.reported, 0) + loose,
    off,
    single, pool, left,
  };
}

// Share that matches, 0 to 1. Null when nothing was delivered, because there is nothing to check against.
function match(delivered, diff) { return delivered > 0 ? Math.max(0, 1 - Math.abs(diff) / delivered) : null; }

// "94.1%". Never rounds a miss up to 100%, and never shows a figure where there is none.
export function pct(a) {
  if (a == null) return '—';
  if (a >= 1) return '100%';
  const v = Math.min(99.9, Math.round(a * 1000) / 10);
  return `${v.toFixed(1)}%`;
}
