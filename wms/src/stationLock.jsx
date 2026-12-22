// The PIN screen for a prep station login (Derek, 2026-12-22). The same file is in portal/src and wms/src; keep them the same.
// The server holds the real lock (station_gate): this screen only shows it. The page underneath stays as it was, so a half-done
// scan is still there after the PIN.
import { useCallback, useEffect, useRef, useState } from 'react';

export function useStationLock(supabase, on) {
  const [state, setState] = useState(null);   // null = not known yet; { open, has_pin, lock_after_min }
  const busyAt = useRef(0); const sentAt = useRef(0);
  const check = useCallback(async () => { const { data, error } = await supabase.rpc('station_state'); setState(error || !data ? { open: false, has_pin: true, lock_after_min: 10, offline: true } : data); }, [supabase]);
  const lock = useCallback(async () => { setState((s) => ({ ...(s || {}), open: false })); await supabase.rpc('station_lock'); }, [supabase]);
  const opened = useCallback((r) => { busyAt.current = sentAt.current = Date.now(); setState((s) => ({ ...(s || {}), has_pin: true, open: true, lock_after_min: r.lock_after_min })); }, []);
  useEffect(() => { if (on) check(); else setState(null); }, [on, check]);
  const open = !!state?.open; const mins = state?.lock_after_min || 10;
  useEffect(() => {
    if (!on || !open) return undefined;
    busyAt.current = sentAt.current = Date.now();
    const mark = () => { busyAt.current = Date.now(); };
    const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart']; evs.forEach((e) => window.addEventListener(e, mark, { passive: true, capture: true }));
    const tick = async () => {
      if (Date.now() - busyAt.current >= mins * 60_000) { lock(); return; }
      if (busyAt.current > sentAt.current && Date.now() - sentAt.current > 45_000) {
        sentAt.current = Date.now(); const { data, error } = await supabase.rpc('station_touch'); if (!error && data === false) check();
      }
    };
    const t = setInterval(tick, 5000); document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); evs.forEach((e) => window.removeEventListener(e, mark, { capture: true })); };
  }, [on, open, mins, lock, check, supabase]);
  return { ready: !on || !!state, open: !on || open, state, lock, opened, check };
}

export function LockScreen({ supabase, name, logo, state, onOpen, onRetry, onSignOut }) {
  const [pin, setPin] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, [busy]);
  const submit = async (e) => {
    e?.preventDefault(); const p = pin; setPin('');
    // a carton scanned at a locked screen lands here too: it is not a PIN, so it never uses up a try
    if (!/^\d{6}$/.test(p)) { setErr(p ? 'The PIN is 6 digits.' : ''); return; }
    setBusy(true); setErr('');
    const { data, error } = await supabase.rpc('station_unlock', { p_pin: p }); setBusy(false);
    if (error) setErr('No connection. Try again.'); else if (data?.ok) onOpen(data); else setErr(data?.error || 'Wrong PIN.');
  };
  const key = (k) => { setErr(''); setPin((x) => (k === 'back' ? x.slice(0, -1) : x.length < 6 ? x + k : x)); ref.current?.focus(); };
  return (
    <div className="lockscreen" data-testid="lock">
      <form className="lockcard" onSubmit={submit}>
        <img src={logo} alt="ShipBay" />
        <h2>{name}</h2>
        {state?.has_pin === false ? <p>No PIN has been set for this station yet. An admin sets it under Admin, Staff &amp; access.</p> : <>
          <p>Enter the PIN to open this screen.</p>
          <input ref={ref} className="lockpin" type="password" inputMode="numeric" autoComplete="off" aria-label="PIN" value={pin} onChange={(e) => { setPin(e.target.value.slice(0, 40)); setErr(''); }} disabled={busy} data-testid="pin" />
          <div className="lockkeys">{['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => <button type="button" key={k} onClick={() => key(k)}>{k}</button>)}
            <button type="button" onClick={() => key('back')} aria-label="Delete the last digit">⌫</button><button type="button" onClick={() => key('0')}>0</button><button className="go" disabled={busy} data-testid="unlock">Open</button></div></>}
        <div className="lockerr" role="alert" data-testid="lock-error">{err || (state?.offline ? 'No connection.' : '')}</div>
        <div className="lockfoot">{(state?.offline || state?.has_pin === false) && <button type="button" onClick={onRetry}>Check again</button>}<button type="button" onClick={onSignOut}>Sign out</button></div>
      </form>
    </div>
  );
}
