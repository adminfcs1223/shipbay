// ShipBay admin Clients: every client on one page. Opening one shows that client's portal with the ShipBay-only controls on.
import { num } from '../clientKit';
import { useAdminBoard } from '../adminKit';

const STATUS = { active: ['Live', 'ok'], onboarding: ['Onboarding', 'muted'], paused: ['Paused', 'warn'] };

export default function AdminClients({ openClient }) {
  const [b, , err] = useAdminBoard();
  if (!b) return <div className="card"><div className="empty">Loading…</div></div>;
  return (
    <>
      <div className="cv-head">
        <div><h1>Clients<span className="dot">.</span></h1></div>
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
    </>
  );
}
