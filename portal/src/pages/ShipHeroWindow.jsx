// ShipHero, loaded inside the dashboard (2026-12-19). Replaces the ShipBay WMS window: the floor now runs on ShipHero.
// If ShipHero refuses to be shown inside another site, or the browser won't keep the ShipHero sign-in inside the frame,
// the window stays blank; "Open in its own tab" always works.
export const SHIPHERO_URL = import.meta.env.VITE_SHIPHERO_URL || 'https://app.shiphero.com';
export default function ShipHeroWindow() {
  return (
    <div className="card" style={{ marginBottom: 16, padding: 0, overflow: 'hidden' }} data-testid="shiphero-window">
      <div className="cardhead" style={{ padding: '12px 16px' }}><h3>ShipHero<span className="dot">.</span></h3><a className="sm" href={SHIPHERO_URL} target="_blank" rel="noopener">Open in its own tab</a></div>
      <iframe title="ShipHero" src={SHIPHERO_URL} style={{ width: '100%', height: '82vh', border: 0, display: 'block' }} />
    </div>
  );
}
