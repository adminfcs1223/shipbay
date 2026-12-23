// The product popup at receiving (Derek, 2026-12-22): take its photo, put it on white, Save to WMS. It goes on the dashboard and on the
// ShipHero product, and is billed as product photography when the box is ticked (once per SKU, whatever number of retakes).
import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from './api.js';
import { beep, Modal } from './ui.jsx';
import { openCamera } from './camera.js';

const jpeg = (c) => c.toDataURL('image/jpeg', 0.9);
export default function ProductPhoto({ ctx, receival, line, onClose, onSaved, onRemove }) {
  const fee = ctx.client.photo || { on: false }; const [view, setView] = useState(line.image ? 'have' : 'camera'); const [err, setErr] = useState(''); const [pics, setPics] = useState(null); const [white, setWhite] = useState(true); const [bill, setBill] = useState(fee.on); const [busy, setBusy] = useState(false); const [ready, setReady] = useState(false); const [done, setDone] = useState(null);
  const video = useRef(null); const file = useRef(null); const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (view !== 'camera') return undefined; let on = true, stop = null; setReady(false); setErr('');
    openCamera(video.current).then((s) => { if (!on) return s(); stop = s; setReady(true); setTimeout(() => on && import('./cutout.js').then((m) => m.warm()).catch(() => {}), 400); }).catch((e) => on && setErr(e.message)); return () => { on = false; stop?.(); };
  }, [view]);
  const work = useCallback(async (src) => {
    setView('work'); setErr('');
    let m; try { m = await import('./cutout.js'); } catch { if (alive.current) { setErr('The photo tools did not load. Check the connection and take it again.'); setView('camera'); } return; }
    const as = jpeg(m.plain(src)); let cut = null; try { const c = await m.whiteBackground(src); cut = c && jpeg(c); } catch (e) { console.error(e); }
    if (!alive.current) return; setPics({ as, cut }); setWhite(!!cut); setView('review'); if (!cut) setErr('No clear product was found, so the background stays. Try again on a plain surface with some space around it.');
  }, []);
  const snap = () => { const v = video.current; if (!v?.videoWidth) return; const k = Math.min(1, 2000 / Math.max(v.videoWidth, v.videoHeight)); const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); beep(true); work(c); };
  const pick = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const url = URL.createObjectURL(f);
    try { const i = new Image(); i.src = url; await i.decode(); const k = Math.min(1, 2000 / Math.max(i.naturalWidth, i.naturalHeight)); const c = document.createElement('canvas'); c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); work(c); }
    catch { setErr('That picture could not be opened.'); } finally { URL.revokeObjectURL(url); }
  };
  const save = async () => {
    setBusy(true); setErr('');
    try { const r = await call('photo_save', { account: ctx.client.id, sku: line.sku, receival_id: receival, image: (white && pics.cut ? pics.cut : pics.as).split(',')[1], bill }); beep(true); onSaved(r.image); if (!r.problems.length) return onClose(); setDone(r); }
    catch (e) { beep(false); setErr(e.message); } finally { if (alive.current) setBusy(false); }
  };
  const other = <><input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={pick} data-testid="photo-file" /><button className="btn" onClick={() => file.current.click()}>Use the camera app</button></>;
  const foot = done ? <button className="btn primary" onClick={onClose}>Done</button>
    : view === 'have' ? <>{onRemove && <button className="btn" onClick={onRemove} data-testid="photo-remove">Not in this shipment</button>}<button className="btn" onClick={() => setView('camera')} data-testid="photo-again">Take a new photo</button><button className="btn primary" onClick={onClose} data-testid="photo-close">Done</button></>
      : view === 'camera' ? <>{onRemove && <button className="btn" onClick={onRemove} data-testid="photo-remove">Not in this shipment</button>}{other}<button className="btn" onClick={onClose} data-testid="photo-skip">Skip photo</button><button className="btn primary big" disabled={!ready} onClick={snap} data-testid="photo-snap">Take photo</button></>
        : view === 'review' ? <><button className="btn" disabled={busy} onClick={() => { setPics(null); setView('camera'); }} data-testid="photo-retake">Retake</button><button className="btn primary big" disabled={busy} onClick={save} data-testid="photo-save">{busy ? 'Saving…' : 'Save to WMS'}</button></> : null;
  return (
    <Modal title={line.name} wide onClose={busy ? undefined : onClose} foot={foot}>
      <div className="muted small">{line.sku}</div>
      {view === 'have' && <img className="shot" src={line.image} alt={line.name} />}
      {view === 'camera' && <div className="shotbox"><video ref={video} playsInline muted autoPlay />{!ready && !err && <span>Opening the camera…</span>}{ready && <i aria-hidden="true" />}</div>}
      {view === 'work' && <div className="shotbox"><span>Making the background white…</span></div>}
      {view === 'review' && !done && <><img className="shot" src={white && pics.cut ? pics.cut : pics.as} alt="The new photo" data-testid="photo-result" />
        <div className="row wrap between">{pics.cut ? <div className="seg"><button className={white ? 'on' : ''} aria-pressed={white} onClick={() => setWhite(true)}>White background</button><button className={!white ? 'on' : ''} aria-pressed={!white} onClick={() => setWhite(false)} data-testid="photo-plain">As taken</button></div> : <span />}
          <label className="row"><input type="checkbox" checked={bill} disabled={ctx.client.test} onChange={(e) => setBill(e.target.checked)} style={{ width: 24, height: 24 }} data-testid="photo-bill" /> Bill product photography{fee.rate ? ` ($${fee.rate} per SKU)` : ''}</label></div>
        <div className="muted small">{fee.why || 'Billed once per SKU. A retake is not billed again.'}</div></>}
      {done && <div className="flash warn"><div>{done.problems.map((p) => <div className="t" key={p}>{p}</div>)}</div></div>}
      {err && <div className="err" role="alert">{err}</div>}
    </Modal>);
}
