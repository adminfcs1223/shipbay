// Live ShipStation orders (Derek, 2026-12-30). On a brand's Settings page: connect the brand's own ShipStation account, and
// see that its orders are still coming in. The shipstation-sync function does the importing, every 2 minutes. A brand sees
// this only when its orders come from ShipStation (orgs.order_channels.shipstation); ShipBay sees it on every brand.
import { useEffect, useState } from 'react';
import { supabase } from './lib';
import { ConnectModal } from './pages/Onboarding';

const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export default function ShipStationCard({ me }) {
  const org = me.org_id;
  const [d, setD] = useState(null); const [open, setOpen] = useState(false); const [n, setN] = useState(0);
  useEffect(() => {
    let on = true;
    Promise.all([
      supabase.from('orgs').select('name, order_channels').eq('id', org).maybeSingle(),
      supabase.from('integrations').select('status, error, synced_at:meta->>synced_at').eq('org_id', org).eq('provider', 'shipstation').maybeSingle(),
    ]).then(([o, c]) => { if (on) setD({ org: o.data || {}, c: c.data }); });
    return () => { on = false; };
  }, [org, n]);
  if (!d || !(me.admin || d.org.order_channels?.shipstation)) return null;
  const st = d.c?.status; const live = st === 'connected'; const key = /API key/.test(d.c?.error || '');
  const text = live ? (d.c.synced_at ? `Orders, status and tracking come in every 2 minutes. Last checked ${when(d.c.synced_at)}.` : 'Connected. The first import starts within a couple of minutes.')
    : st === 'error' ? (key ? d.c.error : `The last check failed and is retried every 2 minutes. ${d.c.error || ''}`)
      : 'Connect ShipStation and orders show here on their own. It needs an API key and secret, which only the ShipStation account owner can create: Settings, Account, API Settings, choose V1, Generate.';
  return (
    <div className="card" style={{ marginBottom: 24 }}>
      <div className="cardhead"><h3>ShipStation orders</h3><div className="spacer" />
        {live && <span className="statuspill ok">Live</span>}{st === 'error' && <span className="statuspill warn">Needs attention</span>}
        {!live && !me.viewOnly && <button className="btn-sm primary" onClick={() => setOpen(true)}>{st === 'error' ? 'Reconnect' : 'Connect'}</button>}
      </div>
      <p className="sm" style={{ margin: 0, padding: '4px 20px 20px' }}>{text}</p>
      {open && <ConnectModal org={{ id: org, name: d.org.name }} taskKey="label_access" only="shipstation" onClose={() => setOpen(false)} onDone={() => { setOpen(false); setN((x) => x + 1); }} />}
    </div>
  );
}
