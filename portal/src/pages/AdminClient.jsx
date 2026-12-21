// Pages only ShipBay sees inside a client: the account settings behind the client's own Settings page, the client's documents
// with the review buttons, and the month's billing activity. Each reads and saves for the one client that is open (me.org_id).
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { num } from '../clientKit';
import ClientAlerts from './ClientAlerts';
import { SettingsForm } from './ClientSettings';
import { SOURCES } from './BillingSettings';

/* ---------- Settings: the client's product details, then the account ---------- */
export function AdminClientSettings({ me, closeClient }) {
  const [org, setOrg] = useState(null); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const load = async () => { const { data, error } = await supabase.from('orgs').select('*').eq('id', me.org_id).maybeSingle(); setErr(error?.message || null); setOrg(data || null); };
  useEffect(() => { load(); }, [me.org_id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const setPortal = async (on) => {
    setBusy(true);
    const { data, error } = await supabase.from('orgs').update({ client_portal_v2: on }).eq('id', me.org_id).select('id');
    setBusy(false);
    if (error || !data?.length) return setErr(error?.message || 'That could not be saved.');
    setOrg((o) => ({ ...o, client_portal_v2: on }));
  };
  // Delete client (Derek, 2026-12-21): typing the brand's name confirms it. Their orders, products, inventory, documents,
  // invoices and onboarding go with them; quotes and the sales lead stay, unlinked.
  const del = async () => {
    const typed = window.prompt(`This permanently deletes ${org.name} and everything on their account: orders, products, inventory, documents, invoices and onboarding. Their quotes and sales lead stay.\n\nType the client's name to confirm:`);
    if (typed == null) return;
    if (typed.trim().toLowerCase() !== org.name.trim().toLowerCase()) return setErr('The name didn’t match, so nothing was deleted.');
    setBusy(true);
    const { data, error } = await supabase.from('orgs').delete().eq('id', org.id).select('id');
    setBusy(false);
    if (error) return setErr(/foreign key|violates/i.test(error.message) ? `${org.name} has warehouse records (receiving or ShipHero) that can’t be removed from here, so they weren’t deleted. Set them to Churned instead.` : error.message);
    if (!data?.length) return setErr('That could not be deleted.');
    closeClient?.();
  };
  return (
    <>
      <ClientAlerts me={me} />
      {err && <div className="msg err" style={{ marginTop: 16 }}>{err}</div>}
      {org && (
        <div className="ad-under">
          <div className="card">
            <div className="cardhead"><h3>Client logins</h3></div>
            <div className="ad-pad"><label className="cv-check"><input type="checkbox" className="tick" checked={!!org.client_portal_v2} disabled={busy} onChange={(e) => setPortal(e.target.checked)} /> {org.name}’s own logins see the new portal pages</label></div>
          </div>
          <SettingsForm key={org.id} org={org} onSaved={load} />
          <div className="card">
            <div className="cardhead"><h3>Delete client</h3></div>
            <div className="ad-pad" style={{ display: 'flex', alignItems: 'center', gap: 16, justifyContent: 'space-between' }}>
              <span className="sm">Removes {org.name} and everything on their account for good. Their quotes and sales lead stay.</span>
              <button className="btn-sm danger" disabled={busy} onClick={del}>Delete {org.name}</button>
            </div>
          </div>
        </div>)}
    </>
  );
}

/* ---------- Documents: everything on file, with approve and send back ---------- */
const DOC = { pending: ['To review', 'warn'], approved: ['Approved', 'ok'], rejected: ['Sent back', 'bad'] };
const fmt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export function AdminClientDocuments({ me }) {
  const org = me.org_id;
  const [docs, setDocs] = useState(null); const [msg, setMsg] = useState(null); const [busy, setBusy] = useState(null); const [back, setBack] = useState(null); const [note, setNote] = useState('');
  const load = () => supabase.from('documents').select('*').eq('org_id', org).order('created_at', { ascending: false }).then(({ data, error }) => { if (error) setMsg({ kind: 'err', text: error.message }); setDocs(data || []); });
  useEffect(() => { load(); }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const view = async (d) => {
    const { data, error } = await supabase.storage.from('client-docs').createSignedUrl(d.storage_path, 600);
    if (error) return setMsg({ kind: 'err', text: error.message });
    window.open(data.signedUrl, '_blank', 'noopener');
  };
  const review = async (d, status) => {
    if (status === 'rejected' && !note.trim()) return setMsg({ kind: 'err', text: 'Add a short note so the client knows what to fix.' });
    setBusy(d.id); setMsg(null);
    const { data, error } = await supabase.from('documents').update({ status, reviewed_by: me.id, reviewed_at: new Date().toISOString(), review_note: status === 'rejected' ? note.trim() : null }).eq('id', d.id).eq('org_id', org).select('id');
    setBusy(null);
    if (error || !data?.length) return setMsg({ kind: 'err', text: error?.message || 'That document could not be updated.' });
    setBack(null); setNote(''); setMsg({ kind: 'ok', text: status === 'approved' ? 'Approved.' : 'Sent back to the client with your note.' }); load();
  };
  const toReview = (docs || []).filter((d) => d.status === 'pending' && !d.for_signature).length;
  const title = (d) => String(d.title || 'Document').replace(/ — .*$/, '');
  return (
    <>
      <div className="cv-head">
        <div><h1>Documents<span className="dot">.</span></h1></div>
        <div className="cv-ticker"><div><b>{num(toReview)}</b><small>To review</small></div><div><b>{num((docs || []).length)}</b><small>On file</small></div></div>
      </div>
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}
      <div className="card">
        {docs === null ? <div className="empty">Loading…</div> : docs.length === 0 ? <div className="empty">Nothing on file yet.</div> : (
          <div className="tablewrap"><table className="ordertable cv-table">
            <thead><tr><th>Document</th><th>Added</th><th>Status</th><th /></tr></thead>
            <tbody>{docs.map((d) => { const st = d.for_signature ? ['Waiting for the client to sign', 'muted'] : DOC[d.status] || ['On file', 'ok']; const open = d.status === 'pending' && !d.for_signature; return (
              <tr key={d.id}>
                <td><b>{title(d)}</b>{d.status === 'rejected' && d.review_note && <div className="ad-by">Note to client: {d.review_note}</div>}</td>
                <td>{fmt(d.created_at)}</td>
                <td><span className={`statuspill ${st[1]}`}>{st[0]}</span></td>
                <td className="n"><div className="ad-acts">
                  {back === d.id ? <>
                    <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What needs fixing" maxLength={300} autoFocus aria-label="What needs fixing" />
                    <button className="btn-xs" disabled={busy === d.id} onClick={() => review(d, 'rejected')}>{busy === d.id ? 'Sending…' : 'Send back'}</button>
                    <button className="btn-xs" onClick={() => { setBack(null); setNote(''); }}>Cancel</button>
                  </> : <>
                    <button className="btn-xs" onClick={() => view(d)}>Open</button>
                    {open && <button className="btn-xs primary" disabled={busy === d.id} onClick={() => review(d, 'approved')}>{busy === d.id ? 'Saving…' : 'Approve'}</button>}
                    {open && <button className="btn-xs" onClick={() => { setBack(d.id); setNote(''); }}>Needs a new copy</button>}
                  </>}
                </div></td>
              </tr>); })}</tbody>
          </table></div>)}
      </div>
    </>
  );
}

/* ---------- Billing: what the floor recorded for this client in a month, and the working charges ---------- */
const LABEL = { pallet_received: 'Pallets received', carton_received: 'Cartons received', pallet_label_print: 'Pallet labels printed', carton_scan: 'Carton scans', pallet_counted: 'Pallets counted',
  pallet_putaway: 'Pallets put away', pallet_hold: 'Pallets put on hold', pallet_hold_released: 'Holds released', pallet_hold_voided: 'Holds voided', pallet_voided: 'Pallets voided',
  carton_open_box: 'Open-box units', pick: 'Units picked', pick_undone: 'Units un-picked', pack_scan: 'Units pack-checked', shipment: 'Shipments', cycle_count_scan: 'Cycle-count scans' };
const monthOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const money = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function AdminClientBilling({ me }) {
  const org = me.org_id;
  const [m, setM] = useState(monthOf(new Date())); const [rows, setRows] = useState(null); const [recent, setRecent] = useState([]); const [est, setEst] = useState(null); const [hand, setHand] = useState({}); const [err, setErr] = useState(null);
  useEffect(() => {
    setRows(null); setEst(null); setHand({});
    Promise.all([supabase.rpc('wms_activity_summary', { p_month: `${m}-01` }), supabase.rpc('wms_activity_recent', { p_org: org, p_limit: 50 }), supabase.rpc('billing_estimate', { p_org: org, p_month: `${m}-01` })])
      .then(([a, b, c]) => { setErr(a.error?.message || b.error?.message || c.error?.message || null); setRows((a.data || []).filter((r) => r.org_id === org)); setRecent(b.data || []); setEst(c.data || []); });
  }, [org, m]);
  const qtyOf = (r) => (r.source === 'manual' ? Number(hand[r.code] || 0) : Number(r.qty || 0));
  const total = useMemo(() => (est || []).reduce((t, r) => t + qtyOf(r) * Number(r.rate), 0), [est, hand]);   // eslint-disable-line react-hooks/exhaustive-deps
  const csv = () => {
    const lines = [['Client', 'Action', 'Events', 'Quantity', 'First', 'Last'], ...(rows || []).map((r) => [me.orgName || '', LABEL[r.kind] || r.kind, r.events, r.qty, r.first_at, r.last_at])].map((l) => l.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(','));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = `shipbay-activity-${m}.csv`; a.click();
  };
  return (
    <>
      <div className="cv-head">
        <div><h1>Billing<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{est === null ? '—' : money(total)}</b><small>Working total</small></div>
          <div><b>{num((rows || []).reduce((t, r) => t + Number(r.events), 0))}</b><small>Actions recorded</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      <div className="cv-actions"><input type="month" className="cv-search" style={{ maxWidth: 190 }} value={m} onChange={(e) => e.target.value && setM(e.target.value)} aria-label="Month" /><button className="btn-sm" onClick={csv} disabled={!rows?.length}>Download CSV</button></div>
      <div className="cv-stack">
        <div className="card" data-testid="billing-charges">
          <div className="cardhead"><h3>Charges for the month</h3></div>
          {est === null ? <div className="empty">Loading…</div> : est.length === 0 ? <div className="empty">No billing settings for this client yet.</div> : (
            <div className="tablewrap"><table className="ordertable cv-table">
              <thead><tr><th>Charge</th><th>Counted from</th><th className="n">Quantity</th><th className="n">Rate</th><th className="n">Amount</th></tr></thead>
              <tbody>{est.map((r) => (
                <tr key={r.code}><td><b>{r.label}</b>{r.note && <div className="ad-by">{r.note}</div>}</td><td>{SOURCES[r.source] || r.source}</td>
                  <td className="n">{r.source === 'manual' ? <input aria-label={`Quantity ${r.label}`} type="number" min="0" value={hand[r.code] || ''} onChange={(e) => setHand({ ...hand, [r.code]: e.target.value })} style={{ width: 90, textAlign: 'right' }} placeholder="0" /> : num(r.qty)}</td>
                  <td className="n">${Number(r.rate)}/{r.unit}</td><td className="n">{money(qtyOf(r) * Number(r.rate))}</td></tr>))}
                <tr><td colSpan={4}><b>Total (working figure, not an invoice)</b></td><td className="n"><b data-testid="billing-total">{money(total)}</b></td></tr></tbody>
            </table></div>)}
        </div>
        <div className="card">
          <div className="cardhead"><h3>Recorded on the floor this month</h3></div>
          {rows === null ? <div className="empty">Loading…</div> : rows.length === 0 ? <div className="empty">Nothing recorded for this client in this month.</div> : (
            <div className="tablewrap"><table className="ordertable cv-table">
              <thead><tr><th>Action</th><th className="n">Events</th><th className="n">Quantity</th><th>Last</th></tr></thead>
              <tbody>{rows.map((r) => <tr key={r.kind}><td>{LABEL[r.kind] || r.kind}</td><td className="n">{num(r.events)}</td><td className="n">{num(r.qty)}</td><td>{new Date(r.last_at).toLocaleString()}</td></tr>)}</tbody>
            </table></div>)}
        </div>
        <div className="card">
          <div className="cardhead"><h3>Latest activity</h3></div>
          {recent.length === 0 ? <div className="empty">Nothing recorded yet.</div> : (
            <div className="tablewrap"><table className="ordertable cv-table">
              <thead><tr><th>When</th><th>Action</th><th className="n">Qty</th><th>Reference</th><th>By</th></tr></thead>
              <tbody>{recent.map((r, i) => <tr key={i}><td>{new Date(r.at).toLocaleString()}</td><td>{LABEL[r.kind] || r.kind}</td><td className="n">{r.qty}</td><td>{r.ref || '—'}</td><td>{r.actor_name || '—'}</td></tr>)}</tbody>
            </table></div>)}
        </div>
      </div>
    </>
  );
}
