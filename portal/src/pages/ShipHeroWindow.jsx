// ShipHero (2026-12-19). Replaces the ShipBay WMS window: the floor now runs on ShipHero.
// ShipHero can't be shown inside the dashboard: app.shiphero.com sends X-Frame-Options: SAMEORIGIN, so browsers refuse to
// load it in a frame on any other site (checked 2026-12-19). This screen opens it in its own tab instead.
import { useState } from 'react';
import { fn } from '../lib';

export const WMS_URL = import.meta.env.VITE_WMS_URL || 'https://wmsshipbay.netlify.app' /* wms.shipbay3pl.com has no DNS record yet (2026-12-22) */;
// Opens the warehouse screens already signed in: the session rides in the address fragment (never the query string), as auth. does for the dashboard.
// The warehouse gets a session of its own (wms action session_fork): two sites sharing one refresh token sign each other out.
// Returns an error message, or null. The tab is opened first, inside the click, so the browser does not block it.
export async function openWms() {
  const tab = window.open('', '_blank');
  const r = await fn('wms', { action: 'session_fork' });
  if (!r?.ok) { tab?.close(); return r?.error || 'Could not open the warehouse. Try again.'; }
  const url = `${WMS_URL}/#${new URLSearchParams({ sb_at: r.access_token, sb_rt: r.refresh_token })}`;
  if (tab) tab.location.replace(url); else window.location.assign(url);
  return null;
}
export const SHIPHERO_URL = import.meta.env.VITE_SHIPHERO_URL || 'https://app.shiphero.com';
export default function ShipHeroWindow() {
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); setErr(await openWms()); setBusy(false); };
  return (
    <>
      <div className="pagehead"><div><h1>ShipHero<span className="dot">.</span></h1></div></div>
      <div className="card" data-testid="wms-window" style={{ padding: 28, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ flex: 1, minWidth: 260 }}><b>Warehouse screens.</b> Receive deliveries, scan cartons out, log packed batches, set carton codes and move stock. Everything is saved in ShipHero.</div>
        <button className="btn-sm primary" onClick={go} disabled={busy}>{busy ? 'Opening…' : 'Open Warehouse'}</button>{err && <div className="sm" style={{ color: 'var(--red)', width: '100%' }}>{err}</div>}
      </div>
      <div className="card" data-testid="shiphero-window" style={{ padding: 28, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>ShipHero opens in its own tab. ShipHero doesn't allow its screens to be shown inside another site.</div>
        <a className="btn-sm primary" href={SHIPHERO_URL} target="_blank" rel="noopener">Open ShipHero</a>
      </div>
    </>
  );
}
