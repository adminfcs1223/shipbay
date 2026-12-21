// notify-team — emails for what happens between sales, ShipBay and clients (Derek, 2026-12-21).
//   { event: 'deal_submitted', quote_id }  → Derek: a rep pressed Submit Deal
//   { event: 'deal_returned',  quote_id }  → the rep: the deal came back to them from Deals
//   { event: 'deal_accepted',  quote_id }  → the rep: the deal was accepted
//   { event: 'client_inbound', shipment_id } → Derek: a client booked a delivery to the warehouse (waiting to be confirmed)
//   { event: 'return_logged', return_id }   → the client: a return arrived and needs their decision (link to Returns)
//   { event: 'return_decided', return_id }  → Derek: the client chose what to do with a return
// Called by the Postgres triggers notify_team_quote / notify_team_inbound. Guard: x-webhook-secret = WEBHOOK_SECRET.
// Each event is sent once per record (logged in `events` as notify_<event>). Secrets: RESEND_API_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => Response.json(b, { status });
const OWNER = 'derekh@shipbay3pl.com';
const LOGIN_URL = 'https://auth.shipbay3pl.com';
const CHOICE: Record<string, string> = { restock: 'Restock it', dispose: 'Dispose of it', hold: 'Hold it', send_back: 'Send it back to them', resend: 'Resend it with the postage due' };
const COND: Record<string, string> = { like_new: 'Like new', opened: 'Opened', damaged: 'Damaged' };
const FROM = 'shipbay <derekh@shipbay3pl.com>';
const APP = 'https://dashboard.shipbay3pl.com';
const TZ = 'America/New_York';
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const secret = async (key: string) => {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return data?.value || Deno.env.get(key) || '';
};
const when = (ts: string) => new Date(ts).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ });
const day = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00Z` : d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: d.length === 10 ? 'UTC' : TZ });
const money = (v: unknown) => (v == null || v === '' ? '—' : `$${Number(v).toFixed(2)}`);

const wrap = (kicker: string, title: string, inner: string, btn: string, href = APP) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#101C2B;line-height:1.6">
  <div style="height:5px;background:#FF6B15;border-radius:3px;margin-bottom:22px"></div>
  <p style="font-size:12px;letter-spacing:.14em;color:#D14E00;margin:0 0 6px"><b>${kicker}</b></p>
  <h1 style="font-size:22px;margin:0 0 14px">${title}<span style="color:#FF6B15">.</span></h1>${inner}
  <p style="margin:22px 0"><a href="${href}" style="background:#FF6B15;color:#fff;text-decoration:none;padding:12px 22px;border-radius:9px;font-weight:bold;display:inline-block">${btn} →</a></p>
  <p style="margin:26px 0 0;color:#5A6473;font-size:13px">shipbay.dashboard · automatic notice</p></div>`;
const row = (k: string, v: string) => `<tr><td style="padding:7px 10px;color:#5A6473;font-size:13px;border-top:1px solid #E6E8EC;white-space:nowrap">${k}</td><td style="padding:7px 10px;font-size:14px;border-top:1px solid #E6E8EC">${v}</td></tr>`;
const table = (rows: string) => `<table style="border-collapse:collapse;width:100%;background:#F7F6F3;border-radius:10px">${rows}</table>`;

