// Staff: per-client settings — brand, contacts, team, operations, addresses, notes.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { PortalModal } from './Onboarding';

const STATUS = [['onboarding', 'Onboarding'], ['active', 'Live'], ['paused', 'Paused'], ['churned', 'Churned']];
const GO_LIVE = [['on_time', 'On time'], ['at_risk', 'At risk'], ['delayed', 'Delayed'], ['on_hold', 'On hold'], ['complete', 'Complete']];
const TZ = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'];
const ADDR = ['name', 'line1', 'line2', 'city', 'state', 'zip', 'country', 'phone'];
const FIELDS = ['name', 'slug', 'status', 'founding_account', 'go_live_date', 'go_live_status', 'contact_name', 'contact_email', 'contact_phone', 'billing_email', 'ops_email', 'notify_low_stock', 'notify_daily_summary', 'cutoff_time', 'timezone', 'ships_saturday', 'packaging_rules', 'notes', 'sales_rep_id', 'sales_rep', 'sales_rep_phone', 'sales_rep_email', 'ops_manager', 'ops_manager_phone', 'ops_manager_email', 'warehouse_manager', 'warehouse_manager_phone', 'warehouse_manager_email', 'ship_from_address', 'return_address'];
const Text = ({ f, set, k, label, type = 'text', placeholder }) => (
  <div className="field"><label>{label}</label><input type={type} value={f[k] ?? ''} placeholder={placeholder || ''} onChange={(e) => set(k, e.target.value)} /></div>
);
const Addr = ({ f, setAddr, which, title }) => (
  <div className="addr">
    <div className="grouplabel">{title}</div>
    <div className="grid2">
      <div className="field"><label>Name / company</label><input value={f[which]?.name || ''} onChange={(e) => setAddr(which, 'name', e.target.value)} /></div>
      <div className="field"><label>Phone</label><input value={f[which]?.phone || ''} onChange={(e) => setAddr(which, 'phone', e.target.value)} /></div>
      <div className="field"><label>Address line 1</label><input value={f[which]?.line1 || ''} onChange={(e) => setAddr(which, 'line1', e.target.value)} /></div>
      <div className="field"><label>Line 2</label><input value={f[which]?.line2 || ''} onChange={(e) => setAddr(which, 'line2', e.target.value)} /></div>
      <div className="field"><label>City</label><input value={f[which]?.city || ''} onChange={(e) => setAddr(which, 'city', e.target.value)} /></div>
      <div className="grid3">
        <div className="field"><label>State</label><input value={f[which]?.state || ''} onChange={(e) => setAddr(which, 'state', e.target.value)} /></div>
        <div className="field"><label>ZIP</label><input value={f[which]?.zip || ''} onChange={(e) => setAddr(which, 'zip', e.target.value)} /></div>
        <div className="field"><label>Country</label><input value={f[which]?.country || 'US'} onChange={(e) => setAddr(which, 'country', e.target.value)} /></div>
      </div>
    </div>
  </div>
);
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

