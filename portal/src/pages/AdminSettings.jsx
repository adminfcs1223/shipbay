// Admin settings — manage every login (shipbay admins only): add staff or client users, reset passwords, deactivate.
import { useEffect, useMemo, useState } from 'react';
import { supabase, fn } from '../lib';
import { useBrands } from '../shared';
import Cameras from './Cameras';
import BillingSettings from './BillingSettings';
import ShipHero from '../ShipHero';

const ROLES = [['shipbay_admin', 'ShipBay admin', 'Everything, including this page'], ['shipbay_staff', 'ShipBay staff', 'Warehouse screens and client accounts'], ['shipbay_sales', 'Sales', 'Their own prospects, deals and clients'], ['prep_station', 'Prep station', 'A shared computer on the floor. Opens with a PIN: warehouse screens and a read-only dashboard, no prices or billing'], ['client_admin', 'Client admin', 'A brand’s portal: orders, documents, settings'], ['client_user', 'Client user', 'A brand’s portal, read-only']];
const OTHER = { shipbay_setter: 'Appointment setter' };
const LOCKS = [5, 10, 15, 30, 60, 120];
const roleLabel = (r) => OTHER[r] || ROLES.find((x) => x[0] === r)?.[1] || r;

export default function AdminSettings({ me }) {
  const [users, setUsers] = useState(null);
  const [orgs] = useBrands();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [cred, setCred] = useState(null);   // { email, password, mail } shown once
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = async () => { const { data } = await supabase.from('profiles').select('*').order('role').order('full_name'); setUsers(data || []); };
  useEffect(() => { load(); }, []);
  const orgName = (id) => (orgs || []).find((o) => o.id === id)?.name || '';
  const list = useMemo(() => (users || []).filter((u) => u.role !== 'wms_employee').filter((u) => !q || [u.full_name, u.email, roleLabel(u.role), orgName(u.org_id)].filter(Boolean).some((s) => s.toLowerCase().includes(q.toLowerCase()))), [users, q, orgs]);

  const reset = async (u) => {
    if (!window.confirm(`Reset ${u.email}’s password? Their current one stops working immediately.`)) return;
    setBusy(u.id);
    const r = await fn('admin-users', { action: 'reset', user_id: u.id, send_email: window.confirm('Email them the new password? (Cancel = show it to you only)') });
    setBusy(null);
    if (r.error) return setMsg({ kind: 'err', text: r.error });
    setCred(r);
  };
  const setActive = async (u, active) => {
    if (!active && !window.confirm(`Deactivate ${u.email}? They won’t be able to sign in until you turn them back on.`)) return;
    setBusy(u.id);
    const r = await fn('admin-users', { action: 'set_active', user_id: u.id, active });
    setBusy(null);
    if (r.error) return setMsg({ kind: 'err', text: r.error });
    load();
  };

  if (me?.role !== 'shipbay_admin') return <div className="card"><div className="empty">Only shipbay admins can manage users.</div></div>;
  return (
    <>
      <div className="pagehead">
        <div><h1>Admin settings<span className="dot">.</span></h1><p className="sub">Every login to shipbay.dashboard — staff and clients. Add a user, reset a password, switch someone off.</p></div>
        <div className="glance">
          <div><small>Staff</small><b>{(users || []).filter((u) => u.role.startsWith('shipbay') && u.active !== false).length}</b></div>
          <div><small>Prep stations</small><b>{(users || []).filter((u) => u.role === 'prep_station' && u.active !== false).length}</b></div>
          <div><small>WMS employees</small><b>{(users || []).filter((u) => u.employee_no != null && u.active !== false).length}</b></div>
          <div><small>Client users</small><b>{(users || []).filter((u) => u.role.startsWith('client') && u.active !== false).length}</b></div>
          <div><small>Inactive</small><b>{(users || []).filter((u) => u.active === false).length}</b></div>
        </div>
      </div>
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}
      <div className="opsbar">
        <input className="search" type="search" name="user-filter" autoComplete="off" placeholder="Search name, email, role, brand…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="spacer" />
        <button className="btn-sm primary" onClick={() => setAdding(true)}>+ Add user</button>
      </div>
      <div className="card">
        {users === null ? <div className="empty">Loading…</div> : (
          <div className="tablewrap"><table className="ordertable users">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Brand</th><th>Last seen</th><th>Status</th><th /></tr></thead>
            <tbody>{list.map((u) => (
              <tr key={u.id} className={u.active === false ? 'muted' : ''}>
                <td><b>{u.full_name || '—'}</b>{u.id === me.id && <span className="sm"> (you)</span>}{u.phone && <div className="sm">{u.phone}</div>}</td>
                <td>{u.email}</td>
                <td><span className={`pill ${u.role === 'shipbay_admin' ? 'connected' : ''}`}>{roleLabel(u.role)}</span></td>
                <td>{u.org_id ? orgName(u.org_id) : <span className="sm">—</span>}</td>
                <td className="sm">{u.last_seen_at ? new Date(u.last_seen_at).toLocaleString() : 'never'}</td>
                <td><span className={`statuspill ${u.active === false ? 'bad' : 'ok'}`}>{u.active === false ? 'Inactive' : 'Active'}</span></td>
                <td className="n" style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn-xs" onClick={() => setEditing(u)}>Edit</button>{' '}
                  {u.role !== 'prep_station' && <><button className="btn-xs" disabled={busy === u.id} onClick={() => reset(u)}>Reset password</button>{' '}</>}
                  {u.id !== me.id && (u.active === false ? <button className="btn-xs" disabled={busy === u.id} onClick={() => setActive(u, true)}>Reactivate</button> : <button className="btn-xs" disabled={busy === u.id} onClick={() => setActive(u, false)}>Deactivate</button>)}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <ShipHero say={setMsg} />
      <Cameras say={setMsg} />

      {adding && <UserModal orgs={orgs || []} onClose={() => setAdding(false)} onDone={(r) => { setAdding(false); load(); if (r.station) setMsg({ kind: 'ok', text: `${r.email} is ready. Sign in once on the prep computer with that email and password, then open it with the PIN.` }); else if (r.password) setCred(r); else setMsg({ kind: 'ok', text: `${r.email} is ready with the password you typed.` }); }} />}
      {editing && <UserModal user={editing} orgs={orgs || []} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load(); setMsg({ kind: 'ok', text: 'Saved.' }); }} />}
      {cred && (
        <div className="overlay" onClick={() => setCred(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Login details<span className="dot">.</span></h3>
            <p className="lead">Shown once — copy them now. {cred.mail?.ok ? 'They’ve also been emailed.' : cred.mail?.error ? `Email failed: ${cred.mail.error}` : 'Not emailed.'}</p>
            <div className="credbox"><div><small>Sign in at</small><b>auth.shipbay3pl.com</b></div><div><small>Email</small><b>{cred.email}</b></div><div><small>Temporary password</small><b className="mono">{cred.password}</b></div></div>
            <div className="actions"><button className="btn-sm" onClick={() => navigator.clipboard?.writeText(`Sign in: https://auth.shipbay3pl.com\nEmail: ${cred.email}\nTemporary password: ${cred.password}`)}>Copy</button><button className="btn-sm primary" onClick={() => setCred(null)}>Done</button></div>
          </div>
        </div>
      )}
      <BillingSettings me={me} />
    </>
  );
}

function UserModal({ user, orgs, onClose, onDone }) {
  const [f, setF] = useState({ full_name: user?.full_name || '', email: user?.email || '', phone: user?.phone || '', role: user?.role || 'shipbay_staff', org_id: user?.org_id || '', send_email: true, password: '', pin: '', lock_after_min: user ? '' : '10' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const station = f.role === 'prep_station'; const fresh = station && user?.role !== 'prep_station'; const minPw = station ? 6 : 10;
  const client = f.role.startsWith('client');
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (f.password && f.password.length < minPw) return setErr(`The password needs at least ${minPw} characters.`);
    if (station && (fresh || f.pin) && !/^\d{6}$/.test(f.pin)) return setErr('The PIN is 6 digits.');
    setBusy(true);
    const extra = { ...(f.password ? { password: f.password } : {}), ...(station ? { ...(f.pin ? { pin: f.pin } : {}), ...(f.lock_after_min ? { lock_after_min: Number(f.lock_after_min) } : {}) } : {}) };
    const r = user
      ? await fn('admin-users', { action: 'update', user_id: user.id, full_name: f.full_name, phone: f.phone, role: f.role, org_id: client ? f.org_id : null, ...extra })
      : await fn('admin-users', { action: 'create', email: f.email, full_name: f.full_name, phone: f.phone, role: f.role, org_id: client ? f.org_id : null, send_email: f.send_email && !station && !f.password, ...extra });
    setBusy(false);
    if (r.error) return setErr(r.error);
    onDone(r);
  };
  return (
    <div className="overlay" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>{user ? 'Edit user' : 'Add user'}<span className="dot">.</span></h3>
        <div className="grid2">
          <div className="field"><label>Full name</label><input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} autoFocus /></div>
          <div className="field"><label>Phone</label><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        </div>
        <div className="field"><label>Email {user && <span className="sm">(can’t change — add a new user instead)</span>}</label><input type="email" required value={f.email} disabled={!!user} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <div className="lbl">Role</div>
        <div className="chanlist">
          {ROLES.map(([k, l, d]) => <label key={k} className={f.role === k ? 'on' : ''}><input type="radio" name="role" checked={f.role === k} onChange={() => setF({ ...f, role: k })} /><div><b>{l}</b><div className="d">{d}</div></div></label>)}
        </div>
        {client && <div className="field"><label>Brand</label><select required value={f.org_id} onChange={(e) => setF({ ...f, org_id: e.target.value })}><option value="">— choose —</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>}
        <div className={station ? 'grid2' : ''}>
          <div className="field"><label>{user ? 'New password' : 'Password'} {!fresh && <span className="sm">{user ? '(leave blank to keep the current one)' : '(leave blank and one is made for you)'}</span>}</label><input type="password" autoComplete="new-password" required={fresh} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder={`At least ${minPw} characters`} /></div>
          {station && <div className="field"><label>{fresh ? 'PIN' : 'New PIN'} {!fresh && <span className="sm">(leave blank to keep it)</span>}</label><input type="password" inputMode="numeric" autoComplete="off" required={fresh} maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '') })} placeholder="6 digits" /></div>}
        </div>
        {station && <div className="field"><label>Lock the screen after</label><select value={f.lock_after_min} onChange={(e) => setF({ ...f, lock_after_min: e.target.value })}>{user && <option value="">Keep as it is</option>}{LOCKS.map((n) => <option key={n} value={n}>{n} minutes without a touch, key or scan</option>)}</select></div>}
        {err && <div className="msg err">{err}</div>}
        {!user && !station && !f.password && <label className="chk" style={{ margin: '4px 0 10px' }}><input type="checkbox" checked={f.send_email} onChange={(e) => setF({ ...f, send_email: e.target.checked })} /> Email them their login details (you’ll see the password here too)</label>}
        <div className="actions"><button type="button" className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy}>{busy ? 'Saving…' : user ? 'Save' : 'Create login'}</button></div>
      </form>
    </div>
  );
}
