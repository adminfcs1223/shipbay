// Admin, Billing (Derek, 2026-12-22): where each client's billing stands in ShipHero right now. Reads only.
//   not billed yet = charges logged for the client that are on no bill; bills = what ShipHero has billed, with each bill's fee totals.
// ShipHero works out a rate card's own order and storage fees when a bill is made there, so they are not in "not billed yet".
type Sh = (q: string, v?: Record<string, unknown>) => Promise<any>;
export async function billingBoard(sh: Sh, clients: { id: string; name: string; org_id: string | null }[]) {
  const cards = ((await sh(`query { billing_profiles { data(first: 50) { edges { node { id legacy_id name customers { account_id } rate_counts { category active } } } } } }`)).billing_profiles.data.edges as any[]).map((e) => e.node);
  const out = [];
  for (const c of clients) { // one client at a time: these reads share ShipHero's credits with the scanners on the floor
    const charges: any[] = []; let after: string | null = null; let more = false;
    for (let page = 0; page < 10; page++) {
      const d = await sh(`query($c: String, $a: String) { ad_hoc_charges(customer_account_id: $c) { data(first: 100, after: $a) { pageInfo { hasNextPage endCursor } edges { node { id name description occurred_at unit_amount rate amount bill_id } } } } }`, { c: c.id, a: after });
      charges.push(...d.ad_hoc_charges.data.edges.map((e: any) => e.node)); more = d.ad_hoc_charges.data.pageInfo.hasNextPage; if (!more) break; after = d.ad_hoc_charges.data.pageInfo.endCursor;
    }
    const b = await sh(`query($c: String) { bills(customer_account_id: $c) { data(first: 24, sort: "-created_at") { pageInfo { hasNextPage } edges { node { id legacy_id status created_at due_date amount out_of_date billing_period { start end } totals(first: 15) { edges { node { category amount } } } } } } } }`, { c: c.id });
    const card = cards.find((p) => (p.customers || []).some((x: any) => x.account_id === c.id));
    out.push({ org_id: c.org_id, account: c.id, name: c.name, more_charges: more, more_bills: b.bills.data.pageInfo.hasNextPage,
      rate_card: card ? { name: card.name, page_id: card.legacy_id, fees: (card.rate_counts || []).reduce((t: number, r: any) => t + (r.active || 0), 0) } : null,
      charges: charges.map((x) => ({ id: x.id, name: x.name, description: x.description, date: String(x.occurred_at || '').slice(0, 10), units: Number(x.unit_amount), rate: x.rate == null ? null : Number(x.rate), amount: x.amount == null ? null : Number(x.amount), bill_id: x.bill_id })),
      bills: b.bills.data.edges.map((e: any) => ({ id: e.node.id, page_id: e.node.legacy_id, status: e.node.status, created_at: e.node.created_at, due_date: e.node.due_date, amount: Number(e.node.amount || 0), out_of_date: !!e.node.out_of_date, from: e.node.billing_period?.start || null, to: e.node.billing_period?.end || null,
        totals: (e.node.totals?.edges || []).map((t: any) => ({ category: t.node.category, amount: Number(t.node.amount || 0) })).filter((t: any) => t.amount) })) });
  }
  return out;
}