export default function ClientSettings() {
  const [orgs, setOrgs] = useState(null);
  const [sel, setSel] = useState(null);
  const load = async () => {
    const { data } = await supabase.from('orgs').select('*').order('name');
    setOrgs(data || []);
    setSel((s) => s ?? data?.[0]?.id ?? null);
  };
  useEffect(() => { load(); }, []);
  const current = (orgs || []).find((o) => o.id === sel);
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  // Delete a client (Derek, 2026-12-21): typing the name confirms. Quotes and the sales lead stay.
  const delClient = async (o) => {
    const typed = window.prompt(`This permanently deletes ${o.name} and everything on their account: orders, products, inventory, documents, invoices and onboarding. Their quotes and sales lead stay.\n\nType the client's name to confirm:`);
    if (typed == null) return;
    if (typed.trim().toLowerCase() !== o.name.trim().toLowerCase()) return setErr('The name didn’t match, so nothing was deleted.');
    setBusy(true); setErr(null);
    const { data, error } = await supabase.from('orgs').delete().eq('id', o.id).select('id');
    setBusy(false);
    if (error) return setErr(/foreign key|violates/i.test(error.message) ? `${o.name} has warehouse records (receiving or ShipHero) that can’t be removed from here, so they weren’t deleted. Set them to Churned instead.` : error.message);
    if (!data?.length) return setErr('That could not be deleted.');
    setSel(null); load();
  };

  return (
    <>
      <div className="pagehead"><div><h1>Client settings<span className="dot">.</span></h1><p className="sub">Everything about an account that isn’t a checklist step. Changes show up on the client’s side immediately.</p></div></div>
      <div className="onb">
        <div className="card">
          <div className="cardhead"><h3>Clients</h3><div className="spacer" /><span className="tag">{orgs?.length ?? 0}</span></div>
          {orgs === null ? <div className="empty">Loading…</div> : (
            <ul className="acctlist">
              {orgs.map((o) => (
                <li key={o.id}>
                  <button className={`acct ${o.id === sel ? 'active' : ''}`} onClick={() => setSel(o.id)}>
                    <div className="nm">{o.name}{o.founding_account && <span className="tag founding">founding</span>}{o.status === 'active' && <span className="tag live">live</span>}</div>
                    <div className="meta">{o.contact_name || '—'} · {o.contact_email || 'no email'}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {current ? <div>
          <SettingsForm key={current.id} org={current} onSaved={load} />
          <div className="card" style={{ marginTop: 18 }}>
            <div className="cardhead"><h3>Delete client</h3></div>
            <div className="ad-pad" style={{ display: 'flex', alignItems: 'center', gap: 16, justifyContent: 'space-between' }}>
              <span className="sm">Removes {current.name} and everything on their account for good. Their quotes and sales lead stay.</span>
              <button className="btn-sm danger" disabled={busy} onClick={() => delClient(current)}>Delete {current.name}</button>
            </div>
          </div>
        </div> : <div className="card"><div className="empty">Pick a client.</div></div>}
      </div>
      {err && <div className="msg err" style={{ marginTop: 16 }}>{err}</div>}
      <ProspectList />
    </>
  );
}

export function SettingsForm({ org, onSaved }) {
  const pick = (o) => Object.fromEntries(FIELDS.map((k) => [k, o[k] ?? (k.endsWith('_address') ? {} : k.startsWith('notify') || k === 'ships_saturday' || k === 'founding_account' ? false : '')]));
  const [f, setF] = useState(() => pick(org));
  const [saved, setSaved] = useState(pick(org));
  const [busy, setBusy] = useState(false);
  const [portalOpen, setPortalOpen] = useState(false);
  const [msg, setMsg] = useState(null);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const setAddr = (which, k, v) => setF((s) => ({ ...s, [which]: { ...(s[which] || {}), [k]: v } }));
  // Assign the client to a sales rep (Derek, 2026-12-21): the rep's name and email fill in from their profile, and the
  // client shows under that rep's My Clients. The phone stays editable.
  const [reps, setReps] = useState([]);
  useEffect(() => { supabase.from('profiles').select('id, full_name, email, role').in('role', ['shipbay_admin', 'shipbay_sales']).order('full_name').then(({ data }) => setReps(data || [])); }, []);
  const pickRep = (id) => { const r = reps.find((x) => x.id === id); setF((s) => ({ ...s, sales_rep_id: id || null, sales_rep: r ? r.full_name || r.email : '', sales_rep_email: r ? r.email : '', sales_rep_phone: r && r.id === s.sales_rep_id ? s.sales_rep_phone : (r ? '' : s.sales_rep_phone) })); };

  const save = async () => {
    setBusy(true); setMsg(null);
    const patch = { ...f };
    for (const k of ['go_live_date', 'cutoff_time', 'contact_email', 'billing_email', 'ops_email', 'contact_phone', 'packaging_rules', 'notes']) if (patch[k] === '') patch[k] = null;
    if (!patch.name.trim()) { setBusy(false); return setMsg({ kind: 'err', text: 'The brand name can’t be empty.' }); }
    patch.slug = slugify(patch.slug || patch.name);
    if (patch.sales_rep_id === '') patch.sales_rep_id = null;
    const { error } = await supabase.from('orgs').update(patch).eq('id', org.id);
    if (!error && patch.sales_rep_id && patch.sales_rep_id !== saved.sales_rep_id) await supabase.from('sales_leads').update({ assigned_to: patch.sales_rep_id }).eq('org_id', org.id);
    setBusy(false);
    if (error) return setMsg({ kind: 'err', text: error.message.includes('orgs_slug_key') ? 'That URL slug is already used by another client.' : error.message });
    setSaved(f); setMsg({ kind: 'ok', text: 'Saved.' }); onSaved();
  };

  return (
    <div className="card settings">
      <div className="cardhead sticky">
        <h3>{saved.name}</h3>
        <div className="spacer" />
        {msg && <span className={`inlinemsg ${msg.kind}`}>{msg.text}</span>}
        {dirty && <button className="btn-sm" onClick={() => setF(saved)}>Discard</button>}
        <button className="btn-sm primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>

      <section className="portalsec">
        <h4>Portal login</h4>
        <div className="portalrow">
          <div>{org.portal_user_id
            ? <><b>{org.contact_email}</b> has a shipbay.dashboard login (created {new Date(org.portal_created_at).toLocaleDateString()}){org.portal_invited_at ? <> · welcome email sent {new Date(org.portal_invited_at).toLocaleDateString()}</> : <> · <span className="neg">welcome email not sent yet</span></>}</>
            : <>No portal login yet. Creating one emails <b>{org.contact_email || 'their contact email'}</b> a temporary password.</>}</div>
          <button className={`btn-sm ${org.portal_user_id ? '' : 'primary'}`} onClick={() => setPortalOpen(true)}>{org.portal_user_id ? 'Reset password & resend' : 'Create login & send'}</button>
        </div>
        {portalOpen && <PortalModal org={org} onClose={() => { setPortalOpen(false); onSaved(); }} />}
      </section>
      <section>
        <h4>Brand</h4>
        <div className="grid2">
          <Text f={f} set={set} k="name" label="Brand name" />
          <div className="field"><label>Portal URL slug</label><input value={f.slug} onChange={(e) => set('slug', e.target.value)} onBlur={(e) => set('slug', slugify(e.target.value))} /></div>
          <div className="field"><label>Account status</label><select value={f.status} onChange={(e) => set('status', e.target.value)}>{STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <label className="check"><input type="checkbox" checked={!!f.founding_account} onChange={(e) => set('founding_account', e.target.checked)} /> Founding account</label>
          <Text f={f} set={set} k="go_live_date" label="Est. go-live date" type="date" />
          <div className="field"><label>Go-live status</label><select value={f.go_live_status} onChange={(e) => set('go_live_status', e.target.value)}>{GO_LIVE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        </div>
      </section>

      <section>
        <h4>Primary contact</h4>
        <div className="grid3">
          <Text f={f} set={set} k="contact_name" label="Name" />
          <Text f={f} set={set} k="contact_email" label="Email (portal login)" type="email" />
          <Text f={f} set={set} k="contact_phone" label="Phone" />
        </div>
        <div className="grid2">
          <Text f={f} set={set} k="billing_email" label="Billing / AP email" type="email" placeholder="defaults to the contact email" />
          <Text f={f} set={set} k="ops_email" label="Operations email" type="email" placeholder="daily summaries and exceptions" />
        </div>
        <div className="checks">
          <label className="check"><input type="checkbox" checked={!!f.notify_low_stock} onChange={(e) => set('notify_low_stock', e.target.checked)} /> Low-stock alerts</label>
          <label className="check"><input type="checkbox" checked={!!f.notify_daily_summary} onChange={(e) => set('notify_daily_summary', e.target.checked)} /> Daily shipping summary</label>
        </div>
      </section>

      <section>
        <h4>shipbay team on this account</h4>
        <div className="grid3">
          <div className="field"><label>Sales rep</label>
            <select value={f.sales_rep_id || ''} onChange={(e) => pickRep(e.target.value)}>
              <option value="">Not assigned</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.full_name || r.email}</option>)}
              {f.sales_rep_id && !reps.some((r) => r.id === f.sales_rep_id) && <option value={f.sales_rep_id}>{f.sales_rep || 'Current rep'}</option>}
            </select></div>
          <Text f={f} set={set} k="sales_rep_phone" label="Phone" />
          <Text f={f} set={set} k="sales_rep_email" label="Email" type="email" />
          <Text f={f} set={set} k="ops_manager" label="Account Operations Manager" />
          <Text f={f} set={set} k="ops_manager_phone" label="Phone" />
          <Text f={f} set={set} k="ops_manager_email" label="Email" type="email" />
          <Text f={f} set={set} k="warehouse_manager" label="Warehouse Manager" />
          <Text f={f} set={set} k="warehouse_manager_phone" label="Phone" />
          <Text f={f} set={set} k="warehouse_manager_email" label="Email" type="email" />
        </div>
      </section>

      <section>
        <h4>Operations</h4>
        <div className="grid3">
          <Text f={f} set={set} k="cutoff_time" label="Same-day cutoff" type="time" />
          <div className="field"><label>Time zone</label><select value={f.timezone || 'America/New_York'} onChange={(e) => set('timezone', e.target.value)}>{TZ.map((z) => <option key={z} value={z}>{z.replace('America/', '').replace('_', ' ')}</option>)}</select></div>
          <label className="check" style={{ alignSelf: 'end', marginBottom: 16 }}><input type="checkbox" checked={!!f.ships_saturday} onChange={(e) => set('ships_saturday', e.target.checked)} /> Ships Saturdays</label>
        </div>
        <div className="field"><label>Packaging rules (shown to packers)</label><textarea rows={3} value={f.packaging_rules || ''} onChange={(e) => set('packaging_rules', e.target.value)} placeholder="e.g. tissue wrap every item, include thank-you card, no branded tape on wholesale" /></div>
      </section>

      <section>
        <h4>Addresses</h4>
        <div className="grid2 addrs">
          <Addr f={f} setAddr={setAddr} which="ship_from_address" title="Ship-from (on labels)" />
          <Addr f={f} setAddr={setAddr} which="return_address" title="Returns go to" />
        </div>
      </section>

      <section>
        <h4>Internal notes</h4>
        <div className="field"><textarea rows={4} value={f.notes || ''} onChange={(e) => set('notes', e.target.value)} placeholder="Only shipbay staff see this." /></div>
      </section>
    </div>
  );
}

// Prospects (Derek, 2026-12-21): companies with a quote that aren't clients yet. Deleting one removes all of its quotes.
function ProspectList() {
  const [rows, setRows] = useState(null); const [msg, setMsg] = useState(null);
  const load = () => supabase.from('quotes').select('id, company, status, inputs, updated_at').is('org_id', null).eq('internal_only', false).order('updated_at', { ascending: false })
    .then(({ data, error }) => {
      if (error) { setMsg({ kind: 'err', text: error.message }); setRows([]); return; }
      const by = new Map();
      for (const q of data || []) { const k = (q.company || '').trim().toLowerCase() || '(no company)'; if (!by.has(k)) by.set(k, { name: q.company || '(no company)', ids: [], latest: q }); by.get(k).ids.push(q.id); }
      setRows([...by.values()]);
    });
  useEffect(() => { load(); }, []);
  const del = async (p) => {
    if (!window.confirm(`Delete the prospect ${p.name}? This removes its ${p.ids.length === 1 ? 'quote' : `${p.ids.length} quotes`} for good.`)) return;
    const { data, error } = await supabase.from('quotes').delete().in('id', p.ids).select('id');
    if (error) return setMsg({ kind: 'err', text: error.message });
    setMsg({ kind: 'ok', text: `${p.name} deleted (${data?.length || 0} ${data?.length === 1 ? 'quote' : 'quotes'}).` }); load();
  };
  return (
    <div className="card" style={{ marginTop: 24 }}>
      <div className="cardhead"><h3>Prospects</h3></div>
      {msg && <div className={`msg ${msg.kind}`} style={{ margin: 12 }}>{msg.text}</div>}
      {rows === null ? <div className="empty">Loading…</div> : rows.length === 0 ? <div className="empty">No prospects.</div> : (
        <div className="tablewrap"><table className="ordertable cv-table">
          <thead><tr><th>Company</th><th>Quotes</th><th>Stage</th><th /></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.name}><td><b>{p.name}</b></td><td>{p.ids.length}</td><td>{p.latest.inputs?.deal_submitted_at ? 'Deal submitted' : p.latest.status}</td>
              <td style={{ textAlign: 'right' }}><button className="btn-sm danger" onClick={() => del(p)}>Delete</button></td></tr>))}</tbody>
        </table></div>)}
    </div>);
}
