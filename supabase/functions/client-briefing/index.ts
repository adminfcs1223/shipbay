// client-briefing — the morning email to each client (Derek, 2026-12-21): a short brief on their dashboard, with anything
// that needs their attention first (returns waiting on a decision, orders on hold, products low or out of stock, problems
// found while picking), then yesterday's shipping and deliveries due to us.
//   POST { action: 'test', org_id, to? }  → that client's brief to the owner address only (or `to`), subject marked [Test]
//   POST { action: 'send', org_id }      → that client's real brief to their own addresses (per-client daily job)
//   POST { action: 'run' }               → every live client with daily summaries on; only when platform_secrets
//                                          DAILY_BRIEFING = 'on'. Meant for a 7:30 AM ET pg_cron job (not scheduled yet).
// Guard: x-cron-key must match CRON_KEY (platform_secrets, else env). Secrets: RESEND_API_KEY. Each send is logged in `events`.
// Deploy: supabase functions deploy client-briefing --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => Response.json(b, { status });
const LOGIN_URL = 'https://auth.shipbay3pl.com';
const OWNER = 'derekh@shipbay3pl.com';
const FROM = 'shipbay <derekh@shipbay3pl.com>';
const TZ = 'America/New_York';
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-US');
const secret = async (key: string) => {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return data?.value || Deno.env.get(key) || '';
};
// midnight in New York for a given YYYY-MM-DD, as an ISO instant
const nyMidnight = (ymd: string) => {
  const probe = new Date(`${ymd}T12:00:00Z`);
  const off = new Date(probe.toLocaleString('en-US', { timeZone: TZ })).getTime() - new Date(probe.toLocaleString('en-US', { timeZone: 'UTC' })).getTime();
  return new Date(new Date(`${ymd}T00:00:00Z`).getTime() - off).toISOString();
};
const ymd = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ });
const longDay = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: TZ });
const shortDay = (s: string) => new Date(s.length === 10 ? `${s}T12:00:00Z` : s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: s.length === 10 ? 'UTC' : TZ });
const lowAt = (s: any) => (s.low_stock_threshold == null ? 5 : Number(s.low_stock_threshold));

const TD = 'padding:8px 10px;border-top:1px solid #E6E8EC;font-size:14px';
const SIG = `<p style="margin:26px 0 0;color:#101C2B"><b>shipbay</b><br><span style="color:#5A6473;font-size:13px">115 Stryker Ln, Building 4, Hillsborough Township, NJ · (610) 478-5432 · <a href="https://www.shipbay3pl.com" style="color:#D14E00">shipbay3pl.com</a></span></p>`;
const stat = (v: string, label: string) => `<td style="padding:14px 12px;background:#F7F6F3;border-radius:10px;text-align:center;width:25%"><div style="font-size:24px;font-weight:bold;color:#0F1B2A">${v}</div><div style="font-size:12px;color:#5A6473">${label}</div></td>`;

