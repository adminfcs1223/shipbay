// Shared pieces for the ShipBay admin side of the client pages: the deliveries a client sent in that wait for ShipBay to
// confirm, and the two things ShipBay does with one (confirm it onto the warehouse schedule, or decline it).
import { useCallback, useEffect, useState } from 'react';
import { supabase } from './lib';
import { num, dayLong, lowAt } from './clientKit';

export const isWaiting = (r) => !r.approved_at && ['expected', 'in_transit'].includes(r.status);
export const many = (n, word) => `${num(n)} ${word}${Number(n) === 1 ? '' : 's'}`;

// Both only touch a delivery that is still waiting, so a second tap or a second admin cannot confirm or decline it twice.
// A delivery still open with some of it already counted in: part of it has arrived.
export const partlyIn = (r) => ['expected', 'in_transit'].includes(r.status) && (r.inbound_lines || []).some((l) => Number(l.qty_received) > 0);

// In the building, not counted yet (delivered_at is set by staff). Shown until receiving starts putting it into stock.
export const awaiting = (r) => ['expected', 'in_transit'].includes(r.status) && !!r.delivered_at && !partlyIn(r);
export const AWAITING = ['Delivered, awaiting receival', 'navy'];

export const confirmDelivery = (me, id) => supabase.from('inbound_shipments')
  .update({ approved_at: new Date().toISOString(), approved_by: me.id, approved_by_name: me.full_name || me.email })
  .eq('id', id).is('approved_at', null).in('status', ['expected', 'in_transit']).select('id');
export const declineDelivery = (id) => supabase.from('inbound_shipments')
  .update({ status: 'cancelled' }).eq('id', id).is('approved_at', null).in('status', ['expected', 'in_transit']).select('id');

// The columns the confirm list reads, with what is on the delivery.
export const WAITING_COLS = 'id, org_id, reference, status, carrier, tracking, expected_at, pallets, cartons, notes, created_at, created_by, approved_at, inbound_lines(qty_expected, skus(sku, name))';

const sizeOf = (r) => [r.pallets && many(r.pallets, 'pallet'), r.cartons && many(r.cartons, 'carton')].filter(Boolean).join(' · ');
const linesOf = (r) => (r.inbound_lines || []).filter((l) => l.skus).map((l) => `${num(l.qty_expected)} × ${l.skus.name || l.skus.sku}`);

// rows: waiting deliveries. names: { org id: client name } when the list covers more than one client. who: { profile id: name }.
export function ToConfirm({ me, rows, names, who, onOpen, onChange }) {
  const [busy, setBusy] = useState(null); const [ask, setAsk] = useState(null); const [err, setErr] = useState(null);
  const act = async (r, confirm) => {
    if (busy) return;
    setBusy(r.id); setErr(null);
    const { data, error } = await (confirm ? confirmDelivery(me, r.id) : declineDelivery(r.id));
    setBusy(null); setAsk(null);
    if (error) return setErr(error.message);
    if (!data?.length) setErr('That delivery was already confirmed or declined. The list is up to date now.');
    onChange?.(confirm ? `Confirmed ${r.reference || 'the delivery'}. It is on the warehouse schedule.` : `Declined ${r.reference || 'the delivery'}.`, !!data?.length);
  };
  if (!rows.length) return <div className="empty">Nothing is waiting to be confirmed.</div>;
  return (
    <>
      {err && <div className="msg err" style={{ margin: '12px 20px 0' }}>{err}</div>}
      <div className="ad-confirm">
        {rows.map((r) => { const lines = linesOf(r); return (
          <div className="ad-crow" key={r.id}>
            <div className="who">
              {names && (onOpen ? <button className="cv-link" onClick={() => onOpen(r.org_id)}>{names[r.org_id] || 'Client'}</button> : <small>{names[r.org_id] || 'Client'}</small>)}
              <b>{r.reference || 'Delivery'}</b>
              <small>{[`Arrives ${dayLong(r.expected_at) || 'on a day not given'}`, sizeOf(r), [r.carrier, r.tracking].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}</small>
              {lines.length > 0 && <small>{lines.slice(0, 4).join(', ')}{lines.length > 4 ? `, and ${lines.length - 4} more` : ''}</small>}
              {r.notes && <small>Note: {r.notes}</small>}
              <small>Sent {dayLong(r.created_at)}{who?.[r.created_by] ? ` by ${who[r.created_by]}` : ''}</small>
            </div>
            <div className="act">
              {ask === r.id
                ? <><span>Decline it?</span><button className="btn-sm" disabled={busy === r.id} onClick={() => act(r, false)}>{busy === r.id ? 'Declining…' : 'Yes, decline'}</button><button className="btn-sm" onClick={() => setAsk(null)}>Keep</button></>
                : <><button className="btn-sm primary" disabled={busy === r.id} onClick={() => act(r, true)}>{busy === r.id ? 'Confirming…' : 'Confirm'}</button><button className="btn-sm" disabled={busy === r.id} onClick={() => setAsk(r.id)}>Decline</button></>}
            </div>
          </div>); })}
      </div>
    </>
  );
}

// Reads past the 1,000 rows one request returns.
async function allRows(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) return { data: out, error };
    out.push(...(data || [])); if (!data || data.length < 1000) break;
  }
  return { data: out, error: null };
}

