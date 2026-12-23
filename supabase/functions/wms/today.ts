// Home board (Derek, 2026-12-22): what is going on in the warehouse right now, for every live client. Reads only.
//   orders: open orders in ShipHero by ship-by date. A date is a day in the warehouse's time zone, so only the day part is compared.
//   away: orders of a client with no stock in the building (they still ship it themselves). Listed by client, never counted as due or late.
//   packed: labels printed in ShipHero today (never ones shipped elsewhere) plus boxes logged as packed in the WMS today.
type Sh = (q: string, v?: Record<string, unknown>) => Promise<any>;
type Client = { id: string; name: string; org_id: string | null };
const WAREHOUSE = 'V2FyZWhvdXNlOjE1MTM3OQ==';
const TZ = 'America/New_York';
export const dayIn = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export function midnight(day: string): string { // the start of that day in New York, as UTC
  for (const h of [4, 5]) { const t = new Date(`${day}T0${h}:00:00Z`); if (dayIn(t) === day && dayIn(new Date(t.getTime() - 1000)) !== day) return t.toISOString(); }
  return `${day}T05:00:00.000Z`;
}
const plus = (day: string, n: number) => new Date(new Date(`${day}T12:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);
export async function todayBoard(sh: Sh, admin: any, clients: Client[], now = new Date()) {
  const today = dayIn(now); const from = midnight(today); const ids = clients.map((c) => c.id); const name = (a: string) => clients.find((c) => c.id === a)?.name || '';
  const per = await Promise.all(clients.map(async (c) => {
    const [o, s, p, i] = await Promise.all([
      sh(`query($c: String, $f: ISODateTime) { orders(customer_account_id: $c, order_date_from: $f, fulfillment_status_not_in: ["fulfilled", "canceled"]) { data(first: 100, sort: "required_ship_date") { total_count edges { node { id legacy_id order_number order_date required_ship_date fulfillment_status hold_until_date holds { operator_hold payment_hold fraud_hold address_hold client_hold shipping_method_hold } line_items(first: 10) { edges { node { quantity quantity_pending_fulfillment backorder_quantity } } } } } } } }`, { c: c.id, f: `${plus(today, -180)}T00:00:00` }),
      sh(`query($c: String, $f: ISODateTime) { shipments(customer_account_id: $c, date_from: $f, voided: false) { data(first: 100) { total_count edges { node { shipped_off_shiphero } } } } }`, { c: c.id, f: from }),
      sh(`query($c: String) { purchase_orders(customer_account_id: $c, fulfillment_status: "pending") { data(first: 20) { edges { node { id po_number line_items(first: 30) { edges { node { quantity quantity_received } } } } } } } }`, { c: c.id }),
      sh(`query($c: String, $w: String) { item_locations(customer_account_id: $c, warehouse_id: $w, has_inventory: true) { data(first: 100) { edges { node { sku quantity location { name } } } } } }`, { c: c.id, w: WAREHOUSE })]);
    const prep = i.item_locations.data.edges.map((e: any) => e.node).filter((n: any) => n.quantity > 0 && /^prep station \d+$/i.test(n.location?.name || '')).map((n: any) => ({ station: n.location.name, sku: n.sku, qty: n.quantity, client: c.name, org_id: c.org_id }));
    const here = i.item_locations.data.edges.length > 0;
    const orders = o.orders.data.edges.map((e: any) => e.node).map((n: any) => {
      const lines = n.line_items.edges.map((e: any) => e.node); const due = n.required_ship_date ? String(n.required_ship_date).slice(0, 10) : null;
      const held = Object.values(n.holds || {}).some(Boolean) || (n.hold_until_date && String(n.hold_until_date).slice(0, 10) > today);
      const units = lines.reduce((t: number, l: any) => t + (l.quantity_pending_fulfillment || 0), 0); const short = lines.some((l: any) => l.backorder_quantity > 0);
      return { id: n.id, page_id: n.legacy_id, number: n.order_number, client: c.name, org_id: c.org_id, due, units, state: held ? 'hold' : short ? 'stock' : 'ready', when: !due ? 'later' : due < today ? 'late' : due === today ? 'today' : due === plus(today, 1) ? 'tomorrow' : 'later' };
    });
    const ships = s.shipments.data.edges.filter((e: any) => !e.node.shipped_off_shiphero).length;
    const pos = p.purchase_orders.data.edges.map((e: any) => e.node).map((n: any) => { const l = n.line_items.edges.map((e: any) => e.node); return { id: n.id, number: n.po_number, client: c.name, expected: l.reduce((t: number, x: any) => t + (x.quantity || 0), 0), received: l.reduce((t: number, x: any) => t + (x.quantity_received || 0), 0) }; });
    return { orders: here ? orders : [], total: here ? o.orders.data.total_count as number : 0, away: here ? null : { client: c.name, orders: o.orders.data.total_count as number }, labels: ships, pos, prep };
  }));
  const [{ data: log }, { data: recent }] = await Promise.all([
    admin.from('wms_log').select('action, qty').in('account', ids).eq('status', 'done').is('undone_at', null).gte('at', from).limit(5000),
    admin.from('wms_log').select('id, at, user_name, account, action, sku, qty, location, ref').in('account', ids).eq('status', 'done').is('undone_at', null).in('action', ['receive', 'scan_out', 'put_back', 'move', 'pack', 'po_close']).order('id', { ascending: false }).limit(8)]);
  const did = (a: string) => (log || []).filter((l: any) => l.action === a); const units = (a: string) => did(a).reduce((t: number, l: any) => t + (l.qty || 0), 0);
  const orders = per.flatMap((x) => x.orders); const n = (f: (o: any) => boolean) => orders.filter(f).length;
  const rank: Record<string, number> = { late: 0, today: 1, tomorrow: 2, later: 3 };
  const prep = per.flatMap((x) => x.prep); // cartons standing at a prep station, not scanned out yet
  if (prep.length) { const { data: nm } = await admin.from('shiphero_inventory').select('org_id, sku, name').in('sku', prep.map((p) => p.sku)); for (const p of prep) p.name = (nm || []).find((x: any) => x.org_id === p.org_id && x.sku === p.sku)?.name || p.sku; }
  return { ok: true, prep, at: now.toISOString(), day: today,
    due: { late: n((o) => o.when === 'late'), today: n((o) => o.when === 'today'), tomorrow: n((o) => o.when === 'tomorrow'), later: n((o) => o.when === 'later') },
    state: { ready: n((o) => o.state === 'ready'), stock: n((o) => o.state === 'stock'), hold: n((o) => o.state === 'hold') },
    open: per.reduce((t, x) => t + x.total, 0), packed: { labels: per.reduce((t, x) => t + x.labels, 0), boxes: units('pack') },
    received: { scans: did('receive').length, units: units('receive') }, used: { scans: did('scan_out').length, units: units('scan_out') },
    orders: orders.sort((a, b) => rank[a.when] - rank[b.when] || String(a.due || '9').localeCompare(String(b.due || '9'))).slice(0, 60),
    away: per.map((x) => x.away).filter((x) => x && x.orders > 0),
    pos: per.flatMap((x) => x.pos).filter((p) => p.expected > 0), recent: (recent || []).map((l: any) => ({ ...l, client: name(l.account) })) };
}
