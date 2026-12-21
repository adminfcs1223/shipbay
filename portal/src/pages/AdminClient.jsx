// Pages only ShipBay sees inside a client: the account settings behind the client's own Settings page, the client's documents
// with the review buttons, and billing (agreed fees, ShipHero bills, QuickBooks invoices). Each reads and saves for the one client that is open (me.org_id).
import { useEffect, useMemo, useState } from 'react';
import { supabase, fn } from '../lib';
import { rateSchedule } from '../proposal';
import { num } from '../clientKit';
import ClientAlerts from './ClientAlerts';
import { SettingsForm } from './ClientSettings';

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

/* ---------- Billing (Derek, 2026-12-21): the fees agreed in the deal, the client's bills from ShipHero, and an invoice
   created and sent from QuickBooks on a button press (client-setup qbo_invoice). ---------- */
const money = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shortDay = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const plusDays = (n) => { const t = new Date(); t.setDate(t.getDate() + n); return t.toISOString().slice(0, 10); };

export function AdminClientBilling({ me }) {
  const org = me.org_id;
  const [deal, setDeal] = useState(undefined); const [card, setCard] = useState(null); const [o, setO] = useState(null);
  const [sh, setSh] = useState(null); const [inv, setInv] = useState(null); const [done, setDone] = useState([]); const [err, setErr] = useState(null);
  useEffect(() => {
    supabase.from('quotes').select('*').eq('org_id', org).not('deal_submitted_at', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle().then(({ data }) => setDeal(data || null));
    supabase.from('rate_cards').select('*').eq('org_id', org).eq('status', 'current').order('effective_from', { ascending: false }).limit(1).maybeSingle().then(({ data }) => setCard(data || null));
    supabase.from('orgs').select('name, billing_email, contact_email, billing_method').eq('id', org).single().then(({ data }) => setO(data || {}));
    fn('client-setup', { action: 'shiphero_bills', org_id: org }).then((r) => { if (r.error) setErr(r.error); setSh(r.error ? { linked: null, bills: [] } : r); });
    supabase.from('events').select('meta, action, created_at').eq('org_id', org).eq('entity', 'qbo_invoice').order('created_at', { ascending: false }).limit(20).then(({ data }) => setDone(data || []));
  }, [org]);
  const groups = useMemo(() => {
    if (deal) return rateSchedule(deal).groups;
    if (!card) return [];
    const f = (k, l, u) => (Number(card[k]) > 0 ? { label: l, rate: money(card[k]), unit: u } : null);
    return [{ title: 'Rates', rows: [f('pick_pack_first', 'Pick & pack, first unit', 'per order'), f('pick_pack_addl', 'Each additional unit', 'per unit'), f('storage_pallet', 'Pallet storage', 'per pallet / month'),
      f('storage_shelf', 'Shelf storage', 'per shelf / month'), f('storage_bin', 'Bin storage', 'per bin / month'), f('receiving_pallet', 'Receiving', 'per pallet'), f('receiving_carton', 'Receiving', 'per carton'), f('returns_fee', 'Returns', 'per return')].filter(Boolean) }];
  }, [deal, card]);
  const fromBill = (b) => setInv({ memo: `ShipBay fulfillment${b.created_at ? `, ${shortDay(b.created_at)}` : ''}`, lines: (b.totals || []).filter((t) => Number(t.amount)).map((t) => ({ description: t.label || t.category, qty: Number(t.quantity) || 1, rate: Math.round((Number(t.amount) / (Number(t.quantity) || 1)) * 100) / 100 })) });
  const blank = () => setInv({ memo: '', lines: [{ description: '', qty: 1, rate: '' }] });
  const bills = sh?.bills || [];
  return (
    <>
      <div className="cv-head">
        <div><h1>Billing<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b>{num(bills.length)}</b><small>ShipHero bills</small></div>
          <div><b>{num(done.length)}</b><small>Invoices from here</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      <div className="cv-stack">
        <div className="card">
          <div className="cardhead"><h3>Agreed fees</h3>{deal && <small className="muted">From the {deal.status === 'accepted' ? 'accepted' : 'submitted'} deal</small>}</div>
          {deal === undefined ? <div className="empty">Loading…</div> : groups.length === 0 ? <div className="empty">No agreed fees on file for this client.</div> : (
            <div className="tablewrap"><table className="ordertable cv-table">
              <thead><tr><th>Fee</th><th className="n">Rate</th><th>Per</th></tr></thead>
              <tbody>{groups.map((g) => [<tr key={g.title} className="grp"><td colSpan={3}><b>{g.title}</b></td></tr>,
                ...g.rows.map((x, i) => <tr key={`${g.title}${i}`}><td>{x.label}</td><td className="n">{x.rate}</td><td>{x.unit || ''}</td></tr>)])}</tbody>
            </table></div>)}
        </div>

        <div className="card" data-testid="billing-shiphero">
          <div className="cardhead"><h3>Billing from ShipHero</h3><button className="btn-sm" onClick={blank}>New invoice</button></div>
          {sh === null ? <div className="empty">Loading from ShipHero…</div>
            : sh.linked === false ? <div className="empty">This client is not linked to ShipHero yet. It links itself once they create their ShipHero login.</div>
            : bills.length === 0 ? <div className="empty">No bills in ShipHero for this client yet.</div> : (
              <div className="tablewrap"><table className="ordertable cv-table">
                <thead><tr><th>Bill</th><th>Status</th><th>Due</th><th className="n">Amount</th><th /></tr></thead>
                <tbody>{bills.map((b) => (
                  <tr key={b.id}><td><b>{shortDay(b.created_at)}</b><div className="ad-by">{(b.totals || []).filter((t) => Number(t.amount)).map((t) => `${t.label || t.category} ${money(t.amount)}`).join(' · ') || b.billing_frequency || ''}</div></td>
                    <td>{b.status}</td><td>{shortDay(b.due_date)}</td><td className="n"><b>{money(b.amount)}</b></td>
                    <td className="n"><button className="btn-xs primary" onClick={() => fromBill(b)}>Invoice in QuickBooks</button></td></tr>))}</tbody>
              </table></div>)}
        </div>

        {done.length > 0 && <div className="card">
          <div className="cardhead"><h3>QuickBooks invoices</h3></div>
          <div className="tablewrap"><table className="ordertable cv-table">
            <thead><tr><th>Invoice</th><th>Created</th><th>Sent to</th><th className="n">Total</th></tr></thead>
            <tbody>{done.map((e, i) => <tr key={i}><td><a href={`https://app.qbo.intuit.com/app/invoice?txnId=${e.meta?.invoice_id}`} target="_blank" rel="noopener noreferrer">#{e.meta?.doc_number || e.meta?.invoice_id}</a></td>
              <td>{shortDay(e.created_at)}</td><td>{e.meta?.email || 'Not sent'}</td><td className="n">{money(e.meta?.total)}</td></tr>)}</tbody>
          </table></div>
        </div>}
      </div>
      {inv && o && <InvoiceModal org={org} o={o} init={inv} onClose={() => setInv(null)} onDone={(r) => { setInv(null); setDone([{ meta: { invoice_id: r.id, doc_number: r.doc_number, total: r.total, email: r.sent ? r.email : null }, created_at: new Date().toISOString() }, ...done]); }} />}
    </>
  );
}

function InvoiceModal({ org, o, init, onClose, onDone }) {
  const [lines, setLines] = useState(init.lines.length ? init.lines : [{ description: '', qty: 1, rate: '' }]);
  const [email, setEmail] = useState(o.billing_email || o.contact_email || ''); const [due, setDue] = useState(plusDays(15)); const [memo, setMemo] = useState(init.memo || '');
  const [send, setSend] = useState(true); const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const total = lines.reduce((t, l) => t + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0);
  const setLine = (i, k, v) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const go = async () => {
    if (!(total > 0)) return setErr('Add at least one line with an amount.');
    if (send && !confirm(`Create a ${money(total)} invoice for ${o.name} in QuickBooks and email it to ${email}?`)) return;
    if (!send && !confirm(`Create a ${money(total)} invoice for ${o.name} in QuickBooks? It will not be emailed.`)) return;
    setBusy(true); setErr(null);
    const r = await fn('client-setup', { action: 'qbo_invoice', org_id: org, lines, email, due_date: due, memo, send });
    setBusy(false);
    if (r.error) setErr(r.error); else onDone(r);
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide">
        <h3>QuickBooks invoice<span className="dot">.</span></h3>
        <p className="lead">For {o.name}. Lines start from the ShipHero bill; change anything before it goes out.</p>
        <div className="tablewrap"><table className="ordertable cv-table invlines">
          <thead><tr><th>Description</th><th className="n">Qty</th><th className="n">Rate</th><th className="n">Amount</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => <tr key={i}>
            <td><input value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} aria-label="Description" /></td>
            <td className="n"><input type="number" min="0" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} aria-label="Quantity" style={{ width: 80 }} /></td>
            <td className="n"><input type="number" min="0" step="0.01" value={l.rate} onChange={(e) => setLine(i, 'rate', e.target.value)} aria-label="Rate" style={{ width: 100 }} /></td>
            <td className="n">{money((Number(l.qty) || 0) * (Number(l.rate) || 0))}</td>
            <td className="n"><button className="btn-xs" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">×</button></td></tr>)}
            <tr><td colSpan={3}><button className="btn-xs" onClick={() => setLines([...lines, { description: '', qty: 1, rate: '' }])}>+ Add line</button></td><td className="n"><b>{money(total)}</b></td><td /></tr></tbody>
        </table></div>
        <div className="invitegrid">
          <div className="field"><label>Billing email</label><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div className="field"><label>Due date</label><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          <div className="field wide"><label>Message on the invoice (optional)</label><input value={memo} onChange={(e) => setMemo(e.target.value)} /></div>
        </div>
        <label className="checkline"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> Email it from QuickBooks now</label>
        {err && <div className="msg err">{err}</div>}
        <div className="row"><button className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy} onClick={go}>{busy ? 'Working…' : send ? `Create and send ${money(total)}` : `Create ${money(total)} invoice`}</button></div>
      </div>
    </div>
  );
}
