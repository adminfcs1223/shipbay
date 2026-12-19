// ShipHero (2026-12-19). Replaces the ShipBay WMS window: the floor now runs on ShipHero.
// ShipHero can't be shown inside the dashboard: app.shiphero.com sends X-Frame-Options: SAMEORIGIN, so browsers refuse to
// load it in a frame on any other site (checked 2026-12-19). This screen opens it in its own tab instead.
export const SHIPHERO_URL = import.meta.env.VITE_SHIPHERO_URL || 'https://app.shiphero.com';
export default function ShipHeroWindow() {
  return (
    <>
      <div className="pagehead"><div><h1>ShipHero<span className="dot">.</span></h1></div></div>
      <div className="card" data-testid="shiphero-window" style={{ padding: 28, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>ShipHero opens in its own tab. ShipHero doesn't allow its screens to be shown inside another site.</div>
        <a className="btn primary" style={{ width: "auto", padding: "0 28px" }} href={SHIPHERO_URL} target="_blank" rel="noopener">Open ShipHero</a>
      </div>
    </>
  );
}
