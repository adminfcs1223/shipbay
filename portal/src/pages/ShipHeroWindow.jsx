// ShipHero (2026-12-19). Replaces the ShipBay WMS window: the floor now runs on ShipHero.
// ShipHero can't be shown inside the dashboard: app.shiphero.com sends X-Frame-Options: SAMEORIGIN, so browsers refuse to
// load it in a frame on any other site (checked 2026-12-19). This screen opens it in its own tab instead.
import { supabase } from '../lib';

export const WMS_URL = import.meta.env.VITE_WMS_URL || 'https://wmsshipbay.netlify.app' /* wms.shipbay3pl.com has no DNS record yet (2026-12-22) */;
// Opens the warehouse screens already signed in: the session rides in the address fragment (never the query string), as auth. does for the dashboard.
async function openWms() {
  const { data: { session } } = await supabase.auth.getSession();
  const p = session ? `#${new URLSearchParams({ sb_at: session.access_token, sb_rt: session.refresh_token })}` : '';
  window.open(`${WMS_URL}/${p}`, '_blank');
}
export const SHIPHERO_URL = import.meta.env.VITE_SHIPHERO_URL || 'https://app.shiphero.com';
export default function ShipHeroWindow() {
  return (
    <>
      <div className="pagehead"><div><h1>ShipHero<span className="dot">.</span></h1></div></div>
      <div className="card" data-testid="wms-window" style={{ padding: 28, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ flex: 1, minWidth: 260 }}><b>Warehouse screens.</b> Receive deliveries, scan cartons out, log packed batches, set carton codes and move stock. Everything is saved in ShipHero.</div>
        <button className="btn-sm primary" onClick={openWms}>Open Warehouse</button>
      </div>
      <div className="card" data-testid="shiphero-window" style={{ padding: 28, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>ShipHero opens in its own tab. ShipHero doesn't allow its screens to be shown inside another site.</div>
        <a className="btn-sm primary" href={SHIPHERO_URL} target="_blank" rel="noopener">Open ShipHero</a>
      </div>
    </>
  );
}
