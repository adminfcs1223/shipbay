// The dashboard's Open Warehouse button. The warehouse site gets a session of its own for the same login: two sites sharing one
// refresh token sign each other out. A station's new session starts open for the same person, since the PIN was just checked.
import { createClient } from 'npm:@supabase/supabase-js@2';

/** The browser session a sign-in belongs to. The caller has already had the sign-in checked. */
export const sessionOf = (jwt: string): string | null => { try { return JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).session_id || null; } catch { return null; } };

export async function forkSession(admin: any, who: { id: string | null; email?: string; station?: boolean; person?: string | null }) {
  const fail = { ok: false, error: 'Could not open the warehouse. Try again.' };
  if (!who.email || !who.id) return { ok: false, signin: true, error: 'Sign in again.' };
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: who.email });
  const token_hash = link?.properties?.hashed_token; if (error || !token_hash) return fail;
  const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: v } = await anon.auth.verifyOtp({ token_hash, type: 'magiclink' });
  if (!v?.session || v.user?.id !== who.id) return fail;
  if (who.station) {
    const { data: w } = await admin.from('wms_pins').select('lock_after_min').eq('user_id', who.id).single();
    await admin.from('station_sessions').upsert({ session_id: sessionOf(v.session.access_token), user_id: who.id, person_id: who.person || null, open_until: new Date(Date.now() + ((w?.lock_after_min || 10) + 1) * 60_000).toISOString() });
  }
  return { ok: true, access_token: v.session.access_token, refresh_token: v.session.refresh_token };
}
