// client-setup — the deal setup portal's links to ShipHero, QuickBooks and the client's inbox (Derek, 2026-12-21).
//   POST { action:'shiphero_status', org_id }   staff or the brand's own login -> finds the client's ShipHero login.
//        ShipHero has no API to create a client or send its invite: ShipBay sends it from ShipHero's own screen with the
//        details saved on the Onboarding page (orgs.shiphero_invite). Once a user with that email exists, the brand is
//        linked (shiphero_accounts) and "ShipHero client login" and "SKU Catalog" are ticked. Reads ShipHero only.
//   POST { action:'shiphero_bills', org_id }    staff -> the client's bills in ShipHero with their fee totals.
//   POST { action:'freight_quote_ready', request_id } staff -> emails the brand that its freight quote is ready.
//   POST { action:'qbo_invoice', org_id, lines:[{description, qty, rate}], due_date?, memo?, send }  owner/staff ->
//        creates the invoice in QuickBooks (customer found by name, created when missing) and, when send is true,
//        has QuickBooks email it to the billing email. Only ever runs on a person's button press.
// Auth: the caller's Supabase session (Authorization header). Secrets: SHIPHERO_* (shared with shiphero-sync), QBO_*, RESEND_API_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info' };
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: cors });
const QBO_API = 'https://quickbooks.api.intuit.com';
const FROM = 'shipbay <derekh@shipbay3pl.com>';
const LOGIN_URL = 'https://auth.shipbay3pl.com';
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

async function secret(key: string): Promise<string> {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return (data?.value as string) || Deno.env.get(key) || '';
}
async function setSecret(key: string, value: string) {
  await admin.from('platform_secrets').upsert({ key, value, updated_at: new Date().toISOString() });
}

