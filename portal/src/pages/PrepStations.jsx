// Prep stations (Derek, 2026-12-22), under Users in Admin settings: the shared computers on the floor, the people who open them with
// their own PIN, and what a warehouse manager and a packer can do. The server checks all of it (station_* functions, `wms`).
import { useEffect, useState } from 'react';
import { supabase, fn } from '../lib';

const ROLE = { manager: 'Warehouse manager', packer: 'Packer' };
const LOCKS = [5, 10, 15, 30, 60, 120];
const PERMS = [['receive', 'Receive deliveries'], ['scan', 'Scan cartons out and put them back'], ['pack', 'Log packed boxes'], ['move', 'Move stock between shelves'], ['close', 'Close a delivery (logs the receiving charge)'], ['products', 'Add products and kits, edit carton codes'], ['undo_any', 'Undo anyone’s scans, not just their own']];
const seen = (t) => (t ? new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');
const digits = (v) => v.replace(/\D/g, '').slice(0, 6);
const rpc = async (name, args) => { const { data, error } = await supabase.rpc(name, args); return error ? { error: error.message } : { data }; };

export default function PrepStations({ say, onChange }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [station, setStation] = useState(null); const [person, setPerson] = useState(null); const [busy, setBusy] = useState(null);
  const load = async () => { const r = await rpc('station_admin_list'); if (r.error) setErr(r.error); else { setErr(''); setD(r.data); } };
  useEffect(() => { load(); }, []);
  const done = (text) => { setStation(null); setPerson(null); load(); onChange?.(); if (text) say({ kind: 'ok', text }); };
  const fail = (e) => say({ kind: 'err', text: e });
  const personActive = async (p) => { setBusy(p.id); const r = await rpc('station_person_save', { p_id: p.id, p_name: p.name, p_role: p.role, p_stations: p.station_ids, p_pin: null, p_active: !p.active }); setBusy(null); if (r.error) fail(r.error); else load(); };
  const stationActive = async (s) => {
    if (s.active && !window.confirm(`Turn off ${s.name || s.email}? Its screen closes and it can't sign in until you turn it back on.`)) return;
    setBusy(s.id); const r = await fn('admin-users', { action: 'set_active', user_id: s.id, active: !s.active }); setBusy(null); if (r.error) fail(r.error); else done();
  };
  const unlock = async (s) => { setBusy(s.id); const r = await rpc('station_save', { p_station: s.id, p_lock: null, p_shared_pin: null }); setBusy(null); if (r.error) fail(r.error); else done(`${s.name || s.email} is unlocked. Try the PIN again.`); };
  const toggle = async (role, perm) => {
    const was = d.roles; const can = was[role].includes(perm) ? was[role].filter((x) => x !== perm) : [...was[role], perm];
    setD({ ...d, roles: { ...was, [role]: can } }); setBusy('roles');
    const r = await rpc('station_role_save', { p_role: role, p_can: can }); setBusy(null); if (r.error) { setD((x) => ({ ...x, roles: was })); fail(r.error); }
  };
  const nameOf = (id) => { const s = d.stations.find((x) => x.id === id); return s ? s.name || s.email : 'a removed station'; };

  return (
    <div data-testid="prep">
      <div className="pagehead" style={{ marginTop: 34, marginBottom: 14 }}><div><h2>Prep stations<span className="dot">.</span></h2><p className="sub">A station is a shared computer signed in with its own email and password. Each person opens it with their own PIN, and their name goes on every scan.</p></div></div>
      {err && <div className="msg err">{err}</div>}
      {!d ? !err && <div className="card"><div className="empty">Loading…</div></div> : (
        <div className="ps-stack">
          <div className="card">
            <div className="cardhead"><h3>Stations</h3><div style={{ flex: 1 }} /><button className="btn-sm primary" onClick={() => setStation({})} data-testid="add-station">+ Add station</button></div>
            {d.stations.length ? <div className="tablewrap"><table className="ordertable"><thead><tr><th>Station</th><th>Sign-in email</th><th>Locks after</th><th>Shared PIN</th><th>Last opened</th><th>Status</th><th /></tr></thead>
              <tbody>{d.stations.map((s) => <tr key={s.id} className={s.active ? '' : 'muted'}><td><b>{s.name || '—'}</b></td><td>{s.email}</td><td>{s.lock_after_min} min</td><td>{s.shared_pin ? 'Yes' : 'No'}</td><td className="sm">{seen(s.last_open_at)}</td>
                <td><span className={`statuspill ${!s.active || s.locked ? 'bad' : 'ok'}`}>{!s.active ? 'Off' : s.locked ? 'Locked, wrong PINs' : 'On'}</span></td>
                <td className="n" style={{ whiteSpace: 'nowrap' }}>{s.locked && <><button className="btn-xs" disabled={busy === s.id} onClick={() => unlock(s)}>Unlock</button>{' '}</>}<button className="btn-xs" onClick={() => setStation(s)}>Edit</button>{' '}<button className="btn-xs" disabled={busy === s.id} onClick={() => stationActive(s)}>{s.active ? 'Turn off' : 'Turn on'}</button></td></tr>)}</tbody></table></div>
              : <div className="empty">No stations yet. Add one for the prep area.</div>}
          </div>
          <div className="card">
            <div className="cardhead"><h3>People</h3><div style={{ flex: 1 }} /><button className="btn-sm primary" onClick={() => setPerson({})} data-testid="add-person">+ Add person</button></div>
            {d.people.length ? <div className="tablewrap"><table className="ordertable"><thead><tr><th>Name</th><th>Role</th><th>Stations</th><th>Last opened</th><th>Status</th><th /></tr></thead>
              <tbody>{d.people.map((p) => <tr key={p.id} className={p.active ? '' : 'muted'}><td><b>{p.name}</b></td><td><span className={`pill ${p.role === 'manager' ? 'connected' : ''}`}>{ROLE[p.role]}</span></td><td>{p.station_ids ? p.station_ids.map(nameOf).join(', ') : 'All'}</td><td className="sm">{seen(p.last_open_at)}</td>
                <td><span className={`statuspill ${p.active ? 'ok' : 'bad'}`}>{p.active ? 'On' : 'Off'}</span></td>
                <td className="n" style={{ whiteSpace: 'nowrap' }}><button className="btn-xs" onClick={() => setPerson(p)}>Edit or new PIN</button>{' '}<button className="btn-xs" disabled={busy === p.id} onClick={() => personActive(p)}>{p.active ? 'Turn off' : 'Turn on'}</button></td></tr>)}</tbody></table></div>
              : <div className="empty">Nobody yet. Add your warehouse manager and packers, each with a PIN.</div>}
          </div>
          <div className="card">
            <div className="cardhead"><h3>What each role can do</h3></div>
            <div className="tablewrap"><table className="ordertable ps-roles"><thead><tr><th>On the warehouse screens</th><th>{ROLE.manager}</th><th>{ROLE.packer}</th></tr></thead>
              <tbody>{PERMS.map(([k, l]) => <tr key={k}><td>{l}</td>{['manager', 'packer'].map((r) => <td key={r}><input type="checkbox" aria-label={`${ROLE[r]}: ${l}`} checked={d.roles[r].includes(k)} disabled={busy === 'roles'} onChange={() => toggle(r, k)} data-testid={`${r}-${k}`} /></td>)}</tr>)}</tbody></table></div>
            <div className="sm" style={{ paddingTop: 12 }}>Changes save as you tick them and apply right away. Both roles can see deliveries, stock, drops and activity, and undo their own scans. Neither sees prices or billing.</div>
          </div>
        </div>
      )}
      {station && <StationModal s={station} onClose={() => setStation(null)} onDone={done} />}
      {person && <PersonModal p={person} stations={d.stations} onClose={() => setPerson(null)} onDone={done} />}
    </div>
  );
}

function StationModal({ s, onClose, onDone }) {
  const isNew = !s.id; const [f, setF] = useState({ name: s.name || '', email: s.email || '', password: '', lock: String(s.lock_after_min || 10), pin: '', clear: false }); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if ((isNew || f.password) && f.password.length < 6) return setErr('The password needs at least 6 characters.');
    if (f.pin && f.pin.length !== 6) return setErr('The shared PIN is 6 digits.');
    setBusy(true); let r;
    if (isNew) r = await fn('admin-users', { action: 'create', role: 'prep_station', email: f.email, full_name: f.name, password: f.password, lock_after_min: Number(f.lock), send_email: false });
    else {
      r = await rpc('station_save', { p_station: s.id, p_lock: Number(f.lock), p_shared_pin: f.clear ? '' : f.pin || null });
      if (!r.error && (f.name !== (s.name || '') || f.password)) r = await fn('admin-users', { action: 'update', user_id: s.id, full_name: f.name, ...(f.password ? { password: f.password } : {}) });
    }
    if (isNew && !r.error && f.pin) { // the station exists now: a refused shared PIN is said, not lost
      const x = await rpc('station_save', { p_station: r.user_id, p_lock: null, p_shared_pin: f.pin });
      if (x.error) { setBusy(false); return onDone(`${f.name || f.email} was created, but the shared PIN did not save: ${x.error}`); }
    }
    setBusy(false); if (r.error) return setErr(r.error);
    return onDone(isNew ? `${f.name || f.email} is ready. Sign in once on that computer with its email and password; after that a PIN opens it.` : 'Saved.');
  };
  return (
    <div className="overlay" onClick={onClose}><form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} data-testid="station-form">
      <h3>{isNew ? 'Add station' : 'Edit station'}<span className="dot">.</span></h3>
      <div className="field"><label>Station name</label><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Prep 1" autoFocus /></div>
      <div className="field"><label>Sign-in email</label><input type="email" required disabled={!isNew} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="prep1@shipbay3pl.com" autoComplete="off" /></div>
      <div className="field"><label>{isNew ? 'Password' : 'New password'} {!isNew && <span className="sm">(leave blank to keep it)</span>}</label><input type="password" required={isNew} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="At least 6 characters" /></div>
      <div className="grid2">
        <div className="field"><label>Lock the screen after</label><select value={f.lock} onChange={(e) => setF({ ...f, lock: e.target.value })}>{[...new Set([...LOCKS, Number(f.lock)])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} idle minutes</option>)}</select></div>
        <div className="field"><label>{s.shared_pin ? 'New shared PIN' : 'Shared PIN'} <span className="sm">(optional)</span></label><input type="password" inputMode="numeric" autoComplete="off" disabled={f.clear} value={f.pin} onChange={(e) => setF({ ...f, pin: digits(e.target.value) })} placeholder="6 digits" /></div>
      </div>
      {s.shared_pin && <label className="chk" style={{ margin: '0 0 10px' }}><input type="checkbox" checked={f.clear} onChange={(e) => setF({ ...f, clear: e.target.checked, pin: '' })} /> Take the shared PIN away</label>}
      <p className="sm" style={{ marginBottom: 12 }}>A shared PIN opens the station as a packer and puts the station’s name on scans. Leave it off to always know who did what.</p>
      {err && <div className="msg err">{err}</div>}
      <div className="actions"><button type="button" className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Create station' : 'Save'}</button></div>
    </form></div>
  );
}

