// Live ShipStation orders on the dashboard (Derek, 2026-12-30). Reads every connected client's ShipStation account and
// keeps orders, items, status and tracking current. It never writes to ShipStation, ShipHero, stock or billing.
//   POST { action:'sync', org_id? }   cron every 2 minutes (x-cron-key), or staff
// Connect: brand -> Settings -> ShipStation orders (integrations function, provider 'shipstation', API V1 key + secret).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { syncShipStation } from '../_shared/shipstation_orders.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info, x-cron-key' };
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const body = await req.json().catch(() => ({}));
  const cronKey = req.headers.get('x-cron-key');
  if (cronKey) {
    const { data } = await admin.from('platform_secrets').select('value').eq('key', 'CRON_KEY').maybeSingle();
    if (!data?.value || data.value !== cronKey) return json({ error: 'bad cron key' }, 403);
  } else {
    const user = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: staff } = await user.rpc('is_shipbay');
    if (!staff) return json({ error: 'not authorized' }, 403);
  }
  if ((body.action ?? 'sync') !== 'sync') return json({ error: 'unknown action' }, 400);

  // 'error' is retried too, so a ShipStation outage clears by itself.
  let q = admin.from('integrations').select('id, org_id, meta').eq('category', 'shipping').eq('provider', 'shipstation').in('status', ['connected', 'error']);
  if (body.org_id) q = q.eq('org_id', body.org_id);
  const { data: list, error } = await q;
  if (error) return json({ error: error.message }, 500);
  const results = await Promise.all((list ?? []).map(async (i) => {
    try {
      const { data: s } = await admin.from('integration_secrets').select('secrets').eq('integration_id', i.id).maybeSingle();
      if (!s?.secrets?.api_key || !s?.secrets?.api_secret) return { org_id: i.org_id, skipped: 'no key saved' };
      return { org_id: i.org_id, ...(await syncShipStation(i, s.secrets, { db: admin })) };
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 300);
      await admin.from('integrations').update({ status: 'error', error: msg }).eq('id', i.id);
      return { org_id: i.org_id, error: msg };
    }
  }));
  return json({ ok: true, results });
});
