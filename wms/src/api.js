// The WMS talks to one place: the `wms` function, which talks to ShipHero. The publishable key is safe in the browser.
import { createClient } from '@supabase/supabase-js';
const URL_ = import.meta.env.VITE_SUPABASE_URL || 'https://poxlczzkpztmoiixyrth.supabase.co';
const KEY = import.meta.env.VITE_SUPABASE_KEY || 'sb_publishable_jYYTiQkN3DPTr5__n4IXzQ_bKvTeHsQ';
export const supabase = createClient(URL_, KEY, { auth: { storageKey: 'shipbay-wms-auth', detectSessionInUrl: false } });

/** The dashboard's "Warehouse" link hands its session over in the address fragment; take it and scrub it. */
export async function takeHandoff() {
  if (!window.location.hash.includes('sb_at=')) return;
  const p = new URLSearchParams(window.location.hash.slice(1));
  history.replaceState(null, '', window.location.pathname);
  const access_token = p.get('sb_at'), refresh_token = p.get('sb_rt');
  if (access_token && refresh_token) await supabase.auth.setSession({ access_token, refresh_token });
}

export class ApiError extends Error { constructor(msg, data) { super(msg); this.data = data || {}; } }
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
/** One call. Throws ApiError with the server's plain-words message; the payload rides along on `.data`. */
export async function call(action, params = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new ApiError('Sign in again.', { signin: true });
  let r;
  try { r = await fetch(`${URL_}/functions/v1/wms`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: KEY }, body: JSON.stringify({ action, ...params }) }); }
  catch { throw new ApiError('No connection. Nothing was changed; scan it again when the connection is back.', { offline: true }); }
  const j = await r.json().catch(() => ({}));
  if (j.locked) window.dispatchEvent(new Event('station-locked'));
  if (!j.ok) throw new ApiError(j.error || 'Something went wrong.', j);
  return j;
}
