// Contracts (Derek, 2026-12-21): the first step for a deal's brand. Once the deal is accepted, ShipBay fills in what the
// agreements need, downloads the MSA and the Service Order & SLA as PDFs, has them signed elsewhere, and uploads the signed
// copies here. Until both signed copies are in (and, when the deal has an onboarding fee, the payment confirmation — step 3), the brand's other pages stay grayed out.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { contractDefaults, CONTRACT_REQUIRED, openContract } from '../contracts';
import { rateSchedule, openProposal } from '../proposal';

const SLOTS = [['contract_msa', 'Master Fulfillment Services Agreement', 'agreement', 'msa'], ['contract_so', 'Service Order & SLA', 'sla', 'so']];
// 3. Onboarding fee (Derek, 2026-12-21): when the deal has an onboarding fee, a confirmation that the onboarding payment link
// was paid has to be uploaded too before the brand becomes a client.
const PAY = ['onboarding_payment', 'Onboarding fee payment confirmation', 'other'];
const KEYS = [...SLOTS.map((s) => s[0]), PAY[0]];
const fmt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function DealContracts({ me }) {
  const [q, setQ] = useState(null); const [f, setF] = useState(null); const [docs, setDocs] = useState([]);
  const [msg, setMsg] = useState(null); const [busy, setBusy] = useState(false); const [rep, setRep] = useState(null);
  useEffect(() => { supabase.from('orgs').select('sales_rep').eq('id', me.org_id).maybeSingle().then(({ data }) => setRep(data?.sales_rep || null)); }, [me.org_id]);
  const load = async () => {
    const [{ data: qs }, { data: d }] = await Promise.all([
      supabase.from('quotes').select('*').eq('org_id', me.org_id).not('inputs->>deal_submitted_at', 'is', null).order('updated_at', { ascending: false }).limit(1),
      supabase.from('documents').select('*').eq('org_id', me.org_id).in('task_key', KEYS).order('created_at', { ascending: false }),
    ]);
    const row = qs?.[0] || false; setQ(row); setDocs(d || []);
    if (row) setF(contractDefaults(row));
  };
  useEffect(() => { load(); }, [me.org_id]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (q === null) return <div className="card"><div className="empty">Loading…</div></div>;
  if (!q) return <><Head rep={rep} /><div className="card"><div className="empty">There’s no deal behind this brand.</div></div></>;
  const accepted = !!q.decided_at && q.status === 'accepted';
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const missing = CONTRACT_REQUIRED.filter(([k]) => !String(f[k] ?? '').trim());
  const signedAt = q.inputs?.contract?.signed_at;
  const fee = Number(q.rates?.setup) || 0;
  const complete = (list) => SLOTS.every((s) => list.some((x) => x.task_key === s[0])) && (fee <= 0 || list.some((x) => x.task_key === PAY[0]));
  const saveDetails = async (extra = {}) => {
    const inputs = { ...q.inputs, contract: { ...q.inputs?.contract, ...f, ...extra } };
    const { error } = await supabase.from('quotes').update({ inputs }).eq('id', q.id);
    if (error) { setMsg({ kind: 'err', text: error.message }); return null; }
    setQ((x) => ({ ...x, inputs })); return inputs;
  };
  const download = async (kind) => {
    if (missing.length) return setMsg({ kind: 'err', text: `Fill in ${missing.map((m) => m[1].toLowerCase()).join(', ')} first.` });
    const inputs = await saveDetails({ generated_at: new Date().toISOString() }); if (!inputs) return;
    if (!openContract(kind, { ...q, inputs }, f, { print: true })) setMsg({ kind: 'err', text: 'Your browser blocked the new tab — allow pop-ups for this site and try again.' });
  };
  const latest = (key) => docs.find((d) => d.task_key === key);
  const upload = async (slot, file) => {
    if (!file) return;
    const isPay = slot[0] === PAY[0];
    const okType = isPay ? /\.(pdf|png|jpe?g|heic|webp)$/i.test(file.name) || /^(application\/pdf|image\/)/.test(file.type) : file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!okType) return setMsg({ kind: 'err', text: isPay ? 'Upload the payment confirmation as a PDF or an image.' : 'Please upload the signed copy as a PDF.' });
    setBusy(true); setMsg(null);
    const [key, label, kind] = slot;
    const path = `${me.org_id}/${key}/${crypto.randomUUID()}-${file.name.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
    const { error: upErr } = await supabase.storage.from('client-docs').upload(path, file, { contentType: file.type || 'application/pdf', upsert: false });
    if (upErr) { setBusy(false); return setMsg({ kind: 'err', text: upErr.message }); }
    const today = new Date().toISOString().slice(0, 10);
    const { error } = await supabase.from('documents').insert({ org_id: me.org_id, kind, title: `${label}${isPay ? '' : ' (signed)'} — ${f.legal_name || q.company}`, storage_path: path, mime: file.type || 'application/pdf', size_bytes: file.size, task_key: key, status: 'approved', signed_at: isPay ? null : today, uploaded_by: me.id, visible_to_client: true });
    if (error) { setBusy(false); return setMsg({ kind: 'err', text: error.message }); }
    const { data: d } = await supabase.from('documents').select('*').eq('org_id', me.org_id).in('task_key', KEYS).order('created_at', { ascending: false });
    setDocs(d || []);
    if (complete(d || []) && !signedAt) {
      await saveDetails({ signed_at: new Date().toISOString() });
      await supabase.from('sales_leads').update({ stage: 'signed', won_at: new Date().toISOString() }).eq('org_id', me.org_id);
      setMsg({ kind: 'ok', text: `Both signed copies${fee > 0 ? ' and the onboarding payment' : ''} are in. ${f.legal_name || q.company} is now a client — onboarding is open.` });
      me.onContractsSigned?.();
    } else { const left = [...SLOTS.filter((s) => !(d || []).some((x) => x.task_key === s[0])).map((s) => s[1]), ...(fee > 0 && !(d || []).some((x) => x.task_key === PAY[0]) ? ['the onboarding payment confirmation'] : [])]; setMsg({ kind: 'ok', text: `${label} uploaded.${left.length ? ` Still needed: ${left.join(', ')}.` : ''}` }); }
    setBusy(false);
  };
  const view = async (d) => {
    const { data, error } = await supabase.storage.from('client-docs').createSignedUrl(d.storage_path, 600);
    if (error) return setMsg({ kind: 'err', text: error.message });
    window.open(data.signedUrl, '_blank');
  };
  const Field = ({ k, label, type = 'text', wide, ph }) => (
    <div className="field" style={wide ? { gridColumn: '1 / -1' } : null}>
      <label>{label}{CONTRACT_REQUIRED.some(([r]) => r === k) ? '' : <span className="sm" style={{ color: 'var(--muted)' }}> · optional</span>}</label>
      {type === 'area' ? <textarea rows={3} style={{ width: '100%' }} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} placeholder={ph} /> : <input type={type} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} placeholder={ph} />}
    </div>);

  return (
    <>
      <Head signed={signedAt} rep={rep} />
      {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
      <QuoteCard q={q} onErr={(text) => setMsg({ kind: 'err', text })} />
      {!accepted ? <div className="card"><div className="empty">Accept the deal in the Deals tab first. The agreements are generated from the accepted deal.</div></div> : (
        <>
          <div className="card">
            <div className="cardhead"><h3>1. What the agreements need</h3></div>
            <div className="ad-pad" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '4px 20px' }}>
              {Field({ k: 'legal_name', label: 'Customer legal name', ph: 'e.g. Pure Root Beauty LLC' })}
              {Field({ k: 'address', label: 'Business address' })}
              {Field({ k: 'signer_name', label: 'Who signs for them' })}
              {Field({ k: 'signer_title', label: 'Their title' })}
              {Field({ k: 'email', label: 'Email', type: 'email' })}
              {Field({ k: 'phone', label: 'Phone' })}
              {Field({ k: 'go_live', label: 'Target go-live date', type: 'date' })}
              <div className="field"><label>Postage</label>
                <select style={{ width: '100%' }} value={f.postage} onChange={(e) => set('postage', e.target.value)}>
                  <option value="shipbay">ShipBay’s rates</option>
                  <option value="own">On their own carrier account</option>
                </select></div>
              <div className="field" style={{ gridColumn: '1 / -1' }}><label>We’re handling the initial freight transfer and will bill the client for it</label>
                <div className="modelrow">{[['yes', 'Yes'], ['no', 'No']].map(([v, l]) => <button type="button" key={v} className={f.freight === v ? 'on' : ''} onClick={() => set('freight', v)}>{l}</button>)}</div></div>
              {Field({ k: 'products', label: 'What they sell', wide: true })}
              {Field({ k: 'skus', label: 'Active SKUs', type: 'number' })}
              {Field({ k: 'units', label: 'Units coming in', type: 'number' })}
              {Field({ k: 'cartons', label: 'Cartons coming in', ph: 'e.g. 75 to 100' })}
              {Field({ k: 'orders', label: 'Orders / month', type: 'number' })}
              {Field({ k: 'peak_orders', label: 'Peak month orders', type: 'number' })}
              {Field({ k: 'retail_value', label: 'Inventory retail value ($)', type: 'number' })}
              {Field({ k: 'instructions', label: 'Special instructions for the Service Order', type: 'area', wide: true })}
            </div>
            <div className="ad-pad" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="btn-sm" onClick={async () => { if (await saveDetails()) setMsg({ kind: 'ok', text: 'Saved.' }); }}>Save details</button>
              {missing.length > 0 && <span className="sm" style={{ color: 'var(--muted)' }}>Still needed: {missing.map((m) => m[1]).join(', ')}</span>}
            </div>
          </div>
          <div className="card">
            <div className="cardhead"><h3>2. Download, sign, upload</h3></div>
            <div className="ad-pad sm" style={{ color: 'var(--muted)', paddingBottom: 0 }}>Each button opens the agreement with Save as PDF. Send both for signature with your e-sign service, then upload the signed PDFs.</div>
            <table className="contracts-tbl"><tbody>
              {SLOTS.map((s) => { const d = latest(s[0]); return (
                <tr key={s[0]}>
                  <td><b>{s[1]}</b></td>
                  <td><button className="btn-sm" disabled={busy} onClick={() => download(s[3])}>Download PDF</button></td>
                  <td>{d ? <><span className="statuspill ok">Signed copy in · {fmt(d.created_at)}</span> <button className="btn-xs" onClick={() => view(d)}>View</button></> : <span className="statuspill warn">Waiting for signed copy</span>}</td>
                  <td style={{ textAlign: 'right' }}><label className="btn-sm" style={{ cursor: busy ? 'default' : 'pointer' }}>{d ? 'Replace signed PDF' : 'Upload signed PDF'}<input type="file" accept="application/pdf,.pdf" hidden disabled={busy} onChange={(e) => { upload(s, e.target.files?.[0]); e.target.value = ''; }} /></label></td>
                </tr>); })}
            </tbody></table>
          </div>
          <div className="card">
            <div className="cardhead"><h3>3. Onboarding fee</h3><div className="spacer" />{fee > 0 && <b>${fee.toFixed(2)}</b>}</div>
            {fee <= 0 ? <div className="empty">No onboarding fee on this deal.</div> : (() => { const d = latest(PAY[0]); return (<>
              <div className="ad-pad" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'end' }}>
                <div className="field" style={{ margin: 0 }}><label>Onboarding payment link sent to the client <span className="sm" style={{ color: 'var(--muted)' }}>· optional</span></label><input value={f.payment_link ?? ''} onChange={(e) => set('payment_link', e.target.value)} placeholder="https://…" /></div>
                <button className="btn-sm" onClick={async () => { if (await saveDetails()) setMsg({ kind: 'ok', text: 'Saved.' }); }}>Save link</button>
              </div>
              <table className="contracts-tbl"><tbody><tr>
                <td><b>Payment confirmation</b><div className="sm" style={{ color: 'var(--muted)' }}>Receipt or screenshot showing the payment link was paid. PDF or image.</div></td>
                <td>{d ? <><span className="statuspill ok">Paid · confirmation in · {fmt(d.created_at)}</span> <button className="btn-xs" onClick={() => view(d)}>View</button></> : <span className="statuspill warn">Waiting for payment confirmation</span>}</td>
                <td style={{ textAlign: 'right' }}><label className="btn-sm" style={{ cursor: busy ? 'default' : 'pointer' }}>{d ? 'Replace confirmation' : 'Upload confirmation'}<input type="file" accept="application/pdf,.pdf,image/*" hidden disabled={busy} onChange={(e) => { upload(PAY, e.target.files?.[0]); e.target.value = ''; }} /></label></td>
              </tr></tbody></table></>); })()}
          </div>
        </>)}
    </>
  );
}

function Head({ signed, rep }) {
  return <div className="pagehead"><div>{rep && <div className="eyebrow">Sales rep <b>{rep}</b></div>}<h1>Contracts<span className="dot">.</span></h1></div>{signed && <span className="statuspill ok">Signed {fmt(signed)}</span>}</div>;
}

// The accepted deal's quote, shown above the contract details (Derek, 2026-12-21).
function QuoteCard({ q, onErr }) {
  const [open, setOpen] = useState(true);
  const groups = rateSchedule(q).groups;
  const view = () => { if (!openProposal(q)) onErr('Your browser blocked the new tab — allow pop-ups for this site and try again.'); };
  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="cardhead"><h3>The quote</h3><div className="spacer" />
        <button className="btn-sm" onClick={view}>View proposal</button>
        <button className="btn-sm" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Show'}</button></div>
      {open && (groups.length === 0 ? <div className="empty">No rates on this quote.</div> : (
        <div className="tablewrap"><table className="ordertable cv-table">
          <thead><tr><th>Fee</th><th className="n">Rate</th><th>Per</th></tr></thead>
          <tbody>{groups.map((g) => [<tr key={g.title} className="grp"><td colSpan={3}><b>{g.title}</b></td></tr>,
            ...g.rows.map((x, i) => <tr key={`${g.title}${i}`}><td>{x.label}</td><td className="n">{x.rate}</td><td>{x.unit || ''}</td></tr>)])}</tbody>
        </table></div>))}
    </div>);
}