// ---------- ShipHero (same token rows as shiphero-sync) ----------
async function shToken(): Promise<string> {
  const exp = Number(await secret('SHIPHERO_ACCESS_EXPIRES_AT') || 0);
  const cur = await secret('SHIPHERO_ACCESS_TOKEN');
  if (cur && exp - Date.now() > 10 * 60 * 1000) return cur;
  const refresh = await secret('SHIPHERO_REFRESH_TOKEN');
  if (!refresh) throw new Error('ShipHero is not connected (no refresh token saved).');
  const r = await fetch('https://public-api.shiphero.com/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`ShipHero sign-in failed (${r.status}).`);
  await setSecret('SHIPHERO_ACCESS_TOKEN', j.access_token);
  await setSecret('SHIPHERO_ACCESS_EXPIRES_AT', String(Date.now() + Number(j.expires_in || 2419200) * 1000));
  return j.access_token;
}
async function gql(token: string, query: string, variables: Record<string, unknown> = {}) {
  const r = await fetch('https://public-api.shiphero.com/graphql', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errors?.length) throw new Error(`ShipHero: ${j.errors?.[0]?.message || r.status}`);
  return j.data;
}
const CUSTOMERS = `query { account { data { customers(first: 100) { edges { node { id legacy_id email username } } } } } }`;
const USERS = `query($c: String) { users(customer_account_id: $c) { data(first: 50) { edges { node { id email first_name last_name is_active } } } } }`;
const BILLS = `query($c: String) { bills(customer_account_id: $c) { data(first: 12) { edges { node { id status amount created_at due_date billing_frequency
  totals(first: 50) { edges { node { label category quantity amount } } } } } } } }`;

async function shipheroStatus(orgId: string) {
  const { data: org } = await admin.from('orgs').select('shiphero_invite').eq('id', orgId).single();
  const { data: link } = await admin.from('shiphero_accounts').select('customer_account_id').eq('org_id', orgId).maybeSingle();
  const invite = org?.shiphero_invite || {};
  const want = String(invite.email || '').trim().toLowerCase();
  const token = await shToken();
  let acct = link?.customer_account_id || null;
  let users: any[] = [];
  const usersOf = async (c: string) => ((await gql(token, USERS, { c }))?.users?.data?.edges || []).map((e: any) => e.node);
  if (acct) users = await usersOf(acct);
  if (!acct && want) {
    const customers = ((await gql(token, CUSTOMERS))?.account?.data?.customers?.edges || []).map((e: any) => e.node);
    const direct = customers.find((c: any) => String(c.email || '').toLowerCase() === want);
    const order = direct ? [direct, ...customers.filter((c: any) => c !== direct)] : customers;
    for (const c of order.slice(0, 40)) {
      const u = await usersOf(c.id);
      if (direct === c || u.some((x: any) => String(x.email || '').toLowerCase() === want)) { acct = c.id; users = u; break; }
    }
  }
  const active = users.filter((u) => u.is_active);
  const found = !!acct && active.length > 0;
  const checked = new Date().toISOString();
  if (found) {
    if (!link) await admin.from('shiphero_accounts').upsert({ org_id: orgId, customer_account_id: acct, active: true }, { onConflict: 'org_id' });
    await admin.from('orgs').update({ shiphero_invite: { ...invite, customer_account_id: acct, users: active.map((u) => u.email), found_at: invite.found_at || checked, checked_at: checked } }).eq('id', orgId);
    await admin.from('onboarding_tasks').update({ done: true, done_at: checked }).eq('org_id', orgId).in('key', ['shiphero_login', 'sku_catalog']).eq('done', false);
  } else if (want) {
    await admin.from('orgs').update({ shiphero_invite: { ...invite, checked_at: checked } }).eq('id', orgId);
  }
  return { found, customer_account_id: acct, users: active.map((u) => ({ email: u.email, name: [u.first_name, u.last_name].filter(Boolean).join(' ') })) };
}

async function shipheroBills(orgId: string) {
  const { data: link } = await admin.from('shiphero_accounts').select('customer_account_id').eq('org_id', orgId).maybeSingle();
  if (!link) return { linked: false, bills: [] };
  const token = await shToken();
  const bills = ((await gql(token, BILLS, { c: link.customer_account_id }))?.bills?.data?.edges || []).map((e: any) => ({
    ...e.node, totals: (e.node.totals?.edges || []).map((t: any) => t.node),
  }));
  return { linked: true, bills };
}

// ---------- QuickBooks (same token row as the owner function) ----------
async function qboTokens() {
  const { data } = await admin.from('fin_qbo_tokens').select('*').limit(1).maybeSingle();
  if (!data) throw new Error('QuickBooks is not connected. Connect it under Admin settings.');
  if (new Date(data.access_expires_at).getTime() - Date.now() > 120000) return data;
  const [id, sec] = [await secret('QBO_CLIENT_ID'), await secret('QBO_CLIENT_SECRET')];
  const r = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', { method: 'POST', headers: { Authorization: `Basic ${btoa(`${id}:${sec}`)}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: data.refresh_token }) });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error('QuickBooks sign-in expired. Reconnect it under Admin settings.');
  const upd = { access_token: j.access_token, refresh_token: j.refresh_token, access_expires_at: new Date(Date.now() + j.expires_in * 1000).toISOString(), refresh_expires_at: new Date(Date.now() + j.x_refresh_token_expires_in * 1000).toISOString(), updated_at: new Date().toISOString() };
  await admin.from('fin_qbo_tokens').update(upd).eq('realm_id', data.realm_id);
  return { ...data, ...upd };
}
async function qbo(tok: any, method: string, path: string, body?: unknown) {
  const r = await fetch(`${QBO_API}/v3/company/${tok.realm_id}${path}${path.includes('?') ? '&' : '?'}minorversion=75`, {
    method, headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text(); let data: any = null; try { data = JSON.parse(text); } catch { /* keep text */ }
  if (!r.ok) throw new Error(`QuickBooks: ${data?.Fault?.Error?.[0]?.Detail || data?.Fault?.Error?.[0]?.Message || text.slice(0, 200)}`);
  return data;
}
const q = (s: string) => s.replace(/'/g, "\\'");

async function qboInvoice(orgId: string, body: any) {
  const lines = (body.lines || []).map((l: any) => ({ description: String(l.description || '').slice(0, 4000), qty: Number(l.qty) || 0, rate: Number(l.rate) || 0 }))
    .filter((l: any) => l.description && l.qty * l.rate !== 0);
  if (!lines.length) throw new Error('Add at least one line with an amount.');
  const { data: org } = await admin.from('orgs').select('name, billing_email, contact_email, contact_name').eq('id', orgId).single();
  const email = String(body.email || org.billing_email || org.contact_email || '').trim();
  if (body.send && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Add a billing email before sending.');
  const tok = await qboTokens();
  let cust = (await qbo(tok, 'GET', `/query?query=${encodeURIComponent(`select * from Customer where DisplayName = '${q(org.name)}'`)}`))?.QueryResponse?.Customer?.[0];
  if (!cust) cust = (await qbo(tok, 'POST', '/customer', { DisplayName: org.name, CompanyName: org.name, ...(email ? { PrimaryEmailAddr: { Address: email } } : {}) }))?.Customer;
  let item = (await qbo(tok, 'GET', `/query?query=${encodeURIComponent("select * from Item where Name = 'Fulfillment services'")}`))?.QueryResponse?.Item?.[0];
  if (!item) item = (await qbo(tok, 'GET', `/query?query=${encodeURIComponent("select * from Item where Type = 'Service' maxresults 1")}`))?.QueryResponse?.Item?.[0];
  if (!item) throw new Error('QuickBooks has no service item to bill against. Add one called "Fulfillment services".');
  const inv = (await qbo(tok, 'POST', '/invoice', {
    CustomerRef: { value: cust.Id },
    ...(email ? { BillEmail: { Address: email } } : {}),
    ...(body.due_date ? { DueDate: body.due_date } : {}),
    ...(body.memo ? { CustomerMemo: { value: String(body.memo).slice(0, 1000) } } : {}),
    Line: lines.map((l: any) => ({ DetailType: 'SalesItemLineDetail', Amount: Math.round(l.qty * l.rate * 100) / 100, Description: l.description,
      SalesItemLineDetail: { ItemRef: { value: item.Id }, Qty: l.qty, UnitPrice: l.rate } })),
  }))?.Invoice;
  let sent = false;
  if (body.send) { await qbo(tok, 'POST', `/invoice/${inv.Id}/send?sendTo=${encodeURIComponent(email)}`); sent = true; }
  await admin.from('events').insert({ org_id: orgId, entity: 'qbo_invoice', action: sent ? 'qbo_invoice_sent' : 'qbo_invoice_created', meta: { invoice_id: inv.Id, doc_number: inv.DocNumber, total: inv.TotalAmt, email: sent ? email : null } }).then(() => {}, () => {});
  return { id: inv.Id, doc_number: inv.DocNumber, total: inv.TotalAmt, sent, email, url: `https://app.qbo.intuit.com/app/invoice?txnId=${inv.Id}` };
}

// ---------- freight quote email ----------
async function freightQuoteReady(requestId: string) {
  const { data: fr } = await admin.from('freight_requests').select('*').eq('id', requestId).single();
  if (fr.status !== 'quoted') throw new Error('Upload the quote first.');
  const { data: org } = await admin.from('orgs').select('name, contact_email, ops_email, contact_name').eq('id', fr.org_id).single();
  const { data: logins } = await admin.from('profiles').select('email').eq('org_id', fr.org_id).eq('active', true);
  const to = [...new Set([...(logins || []).map((p: any) => p.email), org.ops_email, org.contact_email].filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || ''))))];
  if (!to.length) throw new Error('This brand has no email on file.');
  const key = await secret('RESEND_API_KEY');
  if (!key) throw new Error('Email is not set up (RESEND_API_KEY).');
  const d = fr.details || {};
  const amount = fr.quote_amount != null ? `$${Number(fr.quote_amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#101C2B;line-height:1.6">
    <div style="height:5px;background:#FF6B15;border-radius:3px;margin-bottom:22px"></div>
    <p>Hi${org.contact_name ? ` ${esc(String(org.contact_name).split(' ')[0])}` : ''},</p>
    <p>Your freight quote is ready${d.from_city || d.from_name ? ` for the move from <b>${esc(d.from_name || d.from_city)}</b>` : ''}${amount ? `: <b>${amount}</b>` : ''}.</p>
    ${fr.quote_notes ? `<p>${esc(fr.quote_notes)}</p>` : ''}
    <p>Open Freight &amp; Transfers in your dashboard to see the full quote.</p>
    <p style="margin:22px 0"><a href="${LOGIN_URL}" style="background:#FF6B15;color:#fff;text-decoration:none;padding:13px 24px;border-radius:9px;font-weight:bold;display:inline-block">Open your dashboard</a></p>
    <p style="font-size:13.5px;color:#5A6473">Questions or ready to book? Reply to this email.</p>
    <p style="margin:26px 0 0"><b>shipbay</b><br><span style="color:#5A6473;font-size:13px">115 Stryker Ln, Building 4, Hillsborough Township, NJ</span></p></div>`;
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to, reply_to: 'derekh@shipbay3pl.com', subject: `Your freight quote is ready — ${org.name}`, html }) });
  if (!r.ok) throw new Error(`Email failed (${r.status}): ${(await r.text()).slice(0, 160)}`);
  await admin.from('freight_requests').update({ emailed_at: new Date().toISOString() }).eq('id', requestId);
  return { sent_to: to };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await admin.auth.getUser(jwt);
    if (!u?.user) return json({ error: 'Sign in again.' }, 401);
    const userClient = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { data: staff } = await userClient.rpc('is_shipbay');
    const { data: myOrg } = await userClient.rpc('current_org_id');
    const body = await req.json().catch(() => ({}));
    const { action, org_id } = body;
    const mayOrg = staff || (org_id && myOrg === org_id);
    if (action === 'shiphero_status') { if (!mayOrg) return json({ error: 'Not allowed.' }, 403); return json(await shipheroStatus(org_id)); }
    if (!staff) return json({ error: 'ShipBay staff only.' }, 403);
    if (action === 'shiphero_bills') return json(await shipheroBills(org_id));
    if (action === 'qbo_invoice') return json(await qboInvoice(org_id, body));
    if (action === 'freight_quote_ready') return json(await freightQuoteReady(body.request_id));
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message ?? e).slice(0, 400) }, 500);
  }
});
