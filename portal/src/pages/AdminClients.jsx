// ShipBay admin My Clients: every client on one page. Opening one shows that client's portal with the ShipBay-only controls on.
// Under them, for all staff, My Prospects: companies with a quote that aren't clients yet. Opening one, or + Add prospect, shows
// Quotes in place (a prospect is a company with a quote), with a way back to My Clients.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { num } from '../clientKit';
import { useAdminBoard, isRepOf } from '../adminKit';
import Quotes, { dealReturned, ensureDealOrg } from './Quotes';

const STATUS = { active: ['Live', 'ok'], onboarding: ['Onboarding', 'muted'], paused: ['Paused', 'warn'] };

export default function AdminClients({ me, openClient, go }) {
  const [b, , err] = useAdminBoard(me.isSalesOnly ? me : null);
  const rep = me.isSalesOnly ? me : null;
  const [quotes, setQuotes] = useState(null);   // { quote } or { add: true }: Quotes shown in place of the lists
  // Deals (Derek, 2026-12-21): a submitted deal's brand opens with the five setup pages (Onboarding, Setup & integrations,
  // Freight & Transfers, Billing, Settings), behind Contracts, from the Deals box. A deal stays in the Deals box, and its brand
  // out of the client list, until the signed MSA and Service Order & SLA are uploaded; then it's a client that keeps those
  // pages while it's onboarding.
  const [dealOrgs, setDealOrgs] = useState(new Set());
  const [openDeals, setOpenDeals] = useState(new Set());
  const [dealErr, setDealErr] = useState(null);
  useEffect(() => { supabase.from('quotes').select('org_id, decided_at, inputs, created_by').not('org_id', 'is', null).not('inputs->>deal_submitted_at', 'is', null).then(({ data }) => {
    setDealOrgs(new Set((data || []).map((q) => q.org_id)));
    setOpenDeals(new Set((data || []).filter((q) => !q.inputs?.contract?.signed_at).map((q) => q.org_id)));
  }); }, []);
  const openDeal = async (q) => {
    setDealErr(null);
    const org = await ensureDealOrg(q);
    if (org.error) return setDealErr(`Couldn’t set up ${q.company}: ${org.error}`);
    openClient({ id: org.id, name: q.company, deal: true, signed: !!q.inputs?.contract?.signed_at }, 'contracts');
  };
  // a brand whose deal isn't finished (contracts + onboarding payment) only opens on its Contracts page
  const openOrg = (o) => (openDeals.has(o.id) ? openClient({ ...o, deal: true, signed: false }, 'contracts')
    : o.status === 'onboarding' && dealOrgs.has(o.id) ? openClient({ ...o, deal: true, signed: true }, 'onboarding') : openClient(o, 'home'));
  if (quotes) return (
    <>
      <button className="btn-xs" style={{ marginBottom: 16 }} onClick={() => setQuotes(null)}>← My Clients</button>
      <Quotes me={me} params={quotes} />
    </>
  );
  if (!b) return <div className="card"><div className="empty">Loading…</div></div>;
  const orgs = b.orgs.filter((o) => !openDeals.has(o.id));
  return (
    <>
      <div className="cv-head">
        <div><h1>My Clients<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(orgs.length)}</b><small>Clients</small></div>
          <div><b>{num(b.total.confirm)}</b><small>To confirm</small></div>
          <div><b>{num(b.total.open)}</b><small>Open orders</small></div>
          <div><b>{num(b.total.units)}</b><small>Units on hand</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {orgs.length === 0 ? <div className="card"><div className="empty">No clients yet.</div></div> : (
        <div className="ad-clients">{orgs.map((o) => { const p = b.per[o.id]; const st = STATUS[o.status] || [o.status || 'Client', 'muted']; return (
          <button key={o.id} className="ad-client" onClick={() => openOrg(o)}>
            <span className="top"><b>{o.name}</b><span className={`statuspill ${st[1]}`}>{st[0]}</span></span>
            <span className="cv-strip">
              <span className={p.confirm ? 'hot' : ''}><b>{num(p.confirm)}</b><small>To confirm</small></span>
              <span><b>{num(p.open)}</b><small>Open orders</small></span>
              <span><b>{num(p.units)}</b><small>Units on hand</small></span>
              <span className={p.low ? 'hot' : ''}><b>{num(p.low)}</b><small>Low stock</small></span>
            </span>
          </button>); })}
        </div>)}
      <Prospects open={setQuotes} rep={rep} />
      {dealErr && <div className="msg err">{dealErr}</div>}
      {/* A rep opens their deal's brand portal once the manager has sent it back (returned or accepted); until then, the quote. */}
      <DealsWaiting me={me} rep={rep} open={(id, q) => (openClient && (!rep || q.decided_at || dealReturned(q)) ? openDeal(q) : setQuotes({ quote: id }))} />
    </>
  );
}

