// ShipBay admin My Clients: every client on one page. Opening one shows that client's portal with the ShipBay-only controls on.
// Under them (owner only), My Prospects: companies with a quote that aren't clients yet. Opening one, or + Add prospect, shows
// Quotes in place (a prospect is a company with a quote), with a way back to My Clients.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { num } from '../clientKit';
import { useAdminBoard } from '../adminKit';
import Quotes from './Quotes';

const STATUS = { active: ['Live', 'ok'], onboarding: ['Onboarding', 'muted'], paused: ['Paused', 'warn'] };

export default function AdminClients({ me, openClient }) {
  const [b, , err] = useAdminBoard();
  const [quotes, setQuotes] = useState(null);   // { quote } or { add: true }: Quotes shown in place of the lists
  if (quotes) return (
    <>
      <button className="btn-xs" style={{ marginBottom: 16 }} onClick={() => setQuotes(null)}>← My Clients</button>
      <Quotes me={me} params={quotes} />
    </>
  );
  if (!b) return <div className="card"><div className="empty">Loading…</div></div>;
  return (
    <>
      <div className="cv-head">
        <div><h1>My Clients<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(b.orgs.length)}</b><small>Clients</small></div>
          <div><b>{num(b.total.confirm)}</b><small>To confirm</small></div>
          <div><b>{num(b.total.open)}</b><small>Open orders</small></div>
          <div><b>{num(b.total.units)}</b><small>Units on hand</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {b.orgs.length === 0 ? <div className="card"><div className="empty">No clients yet.</div></div> : (
        <div className="ad-clients">{b.orgs.map((o) => { const p = b.per[o.id]; const st = STATUS[o.status] || [o.status || 'Client', 'muted']; return (
          <button key={o.id} className="ad-client" onClick={() => openClient(o, 'home')}>
            <span className="top"><b>{o.name}</b><span className={`statuspill ${st[1]}`}>{st[0]}</span></span>
            <span className="cv-strip">
              <span className={p.confirm ? 'hot' : ''}><b>{num(p.confirm)}</b><small>To confirm</small></span>
              <span><b>{num(p.open)}</b><small>Open orders</small></span>
              <span><b>{num(p.units)}</b><small>Units on hand</small></span>
              <span className={p.low ? 'hot' : ''}><b>{num(p.low)}</b><small>Low stock</small></span>
            </span>
          </button>); })}
        </div>)}
      {me?.is_owner && <Prospects open={setQuotes} />}
    </>
  );
}

const QSTATUS = { draft: ['Draft', 'muted'], sent: ['Sent', 'navy'], accepted: ['Accepted', 'ok'] };
const day = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—');

// One card per company that has an open quote (draft, sent or accepted, not closed) and no client account yet. The newest leads.
function Prospects({ open }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => {
    supabase.from('quotes').select('id, company, label, status, inputs, updated_at, created_at').is('org_id', null).is('decided_at', null).eq('internal_only', false)
      .in('status', ['draft', 'sent', 'accepted']).order('updated_at', { ascending: false }).then(({ data, error }) => {
        if (error) { setErr(error.message); setRows([]); return; }
        const by = new Map();
        for (const q of data || []) { const k = (q.company || '').trim().toLowerCase(); if (!by.has(k)) by.set(k, { latest: q, count: 0 }); by.get(k).count++; }
        setRows([...by.values()]);
      });
  }, []);
  return (
    <>
      <div className="cv-head" style={{ marginTop: 40 }}>
        <div><h2 style={{ margin: 0 }}>My Prospects<span className="dot">.</span></h2></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
          {rows && <div className="cv-ticker"><div><b>{num(rows.length)}</b><small>Prospects</small></div></div>}
          <button className="btn-sm primary" onClick={() => open({ add: Date.now() })}>+ Add prospect</button>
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
