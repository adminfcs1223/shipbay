// Freight quotes (Derek, 2026-12-21): the brand enters where the freight is, where it goes and what is on it — everything
// ShipBay needs to book it. The request shows "Quote pending" on their side until ShipBay uploads the carrier quote, which
// emails them that it is ready (client-setup freight_quote_ready). Staff can also enter a request for the brand.
import { useEffect, useState } from 'react';
import { supabase, fn } from '../lib';

const SHIPBAY = { to_name: 'ShipBay', to_address: '115 Stryker Ln, Building 4', to_city: 'Hillsborough', to_state: 'NJ', to_zip: '08844', to_country: 'United States', delivery_location: 'Business with dock' };
const money = (v) => `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const STATUS = { pending: ['Quote pending', 'quiet'], quoted: ['Quote ready', ''], accepted: ['Accepted', ''], booked: ['Booked', ''], cancelled: ['Cancelled', 'quiet'] };

// Fields follow the carrier LTL quote form Derek uses (2026-12-21): handling units with their commodities, ship date,
// sender and recipient, insurance, and pickup / delivery / shipment services.
const UNIT_TYPES = ['Pallet', 'Skid', 'Crate', 'Box', 'Drum', 'Bundle', 'Roll', 'Tote', 'Other'];
const PALLET_SIZES = [['', 'Pallet size'], ['48x40', '48 × 40 (standard)'], ['48x48', '48 × 48'], ['42x42', '42 × 42'], ['40x40', '40 × 40'], ['48x42', '48 × 42'], ['custom', 'Custom']];
const CLASSES = ['', '50', '55', '60', '65', '70', '77.5', '85', '92.5', '100', '110', '125', '150', '175', '200', '250', '300', '400', '500'];
const PIECE_TYPES = ['', 'Box', 'Carton', 'Case', 'Bag', 'Bundle', 'Crate', 'Drum', 'Pail', 'Piece', 'Roll', 'Tote', 'Other'];
const LOCATION_TYPES = ['', 'Business with dock', 'Business without dock', 'Residence', 'Limited access: storage facility', 'Limited access: school or church', 'Limited access: military base', 'Limited access: construction site', 'Limited access: farm', 'Limited access: other'];
const PICKUP_SVC = [['inside', 'Inside pickup'], ['liftgate', 'Liftgate pickup'], ['residential', 'Residential pickup'], ['tradeshow', 'Tradeshow pickup'], ['construction', 'Construction site pickup'], ['terminal', 'Drop shipment at terminal'], ['grocery', 'Grocery consolidation pickup']];
const DELIVERY_SVC = [['inside', 'Inside delivery'], ['liftgate', 'Liftgate delivery'], ['residential', 'Residential delivery'], ['tradeshow', 'Tradeshow delivery'], ['grocery', 'Grocery consolidation delivery'], ['construction', 'Construction site delivery'], ['notify', 'Notify before delivery'], ['hold', 'Hold shipment at terminal'], ['appointment', 'Appointment delivery']];
const SHIP_SVC = [['sort', 'Sort and segregate'], ['freeze', 'Protect from freeze']];
const PARTY = [['name', 'Company or name', 'wide'], ['address', 'Street address', 'wide'], ['city', 'City'], ['state', 'State'], ['zip', 'ZIP'], ['country', 'Country'],
  ['contact', 'Contact name'], ['phone', 'Contact phone'], ['email', 'Contact email'], ['hours', 'Dock hours', '', 'e.g. Mon–Fri 8–4']];
const newCommodity = () => ({ name: '', class: '', weight: '', nmfc: '', piece_type: '', pieces: '', description: '', hazmat: false });
const newUnit = () => ({ type: 'Pallet', count: 1, stackable: 'yes', pallet_size: '', l: '', w: '', h: '', commodities: [newCommodity()] });
const unitsOf = (d) => (Array.isArray(d.units) && d.units.length ? d.units : null);

export function freightSummary(d) {
  const units = unitsOf(d);
  if (units) {
    const by = {}; let lbs = 0;
    for (const u of units) { by[u.type] = (by[u.type] || 0) + (Number(u.count) || 0); for (const c of u.commodities || []) lbs += Number(c.weight) || 0; }
    const bits = Object.entries(by).filter(([, n]) => n > 0).map(([t, n]) => `${n} ${t.toLowerCase()}${n === 1 ? '' : 's'}`);
    if (lbs > 0) bits.push(`${lbs.toLocaleString('en-US')} lbs`);
    return bits.join(' · ');
  }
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
    const d = { ...SHIPBAY, from_country: 'United States', ship_date: '', insure: 'no', units: [newUnit()], pickup_svc: [], delivery_svc: [], ship_svc: [] };
    if (plan) {
      Object.assign(d, { from_name: plan.from_name || '', from_address: plan.from_address || '', from_city: plan.from_city || '', from_contact: plan.from_contact || '', ship_date: plan.ready_date || '' });
      if (Number(plan.pallets) > 0) d.units = [{ ...newUnit(), count: Number(plan.pallets) }];
    }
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
              <small>{[freightSummary(d), d.ship_date || d.ready_date ? `ships ${day(d.ship_date || d.ready_date)}` : '', `requested ${day(r.created_at)}`].filter(Boolean).join(' · ')}</small>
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
  const [v, setV] = useState(() => (unitsOf(init) ? init : { ...init, units: init._view ? [] : [newUnit()] }));
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const up = (k, x) => setV((o) => ({ ...o, [k]: x }));
  const setUnit = (i, k, x) => setV((o) => ({ ...o, units: o.units.map((u, j) => (j === i ? { ...u, [k]: x } : u)) }));
  const setCom = (i, ci, k, x) => setV((o) => ({ ...o, units: o.units.map((u, j) => (j === i ? { ...u, commodities: u.commodities.map((c, cj) => (cj === ci ? { ...c, [k]: x } : c)) } : u)) }));
  const toggle = (k, key) => setV((o) => { const cur = o[k] || []; return { ...o, [k]: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] }; });
  const inp = (val, on, props = {}) => <input value={val ?? ''} readOnly={readOnly} onChange={(e) => on(e.target.value)} {...props} />;
  const sel = (val, on, opts) => <select value={val ?? ''} disabled={readOnly} onChange={(e) => on(e.target.value)}>{opts.map((o) => { const [k, l] = Array.isArray(o) ? o : [o, o || '—']; return <option key={k} value={k}>{l}</option>; })}</select>;
  const party = (side) => PARTY.map(([k, l, wide, ph]) => (
    <div className={`field${wide ? ' wide' : ''}`} key={k}><label>{l}</label>{inp(v[`${side}_${k}`], (x) => up(`${side}_${k}`, x), { placeholder: ph || '' })}</div>));
  const checks = (k, list) => <div className="fr-checks">{list.map(([key, l]) => <label key={key} className="checkline"><input type="checkbox" disabled={readOnly} checked={(v[k] || []).includes(key)} onChange={() => toggle(k, key)} /> {l}</label>)}</div>;
  const legacy = readOnly && !unitsOf(v);
  const save = async () => {
    const miss = [];
    for (const [k, l] of [['from_address', 'the pickup address'], ['from_city', 'the pickup city'], ['from_state', 'the pickup state'], ['from_zip', 'the pickup ZIP'], ['from_contact', 'a pickup contact'], ['from_phone', 'a pickup phone'], ['to_city', 'the delivery city'], ['to_state', 'the delivery state'], ['to_zip', 'the delivery ZIP'], ['ship_date', 'the ship date']])
      if (!String(v[k] || '').trim()) miss.push(l);
    v.units.forEach((u, i) => {
      const n = v.units.length > 1 ? ` on handling unit ${i + 1}` : '';
      if (!(Number(u.count) > 0)) miss.push(`the number of units${n}`);
      if (!(Number(u.l) > 0 && Number(u.w) > 0 && Number(u.h) > 0)) miss.push(`length, width and height${n}`);
      if (!u.commodities.every((c) => Number(c.weight) > 0)) miss.push(`the weight of every commodity${n}`);
    });
    if (v.insure === 'yes' && !(Number(v.insured_value) > 0)) miss.push('the value to insure');
    if (miss.length) return setErr(`Add ${miss.join(', ')}.`);
    setBusy(true);
    const details = Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, typeof x === 'string' ? x.trim() : x]));
    const { error } = await supabase.from('freight_requests').insert({ org_id: org, status: 'pending', details });
    setBusy(false);
    if (error) setErr(error.message); else onSaved();
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal xwide">
        <h3>{readOnly ? 'Freight request' : 'Request a freight quote'}<span className="dot">.</span></h3>
        {legacy ? <LegacyDetails d={v} /> : <>
          <div className="lbl">What are you shipping?</div>
          {v.units.map((u, i) => (
            <div className="fr-unit" key={i}>
              <div className="fr-unithead"><b>Handling unit {i + 1}</b>{!readOnly && <span>
                <button type="button" className="btn-xs" onClick={() => setV((o) => ({ ...o, units: [...o.units.slice(0, i + 1), JSON.parse(JSON.stringify(u)), ...o.units.slice(i + 1)] }))}>Copy</button>
                {v.units.length > 1 && <button type="button" className="btn-xs" onClick={() => setV((o) => ({ ...o, units: o.units.filter((_, j) => j !== i) }))}>Remove</button>}</span>}</div>
              <div className="fr-row u">
                <div className="field"><label>Type</label>{sel(u.type, (x) => setUnit(i, 'type', x), UNIT_TYPES)}</div>
                <div className="field"><label># of units</label>{inp(u.count, (x) => setUnit(i, 'count', x), { type: 'number', min: 1 })}</div>
                <div className="field"><label>Stackable</label>{sel(u.stackable, (x) => setUnit(i, 'stackable', x), [['yes', 'Yes'], ['no', 'No']])}</div>
                <div className="field"><label>Pallet size · optional</label>{sel(u.pallet_size, (x) => { setUnit(i, 'pallet_size', x); const m = /^(\d+)x(\d+)$/.exec(x); if (m) { setUnit(i, 'l', m[1]); setUnit(i, 'w', m[2]); } }, PALLET_SIZES)}</div>
                <div className="field"><label>Length (in)</label>{inp(u.l, (x) => setUnit(i, 'l', x), { type: 'number', min: 0 })}</div>
                <div className="field"><label>Width (in)</label>{inp(u.w, (x) => setUnit(i, 'w', x), { type: 'number', min: 0 })}</div>
                <div className="field"><label>Height (in)</label>{inp(u.h, (x) => setUnit(i, 'h', x), { type: 'number', min: 0 })}</div>
              </div>
              {u.commodities.map((c, ci) => (
                <div key={ci}>
                  <div className="fr-comhead"><span>Commodity {ci + 1}</span><span>
                    <label className="checkline"><input type="checkbox" disabled={readOnly} checked={!!c.hazmat} onChange={(e) => setCom(i, ci, 'hazmat', e.target.checked)} /> Hazmat</label>
                    {!readOnly && u.commodities.length > 1 && <button type="button" className="btn-xs" onClick={() => setUnit(i, 'commodities', u.commodities.filter((_, cj) => cj !== ci))}>Remove</button>}</span></div>
                  <div className="fr-row c">
                    <div className="field"><label>Commodity name · optional</label>{inp(c.name, (x) => setCom(i, ci, 'name', x))}</div>
                    <div className="field"><label>Class · optional</label>{sel(c.class, (x) => setCom(i, ci, 'class', x), CLASSES)}</div>
                    <div className="field"><label>Total weight (lbs)</label>{inp(c.weight, (x) => setCom(i, ci, 'weight', x), { type: 'number', min: 0 })}</div>
                    <div className="field"><label>NMFC code · optional</label>{inp(c.nmfc, (x) => setCom(i, ci, 'nmfc', x))}</div>
                    <div className="field"><label>Piece type · optional</label>{sel(c.piece_type, (x) => setCom(i, ci, 'piece_type', x), PIECE_TYPES)}</div>
                    <div className="field"><label># of pieces · optional</label>{inp(c.pieces, (x) => setCom(i, ci, 'pieces', x), { type: 'number', min: 0 })}</div>
                    <div className="field"><label>Description · optional</label>{inp(c.description, (x) => setCom(i, ci, 'description', x))}</div>
                  </div>
                </div>))}
              {!readOnly && <button type="button" className="btn-xs" onClick={() => setUnit(i, 'commodities', [...u.commodities, newCommodity()])}>+ Commodity</button>}
            </div>))}
          {!readOnly && <button type="button" className="btn-sm" onClick={() => setV((o) => ({ ...o, units: [...o.units, newUnit()] }))}>+ Handling unit</button>}

          <div className="lbl">Where is your shipment going?</div>
          <div className="field" style={{ maxWidth: 220 }}><label>Ship date</label>{inp(v.ship_date, (x) => up('ship_date', x), { type: 'date' })}</div>
          <div className="fr-parties">
            <div><div className="sm"><b>Sender (pick up from)</b></div><div className="invitegrid">{party('from')}</div></div>
            <div><div className="sm"><b>Recipient (deliver to)</b></div><div className="invitegrid">{party('to')}</div></div>
          </div>

          <div className="lbl">Do you need any additional services?</div>
          <div className="field"><label>Would you like to insure your shipment?</label>
            <div className="modelrow">{[['no', 'No, I accept the carrier’s limited liability'], ['yes', 'Yes, insure my shipment']].map(([k, l]) => <button key={k} type="button" disabled={readOnly} className={v.insure === k ? 'on' : ''} onClick={() => up('insure', k)}>{l}</button>)}</div></div>
          {v.insure === 'yes' && <div className="field" style={{ maxWidth: 260 }}><label>Value to insure ($)</label>{inp(v.insured_value, (x) => up('insured_value', x), { type: 'number', min: 0 })}</div>}
          <div className="fr-parties">
            <div><div className="sm"><b>Pickup services</b></div>
              <div className="field"><label>Pickup location type · optional</label>{sel(v.pickup_location, (x) => up('pickup_location', x), LOCATION_TYPES)}</div>{checks('pickup_svc', PICKUP_SVC)}</div>
            <div><div className="sm"><b>Delivery services</b></div>
              <div className="field"><label>Delivery location type · optional</label>{sel(v.delivery_location, (x) => up('delivery_location', x), LOCATION_TYPES)}</div>{checks('delivery_svc', DELIVERY_SVC)}</div>
          </div>
          <div className="sm"><b>Shipment services</b></div>{checks('ship_svc', SHIP_SVC)}
        </>}
        <div className="field"><label>Anything else we should know</label><textarea rows={2} value={v.notes || ''} readOnly={readOnly} onChange={(e) => up('notes', e.target.value)} /></div>
        {err && <div className="msg err">{err}</div>}
        <div className="row"><button className="btn-sm" onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</button>{!readOnly && <button className="btn-sm primary" disabled={busy} onClick={save}>{busy ? 'Sending…' : 'Send request'}</button>}</div>
      </div>
    </div>
  );
}

// Requests sent before the LTL form (flat fields).
function LegacyDetails({ d }) {
  const rows = Object.entries(d).filter(([k, x]) => !k.startsWith('_') && k !== 'notes' && x !== '' && x != null && typeof x !== 'object');
  return <div className="invitegrid">{rows.map(([k, x]) => <div className="field" key={k}><label>{k.replace(/_/g, ' ')}</label><input readOnly value={String(x)} /></div>)}</div>;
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