const QSTATUS = { draft: ['Draft', 'muted'], sent: ['Sent', 'navy'], accepted: ['Accepted', 'ok'] };
const day = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—');

// One card per company that has an open quote (draft, sent or accepted, not closed) and no client account yet. The newest leads.
function Prospects({ open, rep }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => {
    supabase.from('quotes').select('id, company, label, status, inputs, updated_at, created_at, created_by').is('org_id', null).is('decided_at', null).eq('internal_only', false)
      .in('status', ['draft', 'sent', 'accepted']).order('updated_at', { ascending: false }).then(({ data, error }) => {
        if (error) { setErr(error.message); setRows([]); return; }
        if (rep) data = (data || []).filter((q) => isRepOf(rep, q));
        const by = new Map();
        const inDeal = new Set((data || []).filter((q) => q.inputs?.deal_submitted_at).map((q) => (q.company || '').trim().toLowerCase()));
        for (const q of data || []) { if (inDeal.has((q.company || '').trim().toLowerCase())) continue; const k = (q.company || '').trim().toLowerCase(); if (!by.has(k)) by.set(k, { latest: q, count: 0 }); by.get(k).count++; }
        setRows([...by.values()]);
      });
  }, []);
  return (
    <>
      <div className="cv-head" style={{ marginTop: 40 }}>
        <div><h2 style={{ margin: 0 }}>My Prospects<span className="dot">.</span></h2></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
          {rows && <div className="cv-ticker"><div><b>{num(rows.length)}</b><small>Prospects</small></div></div>}
          <button className="btn-sm primary" onClick={() => open({ add: Date.now(), back: () => open(null) })}>+ Add prospect</button>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {rows === null ? <div className="card"><div className="empty">Loading…</div></div> : rows.length === 0 ? <div className="card"><div className="empty">No prospects yet. Add one, or start a quote, and it shows here until it becomes a client.</div></div> : (
        <div className="ad-clients">{rows.map(({ latest: q, count }) => { const st = QSTATUS[q.status] || [q.status, 'muted']; return (
          <button key={q.id} className="ad-client" onClick={() => open({ quote: q.id })}>
            <span className="top"><b>{q.company}</b><span className={`statuspill ${st[1]}`}>{st[0]}</span></span>
            <span className="cv-strip">
              <span><b>{num(q.inputs?.orders)}</b><small>Orders / mo</small></span>
              <span><b>{num(count)}</b><small>{count === 1 ? 'Quote' : 'Quotes'}</small></span>
              <span><b>{day(q.updated_at || q.created_at)}</b><small>Last update</small></span>
            </span>
          </button>); })}
        </div>)}
    </>
  );
}