async function brief(org: any) {
  const now = new Date(); const today = ymd(now);
  const y = new Date(now.getTime() - 24 * 3600e3); const yest = ymd(y);
  const [ord, lv, sk, inb, pr, rt] = await Promise.all([
    admin.from('v_orders_queue').select('id, order_number, status, shipped_at, units, source').eq('org_id', org.id).order('placed_at', { ascending: false }).limit(2000),
    admin.from('inventory_levels').select('sku_id, sku, name, on_hand, active, low_stock_threshold').eq('org_id', org.id),
    admin.from('skus').select('id, kind, is_kit').eq('org_id', org.id),
    admin.from('inbound_shipments').select('reference, status, expected_at, pallets, cartons, approved_at').eq('org_id', org.id).in('status', ['expected', 'in_transit']).order('expected_at').limit(20),
    admin.from('wms_pick_problems').select('id').eq('org_id', org.id).is('resolved_at', null).limit(200),
    admin.from('returns').select('order_number, customer_name, items, received_at').eq('org_id', org.id).in('status', ['received', 'inspected']).is('disposition', null).order('received_at').limit(50),
  ]);
  const orders = (ord.data ?? []).filter((o: any) => o.source !== 'transfer');
  const from = nyMidnight(yest), to = nyMidnight(today);
  const shippedY = orders.filter((o: any) => o.status === 'shipped' && o.shipped_at && o.shipped_at >= from && o.shipped_at < to);
  const open = orders.filter((o: any) => ['new', 'picked', 'packed'].includes(o.status));
  const hold = orders.filter((o: any) => o.status === 'on_hold');
  const packaging = new Set((sk.data ?? []).filter((s: any) => s.kind === 'packaging' || s.is_kit).map((s: any) => s.id));   // packaging and kits (no stock of their own) left out
  const stock = (lv.data ?? []).filter((s: any) => s.active !== false && !packaging.has(s.sku_id));
  const out = stock.filter((s: any) => Number(s.on_hand || 0) <= 0);
  const low = stock.filter((s: any) => Number(s.on_hand || 0) > 0 && Number(s.on_hand) <= lowAt(s));
  const onHand = stock.reduce((t: number, s: any) => t + Math.max(0, Number(s.on_hand || 0)), 0);
  const soon = new Date(now.getTime() + 3 * 24 * 3600e3);
  const inbound = (inb.data ?? []).filter((s: any) => !s.expected_at || new Date(s.expected_at) <= soon);
  const returns = rt.data ?? []; const problems = (pr.data ?? []).length;

  const attn: string[] = [];
  if (returns.length) attn.push(`<b>${n(returns.length)} return${returns.length === 1 ? '' : 's'}</b> waiting on your decision: ${returns.slice(0, 3).map((r: any) => esc(r.order_number || r.customer_name || 'return')).join(', ')}${returns.length > 3 ? '…' : ''}. Choose restock, dispose, hold or send back in Returns.`);
  if (hold.length) attn.push(`<b>${n(hold.length)} order${hold.length === 1 ? '' : 's'} on hold</b>: ${hold.slice(0, 4).map((o: any) => esc(o.order_number)).join(', ')}${hold.length > 4 ? '…' : ''}.`);
  if (out.length) attn.push(`<b>${n(out.length)} product${out.length === 1 ? '' : 's'} out of stock</b>: ${out.slice(0, 4).map((s: any) => esc(s.name || s.sku)).join(', ')}${out.length > 4 ? '…' : ''}.`);
  if (low.length) attn.push(`<b>${n(low.length)} product${low.length === 1 ? '' : 's'} running low</b>: ${low.slice(0, 4).map((s: any) => `${esc(s.name || s.sku)} (${n(s.on_hand)} left)`).join(', ')}${low.length > 4 ? '…' : ''}.`);
  if (problems) attn.push(`<b>${n(problems)} problem${problems === 1 ? '' : 's'} found while picking</b>. Your ShipBay team is on it and will reach out if they need you.`);

  const first = String(org.contact_name || '').trim().split(/\s+/)[0] || 'there';
  const attnHtml = attn.length
    ? `<div style="border:1px solid #FFD2B8;background:#FFF5EE;border-radius:12px;padding:14px 18px;margin:18px 0"><div style="font-size:12px;letter-spacing:.12em;color:#D14E00;margin-bottom:6px"><b>NEEDS YOUR ATTENTION</b></div><ul style="margin:0;padding-left:18px">${attn.map((a) => `<li style="margin:4px 0">${a}</li>`).join('')}</ul></div>`
    : `<div style="border:1px solid #CFE8D6;background:#F2FAF4;border-radius:12px;padding:14px 18px;margin:18px 0"><b>Nothing needs your attention today.</b> Everything is on track.</div>`;
  const inboundHtml = inbound.length
    ? `<h3 style="font-size:16px;margin:22px 0 6px">Deliveries due to us</h3><table style="border-collapse:collapse;width:100%">${inbound.map((s: any) => `<tr><td style="${TD}"><b>${esc(s.reference || 'Delivery')}</b></td><td style="${TD}">${s.expected_at ? shortDay(s.expected_at) : 'Date to confirm'}</td><td style="${TD};text-align:right">${[s.pallets ? `${n(s.pallets)} pallet${s.pallets == 1 ? '' : 's'}` : '', s.cartons ? `${n(s.cartons)} cartons` : ''].filter(Boolean).join(' · ') || '—'}</td></tr>`).join('')}</table>` : '';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#101C2B;line-height:1.6">
    <div style="height:5px;background:#FF6B15;border-radius:3px;margin-bottom:22px"></div>
    <p style="font-size:12px;letter-spacing:.14em;color:#D14E00;margin:0 0 6px"><b>SHIPBAY.DASHBOARD · MORNING BRIEF</b></p>
    <h1 style="font-size:24px;margin:0 0 4px">Good morning, ${esc(first)}<span style="color:#FF6B15">.</span></h1>
    <p style="margin:0;color:#5A6473">${esc(org.name)} · ${longDay(now)}</p>
    ${attnHtml}
    <table style="border-collapse:separate;border-spacing:6px;width:100%;margin:0 -6px"><tr>${stat(n(shippedY.length), 'Shipped yesterday')}${stat(n(open.length), 'Open orders')}${stat(n(onHand), 'Units on hand')}${stat(n(inbound.length), 'Deliveries due')}</tr></table>
    ${inboundHtml}
    <p style="margin:24px 0"><a href="${LOGIN_URL}" style="background:#FF6B15;color:#fff;text-decoration:none;padding:13px 24px;border-radius:9px;font-weight:bold;display:inline-block">Open your dashboard →</a></p>
    <p style="font-size:13.5px;color:#5A6473">Questions or changes? Reply to this email. You can turn this daily email off in your dashboard settings.</p>${SIG}</div>`;
  const subject = attn.length ? `${org.name}: ${attn.length} thing${attn.length === 1 ? '' : 's'} need${attn.length === 1 ? 's' : ''} your attention` : `${org.name}: your morning brief`;
  return { subject, html, attention: attn.length };
}

async function send(to: string[], subject: string, html: string) {
  const apiKey = await secret('RESEND_API_KEY');
  if (!apiKey) return { error: 'No Resend API key' };
  const res = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to, reply_to: OWNER, subject, html }) });
  return res.ok ? { ok: true } : { error: `Resend ${res.status}: ${await res.text()}` };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const want = await secret('CRON_KEY');
  if (!want || req.headers.get('x-cron-key') !== want) return json({ error: 'forbidden' }, 403);
  const b = await req.json().catch(() => ({}));

  if (b.action === 'test') {
    const { data: org } = await admin.from('orgs').select('*').eq('id', b.org_id).maybeSingle();
    if (!org) return json({ error: 'no such client' }, 404);
    const to = EMAIL_RE.test(String(b.to || '')) ? [String(b.to)] : [OWNER];
    const m = await brief(org); const r = await send(to, `[Test] ${m.subject}`, m.html);
    await admin.from('events').insert({ org_id: org.id, entity: 'org', entity_id: org.id, action: 'briefing_test', meta: { to, ...r } });
    return json({ ...r, to, subject: m.subject, attention: m.attention });
  }

  // one client's real brief to their own addresses (used by the per-client daily job; Momiji first, 2026-12-21)
  if (b.action === 'send') {
    const { data: org } = await admin.from('orgs').select('*').eq('id', b.org_id).maybeSingle();
    if (!org) return json({ error: 'no such client' }, 404);
    if (org.notify_daily_summary === false) return json({ ok: true, skipped: 'daily summary is off for this client' });
    const to = [...new Set([org.ops_email, org.contact_email].filter((e: string) => EMAIL_RE.test(String(e || ''))).map((e: string) => e.toLowerCase()))] as string[];
    if (!to.length) return json({ ok: false, reason: 'no client email on file' });
    const m = await brief(org); const r = await send(to, m.subject, m.html);
    await admin.from('events').insert({ org_id: org.id, entity: 'org', entity_id: org.id, action: 'briefing_sent', meta: { to, ...r } });
    return json({ ...r, to, subject: m.subject });
  }

  if (b.action === 'run') {
    if ((await secret('DAILY_BRIEFING')) !== 'on') return json({ ok: true, skipped: 'DAILY_BRIEFING is not on' });
    const { data: orgs } = await admin.from('orgs').select('*').eq('status', 'active').eq('notify_daily_summary', true);
    const sent: unknown[] = [];
    for (const org of orgs ?? []) {
      const to = [...new Set([org.ops_email, org.contact_email].filter((e: string) => EMAIL_RE.test(String(e || ''))))] as string[];
      if (!to.length) continue;
      const m = await brief(org); const r = await send(to, m.subject, m.html);
      await admin.from('events').insert({ org_id: org.id, entity: 'org', entity_id: org.id, action: 'briefing_sent', meta: { to, ...r } });
      sent.push({ org: org.name, to, ...r });
    }
    return json({ ok: true, sent });
  }
  return json({ error: 'unknown action' }, 400);
});