async function repOf(q: any) {
  if (q.created_by) {
    const { data } = await admin.from('profiles').select('email, full_name').eq('id', q.created_by).maybeSingle();
    if (data?.email) return data;
  }
  const name = q.inputs?.deal_submitted_by;
  if (name) {
    const { data } = await admin.from('profiles').select('email, full_name').ilike('full_name', name).limit(1);
    if (data?.[0]?.email) return data[0];
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const given = req.headers.get('x-webhook-secret') ?? '';
  const want = [await secret('WEBHOOK_SECRET'), Deno.env.get('WEBHOOK_SECRET') ?? ''].filter(Boolean);
  if (!given || !want.includes(given)) return json({ error: 'forbidden' }, 403);
  const b = await req.json().catch(() => ({}));
  const event = String(b.event ?? ''); const test = b.test === true;
  const id = String(b.quote_id ?? b.shipment_id ?? b.return_id ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'bad request' }, 400);

  let to: string[] = []; let subject = ''; let html = ''; let orgId: string | null = null; let entity = 'quote';
  if (event.startsWith('deal_')) {
    const { data: q } = await admin.from('quotes').select('*').eq('id', id).maybeSingle();
    if (!q) return json({ ok: false, reason: 'quote not found' });
    orgId = q.org_id; const r = q.rates || {}; const i = q.inputs || {};
    const facts = table(row('Company', `<b>${esc(q.company)}</b>`) + row('Contact', esc([q.contact_name, q.contact_email].filter(Boolean).join(' · ') || '—'))
      + row('Volume', `${esc(i.orders ?? '—')} orders / month`) + row('Pick & pack', `${money(r.pick_first)} first unit · ${money(r.pick_addl)} each additional`)
      + row('Storage', `${money(r.storage_pallet)} per pallet / month`) + row('Account fee · minimum', `${money(r.account_fee)} · ${money(r.minimum)}`));
    if (event === 'deal_submitted') {
      if (!i.deal_submitted_at) return json({ ok: false, reason: 'not submitted' });
      to = [OWNER]; subject = `Deal submitted: ${q.company}${i.deal_submitted_by ? ` (${i.deal_submitted_by})` : ''}`;
      html = wrap('NEW DEAL', `${esc(i.deal_submitted_by || 'Sales')} submitted ${esc(q.company)}`, `<p>Submitted ${when(i.deal_submitted_at)}. It’s in your Deals tab to finish and return or accept.</p>${facts}`, 'Open Deals');
    } else {
      const rep = await repOf(q);
      if (!rep?.email || !EMAIL_RE.test(rep.email)) return json({ ok: false, reason: 'no rep email' });
      to = [rep.email]; const first = String(rep.full_name || '').split(/\s+/)[0] || 'there';
      if (event === 'deal_returned') {
        if (!i.deal_returned_at) return json({ ok: false, reason: 'not returned' });
        subject = `Deal returned to you: ${q.company}`;
        html = wrap('DEAL RETURNED', `${esc(q.company)} is back with you`, `<p>Hi ${esc(first)}, ${esc(i.deal_returned_by || 'Derek')} finished the deal and sent it back to you ${when(i.deal_returned_at)}. The proposal and profit are on the deal now.</p>${facts}`, 'Open the deal');
      } else if (event === 'deal_accepted') {
        if (q.status !== 'accepted' || !q.decided_at) return json({ ok: false, reason: 'not accepted' });
        subject = `Deal accepted: ${q.company}`;
        html = wrap('DEAL ACCEPTED', `${esc(q.company)} was accepted`, `<p>Hi ${esc(first)}, the deal was accepted ${when(q.decided_at)}. ${esc(q.company)} now has an account; the next step is the contracts on their Contracts page.</p>${facts}`, 'Open My Clients');
      } else return json({ error: 'unknown event' }, 400);
    }
  } else if (event === 'client_inbound') {
    entity = 'inbound';
    const { data: s } = await admin.from('inbound_shipments').select('id, org_id, reference, status, carrier, tracking, expected_at, pallets, cartons, approved_at, notes, inbound_lines(qty_expected, skus(sku, name))').eq('id', id).maybeSingle();
    if (!s) return json({ ok: false, reason: 'shipment not found' });
    if (s.approved_at && !test) return json({ ok: false, reason: 'already confirmed (added by ShipBay)' });
    orgId = s.org_id;
    const { data: org } = await admin.from('orgs').select('name').eq('id', s.org_id).maybeSingle();
    const lines = ((s.inbound_lines ?? []) as any[]).map((l) => `${Number(l.qty_expected || 0).toLocaleString('en-US')} × ${esc(l.skus?.name || l.skus?.sku || 'item')}`).join('<br>') || '—';
    to = [OWNER]; subject = `New delivery from ${org?.name || 'a client'}${s.expected_at ? ` · ${day(s.expected_at)}` : ''}`;
    html = wrap('NEW RECEIVING', `${esc(org?.name || 'A client')} booked a delivery`, `<p>It’s waiting for you to confirm before it goes on the warehouse schedule.</p>${table(
      row('Reference', `<b>${esc(s.reference || '—')}</b>`) + row('Expected', s.expected_at ? day(s.expected_at) : 'Date to confirm')
      + row('Pallets · cartons', `${s.pallets ?? '—'} · ${s.cartons ?? '—'}`) + row('Carrier · tracking', esc([s.carrier, s.tracking].filter(Boolean).join(' · ') || '—'))
      + row('Products', lines) + (s.notes ? row('Notes', esc(s.notes)) : ''))}`, 'Confirm it');
  } else if (event === 'return_logged' || event === 'return_decided') {
    entity = 'return';
    const { data: r } = await admin.from('returns').select('*').eq('id', id).maybeSingle();
    if (!r) return json({ ok: false, reason: 'return not found' });
    orgId = r.org_id;
    const { data: org } = await admin.from('orgs').select('name, contact_email, ops_email').eq('id', r.org_id).maybeSingle();
    const items = ((r.items ?? []) as any[]).map((i) => `${Number(i.qty || 0).toLocaleString('en-US')} × ${esc(i.name || i.sku)}${i.condition ? ` (${COND[i.condition] || esc(i.condition)})` : ''}${i.kit_parts?.length ? `<br><span style="color:#5A6473;font-size:12.5px">includes ${i.kit_parts.map((c: any) => `${c.qty} × ${esc(c.name || c.sku)}`).join(', ')}</span>` : ''}`).join('<br>') || '—';
    const facts = table(row('Order', `<b>${esc(r.order_number || r.rma || '—')}</b>`) + row('Customer', esc(r.customer_name || '—')) + row('Received', r.received_at ? day(r.received_at) : '—')
      + row('Reason', esc(r.reason || '—') + (r.postage_due != null ? ` · $${Number(r.postage_due).toFixed(2)} due` : '')) + row('What came back', items) + (r.notes ? row('Notes', esc(r.notes)) : ''));
    if (event === 'return_logged') {
      if (r.disposition || !['received', 'inspected'].includes(r.status)) return json({ ok: false, reason: 'no decision needed' });
      if (test) to = [OWNER];
      else {
        const { data: logins } = await admin.from('profiles').select('email, active').eq('org_id', r.org_id).in('role', ['client_admin', 'client_user']);
        const clean = (list: Array<string | null | undefined>) => [...new Set(list.map((e) => String(e ?? '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e) && !e.endsWith('@shipbay3pl.com')))];
        to = clean([...(logins ?? []).filter((p: any) => p.active !== false).map((p: any) => p.email), org?.ops_email]);
        if (!to.length) to = clean([org?.contact_email]);
        if (!to.length) return json({ ok: false, reason: 'no client email on file' });
      }
      const opts = (r.reason === 'Postage due' ? ['resend', 'restock', 'dispose', 'hold', 'send_back'] : ['restock', 'dispose', 'hold', 'send_back']).map((k) => `<li>${CHOICE[k]}</li>`).join('');
      subject = `A return needs your decision: ${r.order_number || r.rma}`;
      html = wrap('RETURN RECEIVED', 'A return needs your decision', `<p>We received a return for ${esc(org?.name || 'your brand')}. We’re holding it until you tell us what to do with it.</p>${facts}<p style="margin-top:16px">Your options:</p><ul style="margin:0;padding-left:18px">${opts}</ul>${r.reason === 'Postage due' ? '<p style="font-size:13.5px;color:#5A6473">If you choose to resend it, we pay the postage due, send it on to your customer and add the postage to your next invoice.</p>' : ''}`, 'Decide in your dashboard', LOGIN_URL);
    } else {
      if (!r.disposition) return json({ ok: false, reason: 'no decision yet' });
      to = [OWNER]; subject = `${org?.name || 'Client'} decided on return ${r.order_number || r.rma}: ${CHOICE[r.disposition] || r.disposition}`;
      html = wrap('RETURN DECISION', `${esc(org?.name || 'The client')}: ${esc(CHOICE[r.disposition] || r.disposition)}`, `<p>Decided ${r.decided_at ? when(r.decided_at) : ''}.${r.decision_note ? ` Their note: “${esc(r.decision_note)}”` : ''}</p>${facts}<p>Do what they chose, then press <b>Mark done</b> on their Returns page.</p>`, 'Open Returns');
    }
  } else return json({ error: 'unknown event' }, 400);

  const action = `notify_${event}`;
  if (!test) {
    const stamp = ['deal_submitted', 'deal_returned', 'return_decided'].includes(event);
    const { data: prior } = await admin.from('events').select('id, meta').eq('entity', entity).eq('entity_id', id).eq('action', action).order('created_at', { ascending: false }).limit(1);
    // a deal can be submitted or returned more than once; send again only for a new submission / return
    if (prior?.length && (!stamp || prior[0].meta?.stamp === b.stamp)) return json({ ok: false, reason: 'already sent' });
  }
  const apiKey = await secret('RESEND_API_KEY');
  if (!apiKey) return json({ ok: false, reason: 'no Resend key' });
  const res = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to, reply_to: OWNER, subject: `${test ? '[Test] ' : ''}${subject}`, html }) });
  const ok = res.ok; const err = ok ? null : `Resend ${res.status}: ${await res.text()}`;
  await admin.from('events').insert({ org_id: orgId, entity, entity_id: id, action: test ? `${action}_test` : action, meta: { to, ok, err, stamp: b.stamp ?? null } });
  return json({ ok, to, subject, err });
});
