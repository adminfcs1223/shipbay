// Freight quotes (Derek, 2026-12-21): the brand enters where the freight is, where it goes and what is on it — everything
// ShipBay needs to book it. The request shows "Quote pending" on their side until ShipBay uploads the carrier quote, which
// emails them that it is ready (client-setup freight_quote_ready). Staff can also enter a request for the brand.
import { useEffect, useState } from 'react';
import { supabase, fn } from '../lib';

const SHIPBAY = { to_name: 'ShipBay', to_address: '115 Stryker Ln, Building 4', to_city: 'Hillsborough', to_state: 'NJ', to_zip: '08844', to_dock: 'yes' };
const money = (v) => `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const STATUS = { pending: ['Quote pending', 'quiet'], quoted: ['Quote ready', ''], accepted: ['Accepted', ''], booked: ['Booked', ''], cancelled: ['Cancelled', 'quiet'] };

const PICKUP = [['from_name', 'Company or warehouse', 'wide'], ['from_address', 'Street address', 'wide'], ['from_city', 'City'], ['from_state', 'State'], ['from_zip', 'ZIP'],
  ['from_contact', 'Contact name'], ['from_phone', 'Contact phone'], ['from_email', 'Contact email'], ['from_hours', 'Pickup hours', '', 'e.g. Mon–Fri 8–4'], ['ready_date', 'Ready to ship', '', '', 'date']];
const DELIVERY = [['to_name', 'Company or warehouse', 'wide'], ['to_address', 'Street address', 'wide'], ['to_city', 'City'], ['to_state', 'State'], ['to_zip', 'ZIP']];
const FREIGHT = [['pallets', 'Pallets', '', '', 'number'], ['cartons', 'Loose cartons', '', '', 'number'], ['weight_lbs', 'Total weight (lbs)', '', '', 'number'],
  ['dims', 'Pallet size (L × W × H in)', '', 'e.g. 48 × 40 × 60'], ['contents', 'What is on it', 'wide', 'e.g. leather bags in cartons, 12 SKUs'], ['value', 'Value of the goods ($)', '', '', 'number'], ['freight_class', 'Freight class (if known)']];
const YESNO = [['from_dock', 'Loading dock at pickup'], ['liftgate', 'Needs a liftgate at pickup'], ['stackable', 'Pallets can be stacked'], ['hazmat', 'Hazardous materials']];

export function freightSummary(d) {
  const bits = [];
  if (Number(d.pallets) > 0) bits.push(`${d.pallets} pallet${Number(d.pallets) === 1 ? '' : 's'}`);
  if (Number(d.cartons) > 0) bits.push(`${d.cartons} carton${Number(d.cartons) === 1 ? '' : 's'}`);
  if (Number(d.weight_lbs) > 0) bits.push(`${Number(d.weight_lbs).toLocaleString('en-US')} lbs`);
  return bits.join(' · ');
}

export default function FreightRequests({ me }) {
  const org = me.org_id; const staff = !!me.isStaff;
  const [rows, setRows] = useState(null); const [open, setOpen] = useState(null); const [quoteFor, setQuoteFor] = useState(null); const [msg, setMsg] = useState(null); const [plan, setPlan] = useState(null);
  const load = () => supabase.from('freight_requests').select('*').eq('org_id', org).order('created_at', { ascending: false }).then(({ data, error }) => { if (error) setMsg({ kind: 'err', text: error.message }); setRows(data || []); });
  useEffect(() => {
    load();
    if (staff) supabase.from('quotes').select('inputs').eq('org_id', org).not('deal_submitted_at', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle().then(({ data }) => setPlan(data?.inputs?.transfer || null));
  }, [org]);   // eslint-disable-line react-hooks/exhaustive-deps
  const view = async (r) => {
    const { data, error } = await supabase.storage.from('client-docs').createSignedUrl(r.quote_path, 600);
    if (error) return setMsg({ kind: 'err', text: error.message });
    window.open(data.signedUrl, '_blank', 'noopener');
  };
  const setStatus = async (r, status) => { await supabase.from('freight_requests').update({ status, updated_at: new Date().toISOString() }).eq('id', r.id); load(); };
  const prefill = () => {
    const d = { ...SHIPBAY, from_dock: 'yes', stackable: 'no', liftgate: 'no', hazmat: 'no' };
    if (plan) Object.assign(d, { from_name: plan.from_name || '', from_address: plan.from_address || '', from_contact: plan.from_contact || '', ready_date: plan.ready_date || '', pallets: plan.pallets || '', cartons: plan.cartons || '' });
    return d;
  };

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="cardhead"><h3>Freight quotes</h3><button className="btn-sm primary" onClick={() => setOpen(prefill())}>Request a freight quote</button></div>
      {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
      {rows === null ? <div className="empty">Loading…</div> : rows.length === 0 ? <div className="empty">No freight quotes yet. Tell us where your freight is and what is on it, and we will quote the move.</div> : (
        <ul className="freightq">{rows.map((r) => { const d = r.details || {}; const [label, tone] = STATUS[r.status] || [r.status, 'quiet']; return (
          <li key={r.id}>
            <div className="fq-main">
              <span className={`cv-kicker${tone ? ` ${tone}` : ''}`}>{label}{r.status === 'quoted' && r.quote_amount != null ? ` · ${money(r.quote_amount)}` : ''}</span>
              <b>{d.from_name || d.from_city || 'Pickup'} → {d.to_name || 'ShipBay'}</b>
              <small>{[freightSummary(d), d.ready_date ? `ready ${day(d.ready_date)}` : '', `requested ${day(r.created_at)}`].filter(Boolean).join(' · ')}</small>
              {r.quote_notes && <small className="fq-note">{r.quote_notes}</small>}
              {staff && r.emailed_at && <small>Client emailed {day(r.emailed_at)}</small>}
            </div>
            <div className="fq-acts">
              <button className="btn-xs" onClick={() => setOpen({ ...d, _view: r.id })}>Details</button>
              {r.quote_path && <button className="btn-xs" onClick={() => view(r)}>View quote</button>}
              {staff && r.status === 'pending' && <button className="btn-xs primary" onClick={() => setQuoteFor(r)}>Upload quote</button>}
              {staff && r.status === 'quoted' && <button className="btn-xs" onClick={() => setQuoteFor(r)}>Replace quote</button>}
              {staff && ['quoted', 'accepted'].includes(r.status) && <button className="btn-xs" onClick={() => setStatus(r, 'booked')}>Mark booked</button>}
              {staff && r.status !== 'cancelled' && r.status !== 'booked' && <button className="btn-xs" onClick={() => confirm('Cancel this freight request?') && setStatus(r, 'cancelled')}>Cancel</button>}
            </div>
          </li>); })}</ul>)}
      {open && <RequestModal org={org} init={open} readOnly={!!open._view} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); setMsg({ kind: 'ok', text: 'Request sent. It shows as Quote pending until your quote is ready, and we will email you when it is.' }); load(); }} />}
      {quoteFor && <QuoteModal r={quoteFor} onClose={() => setQuoteFor(null)} onDone={(text, kind = 'ok') => { setQuoteFor(null); setMsg({ kind, text }); load(); }} />}
    </div>
  );
}

function RequestModal({ org, init, readOnly, onClose, onSaved }) {
  const [v, setV] = useState(init); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const field = ([k, l, wide, ph, type]) => (
    <div className={`field${wide ? ' wide' : ''}`} key={k}><label>{l}</label>
      <input type={type || 'text'} value={v[k] ?? ''} placeholder={ph || ''} readOnly={readOnly} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>);
  const save = async () => {
    const need = [['from_address', 'the pickup address'], ['from_city', 'the pickup city'], ['from_zip', 'the pickup ZIP'], ['from_contact', 'a pickup contact'], ['from_phone', 'a pickup phone'], ['ready_date', 'when it is ready'], ['contents', 'what is on it']];
    const miss = need.filter(([k]) => !String(v[k] || '').trim()).map(([, l]) => l);
    if (!(Number(v.pallets) > 0 || Number(v.cartons) > 0)) miss.push('how many pallets or cartons');
    if (!(Number(v.weight_lbs) > 0)) miss.push('the total weight');
    if (miss.length) return setErr(`Add ${miss.join(', ')}.`);
    setBusy(true);
    const details = Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, typeof x === 'string' ? x.trim() : x]));
    const { error } = await supabase.from('freight_requests').insert({ org_id: org, status: 'pending', details });
    setBusy(false);
    if (error) setErr(error.message); else onSaved();
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide">
        <h3>{readOnly ? 'Freight request' : 'Request a freight quote'}<span className="dot">.</span></h3>
        <div className="lbl">Pick up from</div>
        <div className="invitegrid">{PICKUP.map(field)}</div>
        <div className="lbl">Deliver to</div>
        <div className="invitegrid">{DELIVERY.map(field)}</div>
        <div className="lbl">The freight</div>
        <div className="invitegrid">{FREIGHT.map(field)}</div>
        <div className="invitegrid">{YESNO.map(([k, l]) => (
          <div className="field" key={k}><label>{l}</label>
            <div className="modelrow">{['yes', 'no'].map((o) => <button key={o} type="button" disabled={readOnly} className={v[k] === o ? 'on' : ''} onClick={() => setV({ ...v, [k]: o })}>{o === 'yes' ? 'Yes' : 'No'}</button>)}</div></div>))}</div>
        <div className="field"><label>Anything else we should know</label><textarea rows={2} value={v.notes || ''} readOnly={readOnly} onChange={(e) => setV({ ...v, notes: e.target.value })} /></div>
        {err && <div className="msg err">{err}</div>}
        <div className="row"><button className="btn-sm" onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</button>{!readOnly && <button className="btn-sm primary" disabled={busy} onClick={save}>{busy ? 'Sending…' : 'Send request'}</button>}</div>
      </div>
    </div>
  );
}

function QuoteModal({ r, onClose, onDone }) {
  const [file, setFile] = useState(null); const [amount, setAmount] = useState(r.quote_amount ?? ''); const [notes, setNotes] = useState(r.quote_notes || ''); const [email, setEmail] = useState(true);
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!file && !r.quote_path) return setErr('Attach the carrier quote.');
    if (!(Number(amount) > 0)) return setErr('Add the quoted amount.');
    if (file && file.size > 25 * 1024 * 1024) return setErr('That file is over 25 MB.');
    setBusy(true);
    let path = r.quote_path;
    if (file) {
      path = `${r.org_id}/freight/${r.id}-${file.name.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
      const { error } = await supabase.storage.from('client-docs').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: true });
      if (error) { setBusy(false); return setErr(error.message); }
    }
    const { error } = await supabase.from('freight_requests').update({ status: 'quoted', quote_path: path, quote_amount: Number(amount), quote_notes: notes.trim() || null, quoted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', r.id);
    if (error) { setBusy(false); return setErr(error.message); }
    if (!email) { setBusy(false); return onDone('Quote saved. The client sees it now; no email was sent.'); }
    const res = await fn('client-setup', { action: 'freight_quote_ready', request_id: r.id });
    setBusy(false);
    if (res.error) onDone(`Quote saved, but the email did not go out: ${res.error}`, 'err');
    else onDone(`Quote saved and emailed to ${res.sent_to.join(', ')}.`);
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h3>Upload freight quote<span className="dot">.</span></h3>
        <div className="field"><label>Carrier quote (PDF or image)</label><input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] || null)} />{r.quote_path && !file && <small>Keeping the quote already uploaded.</small>}</div>
        <div className="field"><label>Quoted amount ($)</label><input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div className="field"><label>Note for the client (optional)</label><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Estes LTL, 2–3 day transit, liftgate included" /></div>
        <label className="checkline"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> Email the client that their quote is ready</label>
        {err && <div className="msg err">{err}</div>}
        <div className="row"><button className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : email ? 'Save and email client' : 'Save quote'}</button></div>
      </div>
    </div>
  );
}
