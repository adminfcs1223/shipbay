// notify-shipment — emails a client when ShipBay confirms their inbound delivery and when it is received at the warehouse.
// Called by the Postgres trigger inbound_client_email (migration shipment_client_emails) with { shipment_id, event }.
//   event 'confirmed' → the delivery was confirmed (approved_at set) and is on the warehouse schedule.
//   event 'received'  → the delivery was received and counted (status received or discrepancy).
// The function re-reads the shipment and only sends when its state matches the event, so a call can never send a false email.
// Recipients: the brand's active client logins plus its operations email; the contact email when there is neither.
// Switch: nothing is sent to clients unless platform_secrets has SHIPMENT_EMAILS = 'on'.
// { test: true } sends the same email to the owner address only, marked [Test], whatever the switch says.
// Each event is sent once per shipment; a sent email is logged in `events` (action email_confirmed / email_received).
// Guard: x-webhook-secret must match WEBHOOK_SECRET (platform_secrets, else function env). Secrets: RESEND_API_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => Response.json(b, { status });
const LOGIN_URL = 'https://auth.shipbay3pl.com';
const OWNER = 'derekh@shipbay3pl.com';
const FROM = 'shipbay <derekh@shipbay3pl.com>';
const TZ = 'America/New_York';
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const secret = async (key: string) => {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return data?.value || Deno.env.get(key) || '';
};
// a date column (YYYY-MM-DD) has no time zone: format it as written
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const dayAt = (ts: string) => new Date(ts).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: TZ });
const timeAt = (ts: string) => new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ });
const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-US');

const SIG = `
  <p style="margin:26px 0 0;color:#101C2B"><b>shipbay</b><br>
  <span style="color:#5A6473;font-size:13px">115 Stryker Ln, Building 4, Hillsborough Township, NJ · (610) 478-5432 · <a href="https://www.shipbay3pl.com" style="color:#D14E00">shipbay3pl.com</a></span></p>`;
