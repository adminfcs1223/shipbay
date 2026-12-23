// A WMS tab left open across an update runs the old screens. This looks at /version.json every 2 minutes and when the tab comes
// back into view, and shows a bar with Reload. It never reloads by itself: someone may be carrying cartons between two scans.
import { useEffect, useState } from 'react';
/* global __SHIPBAY_BUILD__ */
const MINE = typeof __SHIPBAY_BUILD__ !== 'undefined' ? __SHIPBAY_BUILD__ : 'dev';
export default function VersionWatch() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (MINE === 'dev' || MINE.startsWith('local-')) return undefined;
    let live = true;
    const check = async () => { try { const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' }); if (!r.ok) return; const j = await r.json(); if (live && j?.build && j.build !== MINE) setStale(true); } catch { /* offline: look again later */ } };
    const seen = () => { if (!document.hidden) check(); };
    const t = setInterval(check, 120_000); document.addEventListener('visibilitychange', seen); check();
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', seen); };
  }, []);
  return stale ? <div className="versionbar" data-testid="version-bar"><span>The WMS was updated.</span><button onClick={() => window.location.reload()}>Reload</button></div> : null;
}
