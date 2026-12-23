// Reading barcodes with the camera. One read, then it waits for "Scan next": cartons of the same product carry the same barcode, so a
// camera left running would count one carton several times.
import { useEffect, useRef, useState } from 'react';
import { openCamera } from './camera.js';

let lib;
const reader = () => (lib ||= Promise.all([import('zxing-wasm/reader'), import('zxing-wasm/reader/zxing_reader.wasm?url')]).then(([m, w]) => { m.prepareZXingModule({ overrides: { locateFile: (p, d) => (p.endsWith('.wasm') ? w.default : d + p) } }); return m; }).catch((e) => { lib = null; throw e; }));

export default function CamScan({ onCode, busy, onClose }) {
  const video = useRef(null); const [state, setState] = useState('opening'); const [err, setErr] = useState(''); const [got, setGot] = useState(''); const live = useRef(false); const wrap = useRef(null);
  useEffect(() => { const t = setTimeout(() => wrap.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60); return () => clearTimeout(t); }, []); // the button has to be on the screen too
  const send = useRef(onCode); send.current = onCode;
  useEffect(() => {
    let on = true, stop = null, timer; const cv = document.createElement('canvas'); const g = cv.getContext('2d', { willReadFrequently: true });
    const look = async (m) => {
      if (!on) return; const v = video.current;
      if (live.current && v?.videoWidth) {
        const k = Math.min(1, 1280 / v.videoWidth); cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k); g.drawImage(v, 0, 0, cv.width, cv.height);
        const found = await m.readBarcodes(g.getImageData(0, 0, cv.width, cv.height), { formats: ['Code128', 'Code39', 'EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'ITF', 'QRCode', 'DataMatrix'], tryHarder: true, maxNumberOfSymbols: 12 }).catch(() => []);
        const off = (b) => { const p = b.position, x = (p.topLeft.x + p.bottomRight.x) / 2, y = (p.topLeft.y + p.bottomRight.y) / 2; return Math.hypot(x / cv.width - 0.5, (y / cv.height - 0.5)); }; // a label can hold several: the one in the middle counts
        const hit = found.filter((b) => b.isValid && b.text && off(b) < 0.2).sort((a, b) => off(a) - off(b))[0];
        if (on && live.current && hit) { live.current = false; setGot(hit.text.trim()); setState('read'); send.current(hit.text.trim()); }
      }
      if (on) timer = setTimeout(() => look(m), 140);
    };
    (async () => { try { const [m, s] = await Promise.all([reader(), openCamera(video.current, 1920, 1080)]); if (!on) return s(); stop = s; live.current = true; setState('live'); look(m); } catch (e) { if (on) { setErr(/fetch|import|module/i.test(e.message) ? 'The barcode reader did not load. Check the connection and open the camera again.' : e.message); setState('error'); } } })();
    return () => { on = false; live.current = false; clearTimeout(timer); stop?.(); };
  }, []);
  return (
    <div className="cam" data-testid="cam" ref={wrap}>
      <video ref={video} playsInline muted autoPlay className={state === 'read' ? 'dim' : ''} />
      {state === 'live' && <div className="aim" aria-hidden="true" />}
      <div className="cambar"><span className="grow">{state === 'opening' ? 'Opening the camera…' : state === 'live' ? 'Put the barcode in the box' : state === 'read' ? `Read ${got}` : err}</span>
        {state === 'read' && <button type="button" className="btn primary big" disabled={busy} onClick={() => { live.current = true; setState('live'); }} data-testid="cam-next">Scan next</button>}<button type="button" className="btn" onClick={onClose}>Close camera</button></div>
    </div>
  );
}