const BTN = `<p style="margin:22px 0"><a href="${LOGIN_URL}" style="background:#FF6B15;color:#fff;text-decoration:none;padding:13px 24px;border-radius:9px;font-weight:bold;display:inline-block">Open your portal →</a></p>`;
const wrap = (inner: string) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#101C2B;line-height:1.6">
    <div style="height:5px;background:#FF6B15;border-radius:3px;margin-bottom:22px"></div>${inner}${BTN}
    <p style="font-size:13.5px;color:#5A6473">Questions or changes? Reply to this email.</p>${SIG}</div>`;
const TD = 'padding:8px 10px;border-top:1px solid #E6E8EC;font-size:14px';
const TH = 'padding:8px 10px;font-size:12.5px;color:#8A93A3;text-align:left;font-weight:normal';
const facts = (rows: Array<[string, string]>) => rows.length
  ? `<table style="width:100%;border-collapse:collapse;margin:16px 0">${rows.map(([k, v]) => `<tr><td style="${TD};color:#8A93A3;white-space:nowrap;width:1%">${k}</td><td style="${TD}"><b>${esc(v)}</b></td></tr>`).join('')}</table>`
  : '';

type Line = { qty_expected: number | null; qty_received: number | null; qty_damaged: number | null; skus: { sku: string | null; name: string | null } | null };
const item = (l: Line) => `<td style="${TD}"><b>${esc(l.skus?.name || l.skus?.sku || 'Item')}</b>${l.skus?.name && l.skus?.sku ? `<br><span style="color:#8A93A3;font-size:12.5px">${esc(l.skus.sku)}</span>` : ''}</td>`;
const num = (v: string, mark = false) => `<td style="${TD};text-align:right;white-space:nowrap${mark ? ';color:#D14E00;font-weight:bold' : ''}">${v}</td>`;

function confirmedEmail(s: any, brand: string, lines: Line[]) {
  const ref = s.reference || 'Your delivery';
  const when = s.expected_at ? ` for <b>${day(s.expected_at)}</b>` : '';
  const rows: Array<[string, string]> = [];
  if (s.appt_starts_at) rows.push(['Dock appointment', `${dayAt(s.appt_starts_at)}, ${timeAt(s.appt_starts_at)}${s.appt_ends_at ? ` to ${timeAt(s.appt_ends_at)}` : ''} ET`]);
  if (s.carrier) rows.push(['Carrier', s.carrier]);
  if (s.tracking) rows.push(['Tracking', s.tracking]);
  if (Number(s.pallets) > 0) rows.push(['Pallets', n(s.pallets)]);
  if (Number(s.cartons) > 0) rows.push(['Cartons', n(s.cartons)]);
  const expected = lines.filter((l) => Number(l.qty_expected) > 0);
  const table = expected.length
    ? `<table style="width:100%;border-collapse:collapse;margin:16px 0"><tr><th style="${TH}">Item</th><th style="${TH};text-align:right">Expected</th></tr>${expected.map((l) => `<tr>${item(l)}${num(n(l.qty_expected))}</tr>`).join('')}</table>`
    : '';
  return {
    subject: `Confirmed: ${ref} is on the ShipBay schedule`,
    html: wrap(`
      <h1 style="font-size:24px;margin:0 0 14px;color:#101C2B">Your delivery is confirmed<span style="color:#FF6B15">.</span></h1>
      <p>Hi ${esc(brand)} team, we confirmed <b>${esc(ref)}</b>. It is on the warehouse schedule${when}.</p>
      ${facts(rows)}${table}
      <p>We will email you again when it is received and counted.</p>`),
  };
}

function receivedEmail(s: any, brand: string, lines: Line[]) {
  const ref = s.reference || 'Your delivery';
  const when = s.received_at ? ` on <b>${dayAt(s.received_at)}</b>` : '';
  const shown = lines.filter((l) => Number(l.qty_expected) > 0 || Number(l.qty_received) > 0 || Number(l.qty_damaged) > 0);
  const damaged = shown.some((l) => Number(l.qty_damaged) > 0);
  const differs = (l: Line) => Number(l.qty_expected) > 0 && Number(l.qty_received ?? 0) !== Number(l.qty_expected);
  const anyDiff = shown.some(differs);
  const table = shown.length
    ? `<table style="width:100%;border-collapse:collapse;margin:16px 0"><tr><th style="${TH}">Item</th><th style="${TH};text-align:right">Expected</th><th style="${TH};text-align:right">Received</th>${damaged ? `<th style="${TH};text-align:right">Damaged</th>` : ''}</tr>${shown.map((l) => `<tr>${item(l)}${num(Number(l.qty_expected) > 0 ? n(l.qty_expected) : '—')}${num(n(l.qty_received), differs(l))}${damaged ? num(Number(l.qty_damaged) > 0 ? n(l.qty_damaged) : '—', Number(l.qty_damaged) > 0) : ''}</tr>`).join('')}</table>`
    : '';
  return {
    subject: `Received: ${ref} is at ShipBay`,
    html: wrap(`
      <h1 style="font-size:24px;margin:0 0 14px;color:#101C2B">Your delivery is received<span style="color:#FF6B15">.</span></h1>
      <p>Hi ${esc(brand)} team, <b>${esc(ref)}</b> arrived at our Hillsborough warehouse and was counted${when}.</p>
      ${table}
      ${anyDiff ? `<p>Counts in orange differ from what was expected. Reply to this email if anything looks off.</p>` : ''}
      <p>The counts are in your portal.</p>`),
  };
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const given = req.headers.get('x-webhook-secret') ?? '';
  const want = [await secret('WEBHOOK_SECRET'), Deno.env.get('WEBHOOK_SECRET') ?? ''].filter(Boolean);
  if (!given || !want.includes(given)) return json({ error: 'forbidden' }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'bad request' }, 400); }
  const event = String(body.event ?? '');
  const id = String(body.shipment_id ?? '');
  const test = body.test === true;
  if (!['confirmed', 'received'].includes(event) || !/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'bad request' }, 400);

  const { data: s } = await admin.from('inbound_shipments')
    .select('id, org_id, reference, status, carrier, tracking, expected_at, received_at, pallets, cartons, approved_at, appt_starts_at, appt_ends_at, inbound_lines(qty_expected, qty_received, qty_damaged, skus(sku, name))')
    .eq('id', id).maybeSingle();
  if (!s) return json({ ok: false, reason: 'shipment not found' });
  const stateOk = event === 'confirmed'
    ? !!s.approved_at && ['expected', 'in_transit'].includes(s.status)
    : ['received', 'discrepancy'].includes(s.status);
  if (!stateOk) return json({ ok: false, reason: 'shipment is not in that state' });

  const { data: org } = await admin.from('orgs').select('name, contact_email, ops_email').eq('id', s.org_id).maybeSingle();
  if (!org) return json({ ok: false, reason: 'client not found' });

  const action = `email_${event}`;
  let to: string[] = [OWNER];
  if (!test) {
    if ((await secret('SHIPMENT_EMAILS')).toLowerCase() !== 'on') return json({ ok: false, reason: 'shipment emails are switched off' });
    const { data: sent } = await admin.from('events').select('id').eq('entity', 'inbound').eq('entity_id', s.id).eq('action', action).limit(1);
    if (sent?.length) return json({ ok: false, reason: 'already sent' });
    const { data: logins } = await admin.from('profiles').select('email, active').eq('org_id', s.org_id).in('role', ['client_admin', 'client_user']);
    const clean = (list: Array<string | null | undefined>) => [...new Set(list.map((e) => String(e ?? '').trim().toLowerCase())
      .filter((e) => EMAIL_RE.test(e) && !e.endsWith('@shipbay3pl.com')))];
    to = clean([...(logins ?? []).filter((p) => p.active !== false).map((p) => p.email), org.ops_email]);
    if (!to.length) to = clean([org.contact_email]);
    if (!to.length) return json({ ok: false, reason: 'no client email on file' });
  }

  const apiKey = await secret('RESEND_API_KEY');
  if (!apiKey) { console.error('notify-shipment: no RESEND_API_KEY'); return json({ ok: false, reason: 'missing RESEND_API_KEY' }); }
  const lines = (s.inbound_lines ?? []) as unknown as Line[];
  const msg = event === 'confirmed' ? confirmedEmail(s, org.name, lines) : receivedEmail(s, org.name, lines);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to, reply_to: OWNER, subject: `${test ? '[Test] ' : ''}${msg.subject}`, html: msg.html }),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    console.error('notify-shipment: Resend error', res.status, detail);
    return json({ ok: false, reason: `Resend ${res.status}`, detail });
  }
  if (!test) await admin.from('events').insert({ org_id: s.org_id, entity: 'inbound', entity_id: s.id, action, to_value: to.join(', '), meta: { to } });
  return json({ ok: true, event, test, sent_to: to.length });
});