// Deals waiting on managers (Derek, 2026-12-21): quotes a rep has submitted with "Submit Deal" that a manager hasn't finished
// (advanced quote, VAS, storage plan and proposal happen under Deals). The owner opens them in Deals.
function DealsWaiting({ me, open, rep }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    (rep ? supabase.from('orgs').select('id').eq('sales_rep_id', rep.id) : Promise.resolve({ data: [] })).then(({ data: assigned }) => {
    const mine = new Set((assigned || []).map((o) => o.id));   // clients assigned to the rep in Client settings
    supabase.from('quotes').select('id, company, label, status, inputs, updated_at, org_id, lead_id, contact_name, contact_email, contact_phone, rates, created_by, decided_at').not('inputs->>deal_submitted_at', 'is', null)
      .order('updated_at', { ascending: false }).then(({ data }) => setRows((data || []).filter((q) => (!rep || isRepOf(rep, q) || mine.has(q.org_id)) && !q.inputs?.contract?.signed_at && !['declined', 'superseded'].includes(q.status)
        // closed in the Deals tab (Close quote) = closed here too (Derek, 2026-12-21)
        && !(q.decided_at && q.status !== 'accepted'))));
    });
  }, []);
  // what each deal's brand has uploaded on its Contracts page, for the progress bar
  const [docs, setDocs] = useState({});
  useEffect(() => {
    const ids = [...new Set((rows || []).map((q) => q.org_id).filter(Boolean))];
    if (!ids.length) return;
    supabase.from('documents').select('org_id, task_key').in('org_id', ids).in('task_key', ['contract_msa', 'contract_so', 'onboarding_payment']).then(({ data }) => {
      const m = {}; (data || []).forEach((d) => { (m[d.org_id] ||= new Set()).add(d.task_key); }); setDocs(m);
    });
  }, [rows]);
  return (
    <>
      <div className="cv-head" style={{ marginTop: 40 }}>
        <div><h2 style={{ margin: 0 }}>Deals<span className="dot">.</span></h2></div>
        {rows && <div className="cv-ticker"><div><b>{num(rows.filter((q) => !q.decided_at && !dealReturned(q)).length)}</b><small>With manager</small></div><div><b>{num(rows.filter((q) => !q.decided_at && dealReturned(q)).length)}</b><small>Returned</small></div><div><b>{num(rows.filter((q) => q.decided_at).length)}</b><small>Contracts out</small></div></div>}
      </div>
      {rows === null ? <div className="card"><div className="empty">Loading…</div></div> : rows.length === 0 ? <div className="card"><div className="empty">No deals yet. A quote shows here once sales presses Submit Deal.</div></div> : (
        <div className="ad-clients">{rows.map((q) => (
          <button key={q.id} className="ad-client" onClick={() => open(q.id, q)}>
            <span className="top"><b>{q.company}</b>{q.decided_at ? <span className="statuspill navy">{me?.is_owner ? 'Accepted · contracts out' : 'Accepted'}</span> : dealReturned(q) ? <span className="statuspill ok">Returned to sales</span> : <span className="statuspill warn">{me?.is_owner ? 'To finish' : 'With manager'}</span>}</span>
            <span className="cv-strip">
              <span><b>{num(q.inputs?.orders)}</b><small>Orders / mo</small></span>
              <span><b>{num((q.inputs?.vas_interest || []).length)}</b><small>VAS of interest</small></span>
              <span><b>{day(q.inputs?.deal_submitted_at)}</b><small>{q.inputs?.deal_submitted_by ? `Sent by ${q.inputs.deal_submitted_by.split(' ')[0]}` : 'Submitted'}</small></span>
            </span>
            <DealProgress q={q} docs={docs[q.org_id]} />
          </button>))}
        </div>)}
    </>
  );
}

// Sales logins (Derek, 2026-12-21): My Prospects and the deals they've sent, with quotes opening in place.
export function SalesProspects({ me }) {
  const [quotes, setQuotes] = useState(null);
  if (quotes) return (
    <>
      <button className="btn-xs" style={{ marginBottom: 16 }} onClick={() => setQuotes(null)}>← My Prospects</button>
      <Quotes me={me} params={quotes} />
    </>
  );
  return <><Prospects open={setQuotes} /><DealsWaiting me={me} open={(id) => setQuotes({ quote: id })} /></>;
}

// Where a deal is (Derek, 2026-12-21): submitted → accepted → agreement details → MSA signed → Service Order signed →
// onboarding fee paid (only when the deal has one) → client.
function DealProgress({ q, docs }) {
  const has = (k) => !!docs?.has(k); const fee = Number(q.rates?.setup) > 0; const c = q.inputs?.contract || {};
  const steps = [
    ['Submitted', !!q.inputs?.deal_submitted_at],
    ['Accepted', !!q.decided_at && q.status === 'accepted'],
    ['Details', !!c.generated_at],
    ['MSA signed', has('contract_msa')],
    ['Service Order signed', has('contract_so')],
    ...(fee ? [['Onboarding paid', has('onboarding_payment')]] : []),
    ['Client', !!c.signed_at],
  ];
  const done = steps.filter((x) => x[1]).length; const next = steps.find((x) => !x[1]);
  return (
    <span className="deal-progress" style={{ display: 'block', marginTop: 12 }}>
      <span style={{ display: 'flex', gap: 3 }}>{steps.map(([label, ok]) => <span key={label} title={label} style={{ flex: 1, height: 6, borderRadius: 3, background: ok ? '#FF6B15' : '#E6E3DC' }} />)}</span>
      <small style={{ display: 'block', marginTop: 6, color: 'var(--muted)' }}>{next ? <>Step {done + 1} of {steps.length} · next: <b style={{ color: 'var(--ink, #0F1B2A)' }}>{next[0]}</b></> : 'Complete'}</small>
    </span>);
}
