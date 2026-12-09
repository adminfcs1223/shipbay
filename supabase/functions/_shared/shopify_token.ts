// Shopify Admin API token for a client's store.
//
// Two ways a store is connected:
//   1. A token that doesn't expire: ShipBay's OAuth app, or a legacy custom app made in the store admin before 2026.
//      It sits in org_integrations.shopify_access_token and is used as is.
//   2. The client's own Dev Dashboard app (the only way to make a custom app since Jan 1, 2026). We keep its
//      Client ID + Client secret and trade them for a token with the client credentials grant. Shopify's tokens from
//      that grant last 24 hours, so this refreshes one when it has less than two hours left and writes it back
//      to org_integrations, so callers that read the column directly still get a working token.
// deno-lint-ignore no-explicit-any
type Admin = any;

const REFRESH_MARGIN_MS = 2 * 60 * 60 * 1000;
const shopHost = (u: string) => String(u || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

export async function exchangeShopifyClientCredentials(shop: string, clientId: string, clientSecret: string) {
  try {
    const r = await fetch(`https://${shopHost(shop)}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await r.text();
    let data: any = null; try { data = JSON.parse(text); } catch { /* not json */ }
    if (!r.ok || !data?.access_token) return { ok: false as const, status: r.status, text };
    const expires_at = new Date(Date.now() + (Number(data.expires_in) || 86399) * 1000).toISOString();
    return { ok: true as const, access_token: String(data.access_token), scope: String(data.scope ?? ''), expires_at };
  } catch (e) { return { ok: false as const, status: 0, text: String(e) }; }
}

/** The token to send as X-Shopify-Access-Token for this org, or null when Shopify isn't connected. */
export async function shopifyToken(admin: Admin, org_id: string): Promise<string | null> {
  const { data: row } = await admin.from('org_integrations').select('shopify_access_token').eq('org_id', org_id).maybeSingle();
  const current: string | null = row?.shopify_access_token ?? null;
  const { data: integ } = await admin.from('integrations').select('id, status').eq('org_id', org_id).eq('category', 'commerce').eq('provider', 'shopify').maybeSingle();
  if (!integ || integ.status !== 'connected') return current;
  const { data: s } = await admin.from('integration_secrets').select('secrets').eq('integration_id', integ.id).maybeSingle();
  const sec = s?.secrets ?? {};
  if (sec.grant !== 'client_credentials' || !sec.client_id || !sec.client_secret || !sec.shop) return current;
  const left = sec.expires_at ? Date.parse(sec.expires_at) - Date.now() : -1;
  if (current && left > REFRESH_MARGIN_MS) return current;
  const t = await exchangeShopifyClientCredentials(sec.shop, sec.client_id, sec.client_secret);
  if (!t.ok) {
    await admin.from('integrations').update({ error: `Shopify token refresh failed (HTTP ${t.status}). Check the app is still installed on the store.` }).eq('id', integ.id);
    return current; // may still have a few minutes left
  }
  await admin.from('integration_secrets').update({ secrets: { ...sec, access_token: t.access_token, scope: t.scope, expires_at: t.expires_at }, updated_at: new Date().toISOString() }).eq('integration_id', integ.id);
  await admin.from('org_integrations').update({ shopify_access_token: t.access_token, updated_at: new Date().toISOString() }).eq('org_id', org_id);
  return t.access_token;
}
