// Staff: ShipHero connection. ShipHero is the source for inventory going forward; this card saves the ShipHero token,
// shows when counts last came in, and lists items whose dashboard count differs from ShipHero's (those are left alone).
import { useEffect, useState } from 'react';
import { supabase, fn } from './lib';

export default function ShipHero({ say }) {
  const [st, setSt] = useState(null);
  const [diffs, setDiffs] = useState([]);
  const [following, setFollowing] = useState(0);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(null);

  const load = async () => {
    const [s, d, l] = await Promise.all([
      fn('shiphero-sync', { action: 'status' }),
      supabase.from('v_shiphero_differences').select('org_id, sku, name, portal_on_hand, shiphero_on_hand').order('sku').limit(50),
      supabase.from('shiphero_links').select('sku_id', { count: 'exact', head: true }).eq('following', true),
    ]);
    setSt(s); setDiffs(d.data || []); setFollowing(l.count || 0);
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    if (!token.trim()) return say({ kind: 'err', text: 'Paste the ShipHero refresh token first.' });
    setBusy('save');
    const r = await fn('shiphero-sync', { action: 'set_token', refresh_token: token.trim() });
    if (r.error) { setBusy(null); return say({ kind: 'err', text: r.error }); }
    setToken('');
    const s = await fn('shiphero-sync', { action: 'sync' });
    setBusy(null);
    say(s.error ? { kind: 'err', text: s.error } : { kind: 'ok', text: 'ShipHero connected. Counts are in.' });
    load();
  };
  const syncNow = async () => {
    setBusy('sync');
    const s = await fn('shiphero-sync', { action: 'sync' });
    setBusy(null);
    say(s.error ? { kind: 'err', text: s.error } : s.skipped ? { kind: 'err', text: 'Save the ShipHero token first.' } : { kind: 'ok', text: 'Counts updated from ShipHero.' });
    load();
  };

  const last = (st?.runs || []).find((r) => r.status === 'ok');
  return (
    <>
      <div className="opsbar" style={{ marginTop: 28 }}><h2 style={{ margin: 0 }}>ShipHero<span className="dot">.</span></h2></div>
      <div className="card">
        {st === null ? <div className="empty">Loading…</div> : st.error ? <div className="empty">{st.error}</div> : (
          <>
            <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'center', padding: '4px 0 14px' }}>
              <div><small>Status</small><div><b>{st.has_token ? 'Connected' : 'Not connected'}</b></div></div>
              <div><small>Last update</small><div><b>{last ? new Date(last.finished_at || last.started_at).toLocaleString() : 'Never'}</b></div></div>
              <div><small>Items following ShipHero</small><div><b>{following}</b></div></div>
              <div style={{ flex: 1 }} />
              <button className="btn-sm" disabled={!!busy || !st.has_token} onClick={syncNow}>{busy === 'sync' ? 'Updating…' : 'Update now'}</button>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input type="password" autoComplete="off" className="search" style={{ minWidth: 320 }} placeholder={st.has_token ? 'Replace the ShipHero refresh token' : 'Paste the ShipHero refresh token'} value={token} onChange={(e) => setToken(e.target.value)} />
              <button className="btn-sm primary" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
            </div>
            {diffs.length > 0 && (
              <div className="tablewrap" style={{ marginTop: 18 }}><table className="ordertable users">
                <thead><tr><th>Counts that differ (left as they are)</th><th className="n">Dashboard</th><th className="n">ShipHero</th></tr></thead>
                <tbody>{diffs.map((d) => (
                  <tr key={`${d.org_id}|${d.sku}`}><td><b className="mono">{d.sku}</b> <span className="sm">{d.name}</span></td><td className="n">{d.portal_on_hand}</td><td className="n">{d.shiphero_on_hand}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </>
        )}
      </div>
    </>
  );
}