// Everything the admin Home and Clients pages count, across every client that has not left, read from the same rows the
// client pages and the warehouse floor work on. One load feeds both pages so their numbers always agree.
// A sales rep's board (Derek, 2026-12-21) covers only the brands that came from their own deals.
// A rep's clients: the ones they quoted, plus any client assigned to them in Client settings (orgs.sales_rep_id).
export async function repOrgIds(rep) {
  const [{ data }, { data: mine }] = await Promise.all([
    supabase.from('quotes').select('org_id, created_by, inputs').not('org_id', 'is', null),
    supabase.from('orgs').select('id').eq('sales_rep_id', rep.id),
  ]);
  const ids = new Set((data || []).filter((q) => q.created_by === rep.id || (rep.full_name && q.inputs?.deal_submitted_by === rep.full_name)).map((q) => q.org_id));
  (mine || []).forEach((o) => ids.add(o.id));
  return ids;
}
export const isRepOf = (rep, q) => q.created_by === rep.id || (!!rep.full_name && q.inputs?.deal_submitted_by === rep.full_name);
export function useAdminBoard(rep = null) {
  const [b, setB] = useState(null); const [err, setErr] = useState(null);
  const load = useCallback(async () => {
    const [o, w, inb, docs, lists, ord, lv, sk, pr, pf] = await Promise.all([
      supabase.from('orgs').select('id, name, status, client_portal_v2').neq('status', 'churned').order('name'),
      supabase.from('inbound_shipments').select(WAITING_COLS).is('approved_at', null).in('status', ['expected', 'in_transit']).order('expected_at').limit(200),
      supabase.from('inbound_shipments').select('id, org_id, reference, status, expected_at, pallets, cartons, approved_at, delivered_at, created_at, created_by, inbound_lines(qty_received)').order('created_at', { ascending: false }).limit(40),
      supabase.from('documents').select('id, org_id, kind, title, status, for_signature, uploaded_by, created_at').order('created_at', { ascending: false }).limit(80),
      supabase.from('inventory_lists').select('*').neq('status', 'replaced').order('submitted_at', { ascending: false }).limit(40),
      allRows(() => supabase.from('v_orders_queue').select('id, org_id, status, source').in('status', ['new', 'picked', 'packed', 'on_hold', 'backordered']).order('id')),
      allRows(() => supabase.from('inventory_levels').select('sku_id, org_id, on_hand, active, low_stock_threshold').order('sku_id')),
      allRows(() => supabase.from('skus').select('id, kind').eq('kind', 'packaging').order('id')),
      supabase.from('wms_pick_problems').select('id, org_id').is('resolved_at', null).limit(500),
      supabase.from('profiles').select('id, org_id, role, full_name, email'),
    ]);
    const e = o.error || w.error || inb.error || docs.error || lists.error || ord.error || lv.error;
    setErr(e ? e.message : null);
    const repOrgs = rep ? await repOrgIds(rep) : null;
    const orgs = (o.data || []).filter((x) => !repOrgs || repOrgs.has(x.id)); const live = new Set(orgs.map((x) => x.id));
    const mine = (rows) => (rows || []).filter((r) => live.has(r.org_id));
    const people = pf.data || [];
    const clientIds = new Set(people.filter((p) => String(p.role || '').startsWith('client_')).map((p) => p.id));
    const packaging = new Set((sk.data || []).map((s) => s.id));
    const stock = mine(lv.data).filter((s) => s.active !== false && !packaging.has(s.sku_id));
    const orders = mine(ord.data).filter((x) => x.source !== 'transfer');
    const per = Object.fromEntries(orgs.map((x) => [x.id, { confirm: 0, open: 0, hold: 0, units: 0, low: 0, docs: 0, lists: 0, problems: 0 }]));
    const waiting = mine(w.data); const allDocs = mine(docs.data); const allLists = mine(lists.data); const problems = mine(pr.data);
    const docsToReview = allDocs.filter((d) => d.status === 'pending' && !d.for_signature); const listsToReview = allLists.filter((l) => l.status === 'pending');
    waiting.forEach((r) => { per[r.org_id].confirm += 1; });
    orders.forEach((x) => { if (['new', 'picked', 'packed'].includes(x.status)) per[x.org_id].open += 1; if (x.status === 'on_hold') per[x.org_id].hold += 1; });
    stock.forEach((s) => { const n = Number(s.on_hand || 0); per[s.org_id].units += Math.max(0, n); if (n > 0 && n <= lowAt(s)) per[s.org_id].low += 1; });
    docsToReview.forEach((d) => { per[d.org_id].docs += 1; }); listsToReview.forEach((l) => { per[l.org_id].lists += 1; }); problems.forEach((p) => { per[p.org_id].problems += 1; });
    const sum = (k) => orgs.reduce((t, x) => t + per[x.id][k], 0);
    setB({ orgs, per, waiting, recentInbound: mine(inb.data), docs: allDocs, lists: allLists, docsToReview, listsToReview, clientIds,
      names: Object.fromEntries(orgs.map((x) => [x.id, x.name])), who: Object.fromEntries(people.map((p) => [p.id, p.full_name || p.email])),
      total: { confirm: waiting.length, open: sum('open'), hold: sum('hold'), units: sum('units'), low: sum('low'), docs: docsToReview.length, lists: listsToReview.length, problems: problems.length } });
  }, [rep?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  return [b, load, err];
}