function PersonModal({ p, stations, onClose, onDone }) {
  const isNew = !p.id; const [f, setF] = useState({ name: p.name || '', role: p.role || 'packer', all: !p.station_ids, ids: p.station_ids || [], pin: '' }); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if ((isNew || f.pin) && f.pin.length !== 6) return setErr('The PIN is 6 digits.');
    if (!f.all && !f.ids.length) return setErr('Pick at least one station.');
    setBusy(true); const r = await rpc('station_person_save', { p_id: p.id || null, p_name: f.name, p_role: f.role, p_stations: f.all ? null : f.ids, p_pin: f.pin || null, p_active: isNew ? true : p.active }); setBusy(false);
    if (r.error) return setErr(r.error);
    return onDone(isNew ? `${f.name} can open ${f.all ? 'any station' : 'their stations'} with that PIN.` : 'Saved.');
  };
  return (
    <div className="overlay" onClick={onClose}><form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} data-testid="person-form">
      <h3>{isNew ? 'Add person' : 'Edit person'}<span className="dot">.</span></h3>
      <div className="field"><label>Name</label><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></div>
      <div className="lbl">Role</div>
      <div className="chanlist">{Object.entries(ROLE).map(([k, l]) => <label key={k} className={f.role === k ? 'on' : ''}><input type="radio" name="prole" checked={f.role === k} onChange={() => setF({ ...f, role: k })} /><div><b>{l}</b></div></label>)}</div>
      <div className="field"><label>{isNew ? 'PIN' : 'New PIN'} {!isNew && <span className="sm">(leave blank to keep it)</span>}</label><input type="password" inputMode="numeric" autoComplete="off" required={isNew} value={f.pin} onChange={(e) => setF({ ...f, pin: digits(e.target.value) })} placeholder="6 digits, different for each person" /></div>
      <label className="chk" style={{ margin: '0 0 8px' }}><input type="checkbox" checked={f.all} onChange={(e) => setF({ ...f, all: e.target.checked })} /> Can open every station</label>
      {!f.all && <div style={{ display: 'grid', gap: 6, margin: '0 0 12px 24px' }}>{stations.length ? stations.map((s) => <label className="chk" key={s.id}><input type="checkbox" checked={f.ids.includes(s.id)} onChange={(e) => setF({ ...f, ids: e.target.checked ? [...f.ids, s.id] : f.ids.filter((x) => x !== s.id) })} /> {s.name || s.email}</label>) : <span className="sm">No stations yet.</span>}</div>}
      {err && <div className="msg err">{err}</div>}
      <div className="actions"><button type="button" className="btn-sm" onClick={onClose}>Cancel</button><button className="btn-sm primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add person' : 'Save'}</button></div>
    </form></div>
  );
}
