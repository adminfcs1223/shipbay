// Quotes — every prospect quote: the model (DTC, batch drop, wholesale, FBA prep, launch, storage, project), the
// client's bill, the value-added services switched on, ShipBay's labor & cost model, the contribution at three
// volumes, and the proposal document that prints to PDF. Plus the standard rate card against industry benchmarks.
// Math lives in ../quote.js, the printed document in ../proposal.js; a quote row is just the saved inputs.
import { useEffect, useMemo, useState } from 'react';
import { supabase, fn } from '../lib';
import { compute, scenarios, phases, ratesFromCard, serviceList, money, pct, fmtVol, MODELS, MODEL, modelOf, isOneTime, VAS_GROUPS, VAS, INCLUDED, DEFAULT_INCLUDED, DEFAULT_PROPOSAL, standardCard, BENCHMARKS, BENCHMARK_SOURCES, DEFAULT_INPUTS, DEFAULT_COSTS, RATE_CARD_V2, POSTAGE_MARKUP_DEFAULT } from '../quote';
import { openProposal } from '../proposal';

const STATUS = { draft: ['Draft', 'muted'], sent: ['Sent', 'navy'], accepted: ['Accepted', 'ok'], declined: ['Declined', 'bad'], superseded: ['Superseded', 'muted'] };
const PACKAGING = [['client', 'Client-supplied'], ['shipbay', 'ShipBay supplies']];
const PARCEL = ['dtc', 'hybrid', 'subscription', 'launch'];

// Two ways in (Derek, 2026-12-21): from My Prospects (mode 'quotes') anyone on the team enters the quote and the shipping,
// ticks the value-added services the client may want, and presses Submit Deal. The owner's Deals tab (mode 'deals') holds the
// submitted deals with the advanced quote, value-added services, storage plan and the proposal.
const submitted = (q) => !!q.inputs?.deal_submitted_at;
// Return deal (Derek, 2026-12-21): the manager sends a finished deal back to sales; the rep then sees it, profit included.
export const dealReturned = (q) => !!q?.inputs?.deal_returned_at && q.inputs.deal_returned_at >= (q.inputs.deal_submitted_at || '');
export async function writeQuoteRateCard(d, orgId) {
  const r = d.rates; const intro = Number(r.intro?.months) > 0;
  const today = new Date(); const addM = (mo) => { const t = new Date(today); t.setMonth(t.getMonth() + mo); return t.toISOString().slice(0, 10); };
  await supabase.from('rate_cards').update({ status: 'retired', effective_to: today.toISOString().slice(0, 10) }).eq('org_id', orgId).eq('scope', 'org').eq('status', 'current');
  const base = { org_id: orgId, scope: 'org', status: 'current', storage_pallet: r.storage_pallet, storage_shelf: r.storage_shelf, storage_bin: r.storage_bin, receiving_pallet: r.receiving_pallet, receiving_carton: r.receiving_carton, returns_fee: r.returns, packaging_mailer: r.mailer, packaging_box_single: r.box_single, packaging_box_double: r.box_double, intl_surcharge: r.intl, monthly_minimum: r.minimum, postage_markup_pct: r.postage_markup_pct, postage_guarantee_avg: r.postage_guarantee_avg || null, extras: { returns_addl: r.returns_addl, b2b_order: r.b2b_order, b2b_unit: r.b2b_unit, pallet_build: r.pallet_build, assembly: r.assembly, fba_prep: r.fba_prep, fba_carton: r.fba_carton, pallet_move: r.pallet_move, kitting_hr: r.project_hr, kit_rate: r.kit_rate, services: d.services, model: d.model } };
  const rows = [];
  if (intro) rows.push({ ...base, label: `${d.label} — founding (${r.intro.months} mo)`, effective_from: today.toISOString().slice(0, 10), effective_to: addM(r.intro.months), pick_pack_first: r.intro.pick_first ?? r.pick_first, pick_pack_addl: r.intro.pick_addl ?? r.pick_addl, storage_waived_until: Number(r.storage_waived_months) ? addM(Number(r.storage_waived_months)) : null, minimum_waived_until: Number(r.minimum_waived_months) ? addM(Number(r.minimum_waived_months)) : null, storage_waived_months: r.storage_waived_months || 0, minimum_waived_months: r.minimum_waived_months || 0, notes: `From quote "${d.label}"` });
  rows.push({ ...base, label: intro ? `${d.label} — standard` : d.label, status: intro ? 'draft' : 'current', effective_from: intro ? addM(r.intro.months) : today.toISOString().slice(0, 10), pick_pack_first: r.pick_first, pick_pack_addl: r.pick_addl, storage_waived_months: 0, minimum_waived_months: 0, notes: `From quote "${d.label}"` });
  const { error } = await supabase.from('rate_cards').insert(rows);
  return error ? error.message : null;
}

// A submitted deal opened from My Clients (Derek, 2026-12-21) is set up like a client right away: the brand gets its account
// (status onboarding) with the quoted rates as its rate card. Creating an account marks the sales lead signed, so the lead's
// stage is put back; it becomes signed when the deal is accepted.
// One account per deal (fix 2026-12-21): opening the same deal twice at once made two PRIVATES accounts. Calls for the same
// quote share one run, and the quote's account is re-read from the database before a new one is made.
const dealOrgRuns = new Map();
export function ensureDealOrg(q) {
  if (q.org_id) return Promise.resolve({ id: q.org_id });
  if (!dealOrgRuns.has(q.id)) dealOrgRuns.set(q.id, makeDealOrg(q).finally(() => setTimeout(() => dealOrgRuns.delete(q.id), 5000)));
  return dealOrgRuns.get(q.id);
}
async function makeDealOrg(q) {
  const { data: fresh } = await supabase.from('quotes').select('org_id').eq('id', q.id).maybeSingle();
  if (fresh?.org_id) return { id: fresh.org_id };
  const name = (q.company || '').trim() || 'New client';
  let prior = null;
  if (q.lead_id) prior = (await supabase.from('sales_leads').select('id, stage, won_at').eq('id', q.lead_id).maybeSingle()).data;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Math.random().toString(36).slice(2, 6);
  const { data: org, error } = await supabase.from('orgs').insert({ name, slug, contact_name: q.contact_name || null, contact_email: q.contact_email || null, contact_phone: q.contact_phone || null }).select('id').single();
  if (error) return { error: error.message };
  await supabase.from('quotes').update({ org_id: org.id }).eq('id', q.id);
  const { data: linked } = await supabase.from('sales_leads').select('id, stage').eq('org_id', org.id);
  for (const l of linked || []) {
    const back = prior && prior.id === l.id ? { stage: prior.stage, won_at: prior.won_at } : { stage: 'quoted', won_at: null };
    await supabase.from('sales_leads').update(back).eq('id', l.id);
  }
  if (q.rates) await writeQuoteRateCard(q, org.id);
  return { id: org.id };
}

export default function Quotes({ me, params, embedded = false, mode = 'quotes' }) {
  const deals = mode === 'deals';
  const [quotes, setQuotes] = useState(null); const [accounts, setAccounts] = useState([]); const [prefill, setPrefill] = useState(null);
  const [card, setCard] = useState(null);
  const [sel, setSel] = useState(deals ? 'card' : null);
  const [msg, setMsg] = useState(null);
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const load = async () => {
    const [{ data: q }, { data: c }] = await Promise.all([
      supabase.from('quotes').select('*').order('company').order('internal_only').order('created_at'),
      supabase.from('rate_cards').select('*').eq('scope', 'standard').eq('status', 'current').maybeSingle(),
    ]);
    setQuotes(q || []); setCard(c || null);
    if (q?.length && (!deals || !c)) setSel((cur) => (cur === 'card' || !cur ? (deals ? (q.find(submitted)?.id || 'card') : q[0].id) : cur));   // keep a quote opened from My Prospects
    supabase.from('sales_leads').select('id, company, contact_name, email, phone, domain, stage, org_id').not('stage', 'in', '("dnc","lost")').order('company').then(({ data }) => setAccounts(data || []));
  };
  useEffect(() => { load(); }, []);
  // opened from a contact card: jump to that quote, or start a new one for that account
  useEffect(() => { if (params?.quote) setSel(params.quote); }, [params?.quote]);
  useEffect(() => { if (params?.add) setAdding(true); }, [params?.add]);   // My Clients → + Add prospect
  useEffect(() => { if (!params?.lead) return; supabase.from('sales_leads').select('id, company, contact_name, email, phone, org_id').eq('id', params.lead).maybeSingle().then(({ data }) => { if (data) { setPrefill({ lead_id: data.id, org_id: data.org_id, company: data.company || '', contact_name: data.contact_name || '', contact_email: data.email || '', contact_phone: data.phone || '' }); setAdding(true); } }); }, [params?.lead]);

  const flash = (kind, text) => setMsg({ kind, text });
  const createQuote = async (f) => {
    const orders = Number(f.orders) || DEFAULT_INPUTS.orders;
    const c = standardCard(card);
    const rates = ratesFromCard(c, orders, f.model, Number(f.inputs?.drops_per_month) || 1);
    const inputs = { ...DEFAULT_INPUTS, ...(f.model === 'subscription' ? { batch_share: 1, batch_days: 3, drops_per_month: 1, units_per_order: 1 } : {}), ...(f.model === 'launch' ? { batch_days: 5, storage_months: 2, pallets: 6, inbound_pallets: 6 } : {}), ...(f.model === 'b2b' ? { pallets_out: 2 } : {}), ...(f.inputs || {}), orders };
    const { data, error } = await supabase.from('quotes').insert({ company: f.company.trim(), contact_name: f.contact_name || null, contact_email: f.contact_email || null, contact_phone: f.contact_phone || null, lead_id: f.lead_id || null, org_id: f.org_id || null, label: f.label || 'Quote', model: f.model, inputs, rates, costs: DEFAULT_COSTS, services: {}, proposal: { included: DEFAULT_INCLUDED }, scenarios: [Math.round(orders * 0.75), orders, Math.round(orders * 1.5)], created_by: me?.id || null }).select('id').single();
    if (error) return flash('err', error.message);
    setAdding(false); setPrefill(null); await load(); setSel(data.id);
  };


  // A closed quote (decided_at set: closed by hand, or made into a client's rate card) leaves the main list for Closed quotes below.
  const mine = useMemo(() => (quotes || []).filter((q) => !deals || submitted(q)), [quotes, deals]);
  const groups = useMemo(() => { const g = {}; for (const q of mine) if (!q.decided_at) (g[q.company] ||= []).push(q); return g; }, [mine]);
  const closed = useMemo(() => mine.filter((q) => q.decided_at).sort((a, b) => (b.decided_at > a.decided_at ? 1 : -1)), [quotes]);
  const item = (q) => (
    <li key={q.id}><button className={`qitem ${sel === q.id ? 'active' : ''}`} onClick={() => setSel(q.id)}>
      <div className="top"><b>{q.company}</b>{dealReturned(q) ? <span className="statuspill ok">Returned to sales</span> : submitted(q) && q.status === 'draft' ? <span className="statuspill warn">{deals ? 'To finish' : 'Deal submitted'}</span> : <span className={`statuspill ${STATUS[q.status]?.[1]}`}>{STATUS[q.status]?.[0]}</span>}</div>
      <div className="meta"><span className="pill tiny">{MODEL[modelOf(q)].short}</span> {q.label}{q.internal_only ? ' · internal' : ''} · {fmtVol(q, q.inputs?.orders)}{q.contact_name ? ` · ${q.contact_name}` : ''}{q.decided_at ? ` · closed ${new Date(q.decided_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}</div>
    </button></li>
  );
  const current = sel !== 'card' ? (quotes || []).find((q) => q.id === sel) : null;

  return (
    <>
      {!embedded && <div className="pagehead">
        <div><h1>{deals ? 'Deals' : 'Quotes'}<span className="dot">.</span></h1></div>
        <div className="glance">
          <div><small>Quotes</small><b>{(quotes || []).filter((q) => !q.internal_only).length}</b></div>
          <div><small>Sent</small><b>{(quotes || []).filter((q) => q.status === 'sent').length}</b></div>
          <div><small>Accepted</small><b>{(quotes || []).filter((q) => q.status === 'accepted').length}</b></div>
        </div>
      </div>}
      {msg && <div className={`msg ${msg.kind} flash`}>{msg.text}<button onClick={() => setMsg(null)} aria-label="Dismiss">×</button></div>}

      <div className="ops quotes">
        <div className="card queue">
          <div className="cardhead"><h3>{deals ? 'Deals' : 'Prospects'}</h3><div className="spacer" />{!deals && <button className="btn-xs primary" onClick={() => setAdding(true)}>+ New quote</button>}</div>
          <ul className="queuelist">
            {deals && <li><button className={`qitem ${sel === 'card' ? 'active' : ''}`} onClick={() => setSel('card')}><div className="top"><b>Standard rate card</b><span className={`pill ${card ? 'connected' : 'pending'}`}>{card ? 'current' : 'missing'}</span></div><div className="meta">Published tiers · industry comparison · printable</div></button></li>}
            {quotes === null ? <li className="empty">Loading…</li> : !Object.keys(groups).length ? <li className="empty">{deals ? 'No deals submitted yet.' : 'No quotes yet.'}</li> : Object.values(groups).map((list) => list.map(item))}
            {closed.length > 0 && <li><button className="qitem closedtoggle" aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}><div className="top"><b>Closed quotes ({closed.length})</b><span aria-hidden="true">{showClosed ? '−' : '+'}</span></div></button></li>}
            {showClosed && closed.map(item)}
          </ul>
        </div>

        {deals && sel === 'card' ? <RateCard card={card} onSaved={() => { load(); flash('ok', 'Standard rate card saved.'); }} onErr={(t) => flash('err', t)} me={me} />
          : current ? <QuoteDetail key={`${current.id}${current.decided_at || ''}${current.inputs?.deal_submitted_at || ''}`} q={current} card={card} mode={mode} me={me} onSaved={(t) => { load(); flash('ok', t || 'Quote saved.'); }} onErr={(t) => flash('err', t)} />
          : <div className="card detail"><div className="empty">{deals ? 'Pick a deal on the left.' : 'Pick a quote on the left, or start a new one.'}</div></div>}
      </div>
      {adding && <NewQuote onClose={() => { setAdding(false); setPrefill(null); if (params?.back) params.back(); }} onCreate={createQuote} prefill={prefill} accounts={accounts} card={card} />}
    </>
  );
}

/* ---------- new quote: the basics from the rate-card sheet → a quote, instantly ---------- */
function NewQuote({ onClose, onCreate, prefill, accounts = [], card }) {
  const [f, setF] = useState({ company: '', contact_name: '', contact_email: '', contact_phone: '', lead_id: null, org_id: null, label: 'Quote', model: 'dtc', orders: 500, inputs: { ...QUICK_DEFAULTS }, ...(prefill || {}) });
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(1);
  const setI = (k, v) => setF((x) => ({ ...x, inputs: { ...x.inputs, [k]: v } }));
  const pickCompany = (v) => { const a = accounts.find((x) => (x.company || '').toLowerCase() === v.trim().toLowerCase()); setF(a ? { ...f, company: a.company, lead_id: a.id, org_id: a.org_id || null, contact_name: f.contact_name || a.contact_name || '', contact_email: f.contact_email || a.email || '', contact_phone: f.contact_phone || a.phone || '' } : { ...f, company: v, lead_id: null, org_id: null }); };
  const linked = f.lead_id ? accounts.find((x) => x.id === f.lead_id) : null;
  // live bill from the standard card
  const c = standardCard(card); const orders = Number(f.orders) || 0;
  const draft = { model: f.model, inputs: { ...DEFAULT_INPUTS, ...(f.model === 'subscription' ? { batch_share: 1, batch_days: 3, units_per_order: 1 } : {}), ...f.inputs, orders }, rates: ratesFromCard(c, orders, f.model, Number(f.inputs.drops_per_month) || 1), costs: DEFAULT_COSTS, services: {} };
  const m = useMemo(() => compute(draft), [JSON.stringify(draft)]);
  const submit = async (e) => { e.preventDefault(); if (!f.company.trim()) return; setBusy(true); await onCreate(f); setBusy(false); };
  return (
    // Clicking outside doesn't close it (Derek, 2026-12-21): only Cancel does.
    <div className="overlay">
      <form className="modal xwide quick" onSubmit={submit}>
        <div className="cardhead"><h3>New quote<span className="dot">.</span></h3><span className="sm">Their basics in, a quote out — from the {c.label || 'standard rate card'}.</span><div className="spacer" /><button type="button" className="btn-xs" onClick={onClose}>×</button></div>
        {step === 2 ? <div className="quickform">
          <ShippingForm ship={f.inputs.shipping} setShip={(v) => setI('shipping', v)} />
          <div className="actions" style={{ marginTop: 16 }}><button type="button" className="btn-sm" onClick={() => setStep(1)}>← Back</button><button className="btn-sm primary" disabled={busy || !f.company.trim()}>{busy ? 'Creating…' : 'Create quote'}</button></div>
        </div> :
        <div className="quickgrid">
          <div className="quickform">
            <div className="lbl">Who</div>
            <div className="grid2">
              <div className="field"><label>Company</label><input list="acctlist" value={f.company} onChange={(e) => pickCompany(e.target.value)} autoFocus required /><datalist id="acctlist">{accounts.map((a) => <option key={a.id} value={a.company || ''}>{[a.contact_name, a.email].filter(Boolean).join(' · ')}</option>)}</datalist>{linked ? <small className="ok">Linked to the account in Sales{linked.org_id ? ' (already a client)' : ''}.</small> : f.company.trim() ? <small>New company — an account is created in Sales with it.</small> : null}</div>
              <div className="field"><label>Contact</label><input value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} /></div>
              <div className="field"><label>Email</label><input type="email" value={f.contact_email} onChange={(e) => setF({ ...f, contact_email: e.target.value })} /></div>
              <div className="field"><label>Phone</label><input value={f.contact_phone} onChange={(e) => setF({ ...f, contact_phone: e.target.value })} /></div>
            </div>
            <AboutThem inputs={f.inputs} setI={setI} />
            <QuickForm model={f.model} setModel={(k) => setF({ ...f, model: k })} orders={f.orders} setOrders={(v) => setF({ ...f, orders: v })} inputs={f.inputs} setI={setI} />
          </div>
          <div className="quickbill">
            <BillCard m={m} model={f.model} tier={draft.rates.tier} />
            <div className="actions"><button type="button" className="btn-sm" onClick={onClose}>Cancel</button><button type="button" className="btn-sm primary" disabled={!f.company.trim()} onClick={() => setStep(2)}>Shipping →</button></div>
          </div>
        </div>}
      </form>
    </div>
  );
}

/** the inputs on the rate-card sheet, nothing else */
const QUICK_DEFAULTS = { units_per_order: 1, packaging: 'client', box_share: 0.2, pallets: 2, pallets_60: 0, pallets_72: 0, half_pallets: 0, shelves: 4, bins: 0, inbound_pallets: 1, inbound_addl_skus: 0, inbound_mixed_pallets: 0, inbound_cartons: 5, returns: 5, intl_share: 0.02, label_units: 0, b2b_orders: 0, drops_per_month: 1, batch_days: 3, skus: 25 };
// The first questions after contact info (Derek, 2026-12-19): what they sell, where they sell it, and what they expect from us.
// Kept on the quote's inputs (inputs.product, inputs.channels, inputs.expectations); no pricing reads them.
// Shipping page (Derek, 2026-12-19): per-SKU weight is the only required field; the rest helps quote postage.
const SHIP_SERVICES = ['Ground (3–5 days)', '2-day', 'Overnight', 'Cheapest available'];
const blankSku = () => ({ name: '', weight: '', l: '', w: '', h: '', own_box: false });
export function ShippingForm({ ship, setShip, markupPct, onUseAvg, est }) {
  const s = { skus: [blankSku()], services: [], ...(ship || {}) };
  const set = (k, v) => setShip({ ...s, [k]: v });
  const setSku = (i, k, v) => set('skus', s.skus.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const flip = (c) => set('services', s.services.includes(c) ? s.services.filter((x) => x !== c) : [...s.services, c]);
  const cell = { width: '100%' };
  return (
    <>
      <div className="lbl">Products</div>
      <table className="tbl shiptbl"><thead><tr><th>SKU / product</th><th>Weight (lb) *</th><th>L (in)</th><th>W (in)</th><th>H (in)</th><th>Ships in own box</th><th></th></tr></thead><tbody>
        {s.skus.map((x, i) => <tr key={i}>
          <td><input style={cell} value={x.name} onChange={(e) => setSku(i, 'name', e.target.value)} placeholder="e.g. 8 oz candle" /></td>
          <td><input style={cell} type="number" step="0.01" min="0.01" required value={x.weight} onChange={(e) => setSku(i, 'weight', e.target.value)} /></td>
          {['l', 'w', 'h'].map((k) => <td key={k}><input style={cell} type="number" step="0.1" min="0" value={x[k]} onChange={(e) => setSku(i, k, e.target.value)} /></td>)}
          <td><input type="checkbox" checked={!!x.own_box} onChange={(e) => setSku(i, 'own_box', e.target.checked)} /></td>
          <td>{s.skus.length > 1 && <button type="button" className="btn-xs" onClick={() => set('skus', s.skus.filter((_, j) => j !== i))}>×</button>}</td>
        </tr>)}
      </tbody></table>
      <button type="button" className="btn-xs" onClick={() => set('skus', [...s.skus, blankSku()])}>+ Add SKU</button>
      <div className="lbl">Shipping speed their customers expect</div>
      <div className="modelrow">{SHIP_SERVICES.map((c) => <button type="button" key={c} className={s.services.includes(c) ? 'on' : ''} onClick={() => flip(c)}>{c}</button>)}</div>
      <div className="qrow">
        <Num label="Average postage today" value={s.current_avg ?? ''} onChange={(v) => set('current_avg', v)} step={0.01} prefix="$" small help="per order, if they know it" />
        <Num label="Ships outside the US" value={s.intl_pct ?? ''} onChange={(v) => set('intl_pct', v)} suffix="%" small />
        <Num label="Go to businesses" value={s.commercial_pct ?? ''} onChange={(v) => set('commercial_pct', v)} suffix="%" small help="rest residential" />
      </div>
      <div className="grid2">
        <div className="field"><label>Where most orders go</label><input value={s.regions || ''} onChange={(e) => set('regions', e.target.value)} placeholder="e.g. West Coast, Texas, nationwide" /></div>
        <div className="field"><label>Carrier they use now</label><input value={s.carrier || ''} onChange={(e) => set('carrier', e.target.value)} placeholder="USPS, UPS, FedEx, a 3PL's rates…" /></div>
        <div className="field"><label>Free-shipping threshold</label><input value={s.free_ship || ''} onChange={(e) => set('free_ship', e.target.value)} placeholder="e.g. free over $50" /></div>
        <div className="field"><label>Signature, insurance or high-value items</label><input value={s.signature || ''} onChange={(e) => set('signature', e.target.value)} /></div>
      </div>
      <label className="sm" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}><input type="checkbox" checked={!!s.hazmat} onChange={(e) => set('hazmat', e.target.checked)} /> Hazmat: batteries, aerosols, perfume, alcohol or liquids</label>
      <div className="field" style={{ marginTop: 8 }}><label>Anything else about shipping</label><textarea rows={2} style={{ width: '100%' }} value={s.notes || ''} onChange={(e) => set('notes', e.target.value)} /></div>
      {est?.source === 'estimate' && <div style={{ marginTop: 14 }}><div className="lbl">Estimated postage (until carrier rates connect)</div>
        <table className="tbl shiptbl"><thead><tr><th>SKU</th><th>Billable weight</th><th>USPS Ground Advantage, avg across zones</th></tr></thead><tbody>
          {est.per.map((x, i) => <tr key={i}><td>{x.name || `SKU ${i + 1}`}</td><td>{x.billable} lb</td><td>{money(x.rate)}</td></tr>)}
        </tbody></table>
        <div className="sm" style={{ marginTop: 4 }}>Average {money(est.rate)} per parcel, plus {markupPct}% markup = {money(est.rate * (1 + (Number(markupPct) || 0) / 100))}. Weighted by "Where most orders go"; box size counts when it's over 1 cubic foot.</div></div>}
      {onUseAvg && <RealRates s={s} set={set} markupPct={markupPct} onUseAvg={onUseAvg} />}
    </>
  );
}
/** Real postage from ShipHero (shipping-quote function): cheapest rate per SKU to a near, mid and far address, plus the quote's markup. */
function RealRates({ s, set, markupPct, onUseAvg }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const r = s.rates; const mk = Number(markupPct) || 0;
  const run = async () => {
    setBusy(true); setErr('');
    const res = await fn('shipping-quote', { action: 'quote', skus: s.skus.map((x) => ({ name: x.name, weight: Number(x.weight), l: Number(x.l), w: Number(x.w), h: Number(x.h) })) });
    setBusy(false);
    if (res.error) setErr(res.error); else set('rates', res);
  };
  const cost = (row) => Number(row?.cheapest?.cost);
  const got = (r?.results || []).filter((x) => cost(x) > 0);
  const avg = got.length ? got.reduce((a, x) => a + cost(x), 0) / got.length : 0;
  const withMk = (v) => v * (1 + mk / 100);
  const skuNames = [...new Set((r?.results || []).map((x) => x.sku))];
  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
      <div className="row" style={{ gap: 10, alignItems: 'center' }}><div className="lbl" style={{ margin: 0 }}>Real rates{r?.source === 'shiphero' ? ' from ShipHero' : r?.source ? ` from ${r.source === 'ups' ? 'UPS' : r.source} (your account rates)` : ''}</div><div className="spacer" /><button type="button" className="btn-sm primary" disabled={busy || !s.skus.some((x) => Number(x.weight) > 0)} onClick={run}>{busy ? 'Getting rates…' : r ? 'Get rates again' : 'Get real rates'}</button></div>
      {err && <div className="sm" style={{ color: '#B42318', marginTop: 6 }}>{err}</div>}
      {r && <>
        <table className="tbl shiptbl" style={{ marginTop: 8 }}><thead><tr><th>SKU</th>{(r.destinations || []).map((d) => <th key={d.key}>{d.label}</th>)}</tr></thead><tbody>
          {skuNames.map((n) => <tr key={n}><td>{n}</td>{(r.destinations || []).map((d) => { const x = r.results.find((y) => y.sku === n && y.dest === d.key); const c = cost(x); return <td key={d.key}>{c > 0 ? <><b>{money(withMk(c))}</b><div className="sm">{x.cheapest.name} · cost {money(c)}</div>{(x.rates || []).length > 1 && <div className="sm" style={{ opacity: 0.75 }}>{x.rates.slice(1).map((o) => `${o.name.replace(/^UPS /, '')} ${money(withMk(Number(o.cost)))}`).join(' · ')}</div>}</> : <span className="sm">{(x?.errors || [])[0] || 'no rate'}</span>}</td>; })}</tr>)}
        </tbody></table>
        <div className="row" style={{ gap: 10, alignItems: 'center', marginTop: 8 }}><span className="sm">Average {money(withMk(avg))} per parcel{mk ? ` with your ${mk}% markup (cost ${money(avg)})` : ''} · quoted {new Date(r.quoted_at).toLocaleString()}</span><div className="spacer" />{avg > 0 && <span className="sm">Used in this quote</span>}</div>
      </>}
    </div>
  );
}
// What the client might want (Derek, 2026-12-21): the rep ticks interest only; a manager prices them on the deal.
export function VasInterest({ inputs, setI }) {
  const on = inputs.vas_interest || [];
  const flip = (k) => setI('vas_interest', on.includes(k) ? on.filter((x) => x !== k) : [...on, k]);
  return (
    <>
      <div className="lbl">Value-added services they might want</div>
      {VAS_GROUPS.map(([gk, gl]) => { const list = VAS.filter((v) => v.group === gk && gk !== 'b2b'); return list.length ? (
        <div key={gk} style={{ marginBottom: 8 }}><div className="sm" style={{ marginBottom: 4 }}>{gl}</div>
          <div className="modelrow">{list.map((v) => <button type="button" key={v.key} className={on.includes(v.key) ? 'on' : ''} onClick={() => flip(v.key)} title={v.desc}>{v.label}</button>)}</div></div>) : null; })}
      <div className="field" style={{ marginTop: 8 }}><label>Other services they asked about</label><textarea rows={3} style={{ width: '100%' }} value={inputs.vas_notes || ''} onChange={(e) => setI('vas_notes', e.target.value)} placeholder="Anything not on the list: custom inserts, gift notes, special packing, bundles…" /></div>
    </>
  );
}
// Transfer plan (Derek, 2026-12-21): where their inventory is now, how it gets to Hillsborough, what the freight costs and
// when they go live. It prints in the proposal as the step-by-step move to ShipBay.
export const TRANSFER_METHODS = ['LTL freight', 'Full truckload', 'Parcel (cartons)', 'They deliver', 'ShipBay pickup (local)'];
export const TRANSFER_PAYS = ['They pay the carrier', 'Billed at cost on the first invoice', 'ShipBay covers it'];
function TransferPlan({ t, set }) {
  const txt = (k, label, ph) => <div className="field"><label>{label}</label><input value={t[k] || ''} onChange={(e) => set(k, e.target.value)} placeholder={ph} /></div>;
  const date = (k, label) => <div className="field"><label>{label}</label><input type="date" value={t[k] || ''} onChange={(e) => set(k, e.target.value)} /></div>;
  return (
    <div className="qgrid">
      <section>
        <div className="lbl">Where their inventory is now</div>
        <div className="grid2">{txt('from_name', 'Current 3PL / location', 'e.g. ShipMonk, their garage, a Shopify warehouse')}{txt('from_address', 'City, state (or full address)', 'e.g. Fort Lauderdale, FL')}</div>
        <div className="grid2">{txt('from_contact', 'Contact there', 'name, email or phone')}{txt('notice', 'Notice they owe their current 3PL', 'e.g. 30 days')}</div>
        <div className="qrow"><Num label="Pallets moving" value={t.pallets ?? ''} onChange={(v) => set('pallets', v)} small /><Num label="Cartons moving" value={t.cartons ?? ''} onChange={(v) => set('cartons', v)} small /><Num label="SKUs" value={t.skus ?? ''} onChange={(v) => set('skus', v)} small /></div>
      </section>
      <section>
        <div className="lbl">How it gets here</div>
        <div className="modelrow">{TRANSFER_METHODS.map((x) => <button type="button" key={x} className={t.method === x ? 'on' : ''} onClick={() => set('method', x)}>{x}</button>)}</div>
        <div className="qrow"><Num label="Freight cost (est.)" value={t.freight_cost ?? ''} onChange={(v) => set('freight_cost', v)} prefix="$" small /><Num label="Transit days" value={t.transit_days ?? ''} onChange={(v) => set('transit_days', v)} small /></div>
        <div className="lbl">Who pays the freight</div>
        <div className="modelrow">{TRANSFER_PAYS.map((x) => <button type="button" key={x} className={t.who_pays === x ? 'on' : ''} onClick={() => set('who_pays', x)}>{x}</button>)}</div>
        <div className="grid2">{date('ready_date', 'Ready to ship from there')}{date('golive_date', 'Target go-live with ShipBay')}</div>
      </section>
      <section>
        <div className="lbl">Plan notes</div>
        <div className="field"><label>Anything specific to their move (prints in the proposal)</label><textarea rows={5} style={{ width: '100%' }} value={t.notes || ''} onChange={(e) => set('notes', e.target.value)} placeholder="Split shipment, seasonal stock first, relabeling needed, cutover over a weekend, backlog their 3PL ships out…" /></div>
      </section>
    </div>
  );
}
// Storage plan (Derek, 2026-12-21): positions by size, what comes in, the storage rates and what it bills, and our space cost.
function StoragePlan({ d, m, setI, setR, oneTime }) {
  const i = d.inputs; const r = d.rates;
  const rows = m.lines.filter((l) => /^(storage|recv|label)/.test(l.key));
  const total = rows.reduce((a, l) => a + l.amount, 0);
  return (
    <div className="qgrid">
      <section>
        <div className="lbl">Positions they hold{oneTime ? '' : ' (monthly average)'}</div>
        <div className="qrow"><Num label={'Std pallets ≤48"'} value={i.pallets} onChange={(v) => setI('pallets', v)} small /><Num label={'Pallets ≤60"'} value={i.pallets_60 ?? 0} onChange={(v) => setI('pallets_60', v)} small /><Num label={'Tall ≤72"'} value={i.pallets_72 ?? 0} onChange={(v) => setI('pallets_72', v)} small /></div>
        <div className="qrow"><Num label="Half pallets" value={i.half_pallets ?? 0} onChange={(v) => setI('half_pallets', v)} small /><Num label="Shelves" value={i.shelves} onChange={(v) => setI('shelves', v)} small /><Num label="Bins" value={i.bins} onChange={(v) => setI('bins', v)} small />{oneTime && <Num label="Months stored" value={i.storage_months ?? 1} onChange={(v) => setI('storage_months', v)} small />}</div>
        <div className="lbl">Inbound{oneTime ? '' : ' / month'}</div>
        <div className="qrow"><Num label="Single-SKU pallets" value={i.inbound_pallets} onChange={(v) => setI('inbound_pallets', v)} small /><Num label="Extra SKUs on pallets" value={i.inbound_addl_skus ?? 0} onChange={(v) => setI('inbound_addl_skus', v)} small /><Num label="Mixed pallets" value={i.inbound_mixed_pallets ?? 0} onChange={(v) => setI('inbound_mixed_pallets', v)} small /></div>
        <div className="qrow"><Num label="Parcel cartons" value={i.inbound_cartons} onChange={(v) => setI('inbound_cartons', v)} small /><Num label="Units to label" value={i.label_units ?? 0} onChange={(v) => setI('label_units', v)} small /><Num label="SKUs" value={i.skus ?? 0} onChange={(v) => setI('skus', v)} small /></div>
        <div className="field" style={{ marginTop: 8 }}><label>Plan notes</label><textarea rows={4} style={{ width: '100%' }} value={i.storage_plan || ''} onChange={(e) => setI('storage_plan', e.target.value)} placeholder="Where it goes (racked lane, floor, shelving), seasonal peaks, slow movers, how it grows" /></div>
      </section>
      <section>
        <div className="lbl">Storage rates</div>
        <div className="qrow"><Num label={'Pallet ≤48"'} value={r.storage_pallet} onChange={(v) => setR('storage_pallet', v)} prefix="$" small /><Num label={'≤60"'} value={r.storage_pallet_60 ?? ''} onChange={(v) => setR('storage_pallet_60', v)} prefix="$" small /><Num label={'≤72"'} value={r.storage_pallet_72 ?? ''} onChange={(v) => setR('storage_pallet_72', v)} prefix="$" small /></div>
        <div className="qrow"><Num label="Half pallet" value={r.storage_half ?? ''} onChange={(v) => setR('storage_half', v)} prefix="$" small /><Num label="Shelf" value={r.storage_shelf} onChange={(v) => setR('storage_shelf', v)} prefix="$" small /><Num label="Bin" value={r.storage_bin} onChange={(v) => setR('storage_bin', v)} step={0.25} prefix="$" small /><Num label="Storage minimum" value={r.storage_min ?? ''} onChange={(v) => setR('storage_min', v)} prefix="$" small /></div>
      </section>
      <section>
        <div className="lbl">What it bills{oneTime ? '' : ' / month'}</div>
        <table className="ordertable bill"><tbody>
          {rows.length ? rows.map((l) => <tr key={l.key}><td>{l.label}</td><td className="n sm">{l.qty ? `${Number(l.qty).toLocaleString()} × ${money(l.rate)}` : ''}</td><td className="n">{money(l.amount)}</td></tr>) : <tr><td colSpan={3} className="sm">No storage or receiving yet.</td></tr>}
          <tr className="tot"><td colSpan={2}>Storage & receiving</td><td className="n">{money(total)}</td></tr>
          <tr><td colSpan={2} className="sm">Our space cost</td><td className="n sm">{money(m.cost.space)}</td></tr>
        </tbody></table>
      </section>
    </div>
  );
}
// Shipping is a number only once it's calculated from carrier rates (or a guaranteed average); until then it reads TBD (Derek, 2026-12-21).
const shipKnown = (m) => ['carrier', 'guarantee'].includes(m.postageSource);
const POSTAGE_SRC = { carrier: 'real carrier rates', estimate: 'estimated from their weights', guarantee: 'guaranteed average', average: 'what they pay today' };
const CHANNELS = ['Shopify', 'Amazon', 'TikTok Shop', 'Etsy', 'eBay', 'Walmart', 'Wholesale / B2B', 'Own website', 'Other'];
export function AboutThem({ inputs, setI }) {
  const ch = inputs.channels || [];
  const flip = (c) => setI('channels', ch.includes(c) ? ch.filter((x) => x !== c) : [...ch, c]);
  return (
    <>
      <div className="lbl">Product description</div>
      <div className="field"><textarea rows={2} style={{ width: "100%" }} value={inputs.product || ''} onChange={(e) => setI('product', e.target.value)} placeholder="What they sell, sizes, anything fragile, heavy or regulated" /></div>
      <div className="lbl">Sales channels</div>
      <div className="modelrow">{CHANNELS.map((c) => <button type="button" key={c} className={ch.includes(c) ? 'on' : ''} onClick={() => flip(c)}>{c}</button>)}</div>
      <div className="lbl">Expectations</div>
      <div className="field"><textarea rows={2} style={{ width: "100%" }} value={inputs.expectations || ''} onChange={(e) => setI('expectations', e.target.value)} placeholder="Ship times, cut-off, start date, growth, what went wrong with their last 3PL" /></div>
    </>
  );
}

export function QuickForm({ model, setModel, orders, setOrders, inputs, setI, compact = false }) {
  const M = MODEL[model]; const parcel = PARCEL.includes(model); const oneTime = isOneTime(model);
  return (
    <>
      <div className="lbl">Volume</div>
      <div className="qrow"><Num label={M.volume} value={orders} onChange={setOrders} small /><Num label="SKUs" value={inputs.skus ?? 0} onChange={(v) => setI('skus', v)} small help="first 100 free" />
        {model === 'subscription' && <><Num label="Drops / month" value={inputs.drops_per_month ?? 1} onChange={(v) => setI('drops_per_month', v)} small /><Num label="Ship window (days)" value={inputs.batch_days ?? 3} onChange={(v) => setI('batch_days', v)} small /></>}
        {model === 'hybrid' && <Num label="Wholesale orders / mo" value={inputs.b2b_orders ?? 0} onChange={(v) => setI('b2b_orders', v)} small />}
        {(model === 'b2b' || model === 'hybrid' || model === 'fba') && <Num label="Pallets built / mo" value={inputs.pallets_out ?? 0} onChange={(v) => setI('pallets_out', v)} small />}
        {model === 'fba' && <Num label="Cartons out / mo" value={inputs.cartons_out ?? 0} onChange={(v) => setI('cartons_out', v)} small />}
        {model === 'launch' && <Num label="Ship window (days)" value={inputs.batch_days ?? 5} onChange={(v) => setI('batch_days', v)} small />}
        {model === 'project' && <Num label="Kits" value={inputs.kits ?? 0} onChange={(v) => setI('kits', v)} small />}
        {model === 'storage' && <Num label="Pallet moves / mo" value={inputs.pallet_moves ?? 0} onChange={(v) => setI('pallet_moves', v)} small />}
      </div>
      {parcel && <><div className="lbl">Packaging</div>
        <div className="qrow"><label className="qf small"><span>Who supplies it</span><select value={inputs.packaging} onChange={(e) => { setI('packaging', e.target.value); setI('box_share', e.target.value === 'shipbay' ? 1 : 0.2); }}><option value="client">Supplied</option><option value="shipbay">Needs quotation</option></select></label></div></>}
      <div className="lbl">Space they need {oneTime ? '' : '(average positions held)'}</div>
      <div className="qrow">{model !== 'storage' && <Num label={'Std pallets ≤48"'} value={inputs.pallets} onChange={(v) => setI('pallets', v)} small />}<Num label={'Pallets ≤60"'} value={inputs.pallets_60 ?? 0} onChange={(v) => setI('pallets_60', v)} small /><Num label={'Tall ≤72"'} value={inputs.pallets_72 ?? 0} onChange={(v) => setI('pallets_72', v)} small /><Num label="Half pallets" value={inputs.half_pallets ?? 0} onChange={(v) => setI('half_pallets', v)} small /><Num label="Shelves" value={inputs.shelves} onChange={(v) => setI('shelves', v)} small /><Num label="Bins" value={inputs.bins} onChange={(v) => setI('bins', v)} small /></div>
      <div className="lbl">Inbound {oneTime ? '' : '/ month'}</div>
      <div className="qrow"><Num label="Single-SKU pallets" value={inputs.inbound_pallets} onChange={(v) => setI('inbound_pallets', v)} small /><Num label="Extra SKUs on pallets" value={inputs.inbound_addl_skus ?? 0} onChange={(v) => setI('inbound_addl_skus', v)} small help="+$5 each" /><Num label="Mixed pallets" value={inputs.inbound_mixed_pallets ?? 0} onChange={(v) => setI('inbound_mixed_pallets', v)} small help="unsorted, ≤10 SKUs" /><Num label="Parcel cartons" value={inputs.inbound_cartons} onChange={(v) => setI('inbound_cartons', v)} small /><Num label="Units to label" value={inputs.label_units ?? 0} onChange={(v) => setI('label_units', v)} small help="$0.25 each" /></div>
      {parcel && <><div className="lbl">Returns & international</div>
        <div className="qrow"><Num label={oneTime ? 'Returns expected' : 'Returns / mo'} value={inputs.returns} onChange={(v) => setI('returns', v)} small /><Num label="International share" value={inputs.intl_share} onChange={(v) => setI('intl_share', v)} step={0.01} min={0} small help="0.02 = 2%" /></div></>}
    </>
  );
}

/** the client's bill, line by line */
export function BillCard({ m, model, tier, title, profit = false }) {
  const M = MODEL[model] || MODEL.dtc; const unitWord = M.unit.replace(/s$/, '');
  return (
    <div className="billcard">
      <div className="billhead"><b>{title || (m.oneTime ? 'Project total' : 'A typical month')}</b>{tier && <span className="pill tiny">{tier}</span>}</div>
      <table className="bill"><tbody>
        {m.lines.filter((l) => l.amount || l.key === 'pack').map((l) => <tr key={l.key}><td>{l.label}</td><td className="n sm">{l.qty ? `${l.qty.toLocaleString()} × ${money(l.rate)}` : ''}</td><td className="n">{l.amount ? money(l.amount, 2) : '$0'}</td></tr>)}
        {m.vasLines.map((l) => <tr key={l.key}><td>{l.label}</td><td className="n sm">{l.qty ? `${l.qty.toLocaleString()} × ${money(l.rate)}` : ''}</td><td className="n">{money(l.amount, 2)}</td></tr>)}
      </tbody><tfoot>
        <tr className="tot"><td>Services{m.oneTime ? '' : ' / month'}</td><td></td><td className="n">{money(m.services, 0)}</td></tr>
        <tr><td className="sm">Per {unitWord}</td><td></td><td className="n sm">{money(m.servicesPerOrder)}</td></tr>
        {m.postage ? <tr><td>Shipping</td><td></td><td className="n">{shipKnown(m) ? money(m.postage, 0) : 'TBD'}</td></tr> : null}
        {m.postage && shipKnown(m) ? <tr className="tot"><td>Total{m.oneTime ? '' : ' / month'}</td><td></td><td className="n">{money(m.services + m.postage, 0)}</td></tr> : null}
        {m.setupTotal ? <tr><td className="sm">One-time</td><td></td><td className="n sm">{money(m.setupTotal, 0)}</td></tr> : null}
      </tfoot></table>
      <div className="sm billnote">$300 monthly minimum; the $125 account fee is on top.</div>
      {profit && <div className="billmargin"><span>ShipBay keeps</span><b className={m.contribution < 0 ? 'neg' : 'pos'}>{money(m.contribution, 0)}</b><span>{pct(m.margin)} · {m.laborHours} labor hrs</span></div>}
    </div>
  );
}

/* ---------- number input that keeps the draft editable ---------- */
function Num({ label, value, onChange, step = 1, min, prefix, suffix, help, small }) {
  return (
    <label className={`qf ${small ? 'small' : ''}`}>
      <span>{label}</span>
      <div className="qin">{prefix && <i>{prefix}</i>}<input type="number" step={step} min={min} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />{suffix && <i>{suffix}</i>}</div>
      {help && <small>{help}</small>}
    </label>
  );
}
function Txt({ label, value, onChange, rows, help, placeholder }) {
  return (
    <label className="qf text"><span>{label}</span>{rows ? <textarea rows={rows} value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /> : <input value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />}{help && <small>{help}</small>}</label>
  );
}

const norm = (q) => ({ model: modelOf(q), inputs: { ...DEFAULT_INPUTS, ...(q.inputs || {}) }, rates: { intro: { months: 0 }, ...(q.rates || {}) }, costs: { ...DEFAULT_COSTS, ...(q.costs || {}) }, services: q.services || {}, proposal: { ...DEFAULT_PROPOSAL, standardCard, ...(q.proposal || {}) }, scenarios: q.scenarios?.length ? q.scenarios : [q.inputs?.orders || 500], notes: q.notes, label: q.label, status: q.status, internal_only: q.internal_only, contact_name: q.contact_name, contact_email: q.contact_email, contact_phone: q.contact_phone });

// Saved-or-not check (fix 2026-12-21): Postgres jsonb stores object keys in its own order, so a plain JSON.stringify of the
// saved quote never matched what was on screen and Accept deal kept saying "Save first". Compare with keys sorted instead.
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => { o[key] = x[key]; return o; }, {}) : x));

/* ---------- Quote detail ---------- */
function QuoteDetail({ q, card, onSaved, onErr, mode = 'quotes', me }) {
  const full = mode === 'deals';
  // Reps see profit only once the manager sends the deal back (status Sent or Accepted). Derek, 2026-12-21.
  const [d, setD] = useState(() => ({ ...q, ...norm(q) }));
  const showProfit = full || dealReturned(d) || ['sent', 'accepted'].includes(d.status);
  const [phase, setPhase] = useState(null);
  const [tab, setTab] = useState('quote');
  const [busy, setBusy] = useState(false);
  const [showCosts, setShowCosts] = useState(true);
  const setI = (k, v) => setD((x) => ({ ...x, inputs: { ...x.inputs, [k]: v } }));
  const setR = (k, v) => setD((x) => ({ ...x, rates: { ...x.rates, [k]: v } }));
  const setIntro = (k, v) => setD((x) => ({ ...x, rates: { ...x.rates, intro: { ...(x.rates.intro || {}), [k]: v } } }));
  const setC = (k, v) => setD((x) => ({ ...x, costs: { ...x.costs, [k]: v } }));
  const setP = (k, v) => setD((x) => ({ ...x, proposal: { ...x.proposal, [k]: v } }));
  const setS = (key, patch) => setD((x) => ({ ...x, services: { ...x.services, [key]: { ...(x.services[key] || {}), ...patch } } }));
  const dirty = stable(norm(d)) !== stable(norm(q));

  const model = d.model; const M = MODEL[model]; const oneTime = isOneTime(model); const parcel = PARCEL.includes(model);
  const phs = useMemo(() => phases(d), [d]);
  const hasIntro = phs.length > 1;
  const cur = phs.find((p) => p.key === phase) || phs[0];
  const ph = cur.key;
  const vol = Number(d.inputs.orders) || 0;
  const m = useMemo(() => compute(d, vol, ph), [d, ph, vol]);
  const sc = useMemo(() => scenarios(d), [d]);
  const svc = useMemo(() => serviceList(d), [d]);
  const vasTotal = m.vasLines.reduce((s, l) => s + l.amount, 0);

  const payload = () => ({ model: d.model, inputs: d.inputs, rates: d.rates, costs: d.costs, services: d.services, proposal: d.proposal, scenarios: d.scenarios.map(Number).filter(Boolean), notes: d.notes, label: d.label, status: d.status, internal_only: d.internal_only, contact_name: d.contact_name, contact_email: d.contact_email, contact_phone: d.contact_phone });
  const save = async (extra = {}, okText) => {
    setBusy(true);
    const { error } = await supabase.from('quotes').update({ ...payload(), ...extra }).eq('id', q.id);
    setBusy(false);
    if (error) return onErr(error.message);
    onSaved(okText);
  };
  const useStandard = () => { const r = ratesFromCard(standardCard(card), vol, d.model, Number(d.inputs.drops_per_month) || 1); setD((x) => ({ ...x, rates: { ...r, intro: x.rates.intro || { months: 0 } } })); };
  const duplicate = async () => {
    const { error } = await supabase.from('quotes').insert({ org_id: q.org_id, company: q.company, ...payload(), label: `${d.label} (copy)`, status: 'draft' });
    if (error) return onErr(error.message); onSaved('Copied — it’s in the list as a draft.');
  };
  // Writes the quote's rates as the brand's rate card. Returns an error message, or null.
  const writeRateCard = (orgId) => writeQuoteRateCard(d, orgId);
  const toRateCard = async () => {
    if (!q.org_id) return onErr('This prospect isn’t a client yet. Press Accept deal to make them one.');
    if (!window.confirm(`Write these rates as ${q.company}’s rate card? Their current card is retired and billing uses the new one from today.`)) return;
    const e = await writeRateCard(q.org_id); if (e) return onErr(e);
    await save({ status: 'accepted', decided_at: new Date().toISOString() });
  };
  // Accept deal (Derek, 2026-12-21): the brand's account (made when the deal was first opened from My Clients, or now) gets
  // these rates as its rate card and the deal goes back to sales as Accepted. It stays in the Deals box until the signed
  // contracts are uploaded on the brand's Contracts page; the lead becomes signed then.
  const acceptDeal = async () => {
    if (dirty) return onErr('Save first.');
    if (!window.confirm(`Accept the deal and make ${q.company} a client? Their account gets these rates as its rate card, the deal goes back to sales as Accepted, and the contracts are generated on their Contracts page.`)) return;
    setBusy(true);
    const org = await ensureDealOrg({ ...q, ...d, rates: null });
    if (org.error) { setBusy(false); return onErr(org.error); }
    const e = await writeRateCard(org.id);
    setBusy(false); if (e) return onErr(`${q.company}’s account was made, but the rate card failed: ${e}`);
    await save({ org_id: org.id, status: 'accepted', decided_at: new Date().toISOString() }, `Deal accepted and sent back to sales. Open ${q.company} from the Deals box on My Clients to generate the contracts.`);
  };
  const skus = d.inputs.shipping?.skus || [];
  const shipReady = skus.length > 0 && skus.every((x) => Number(x.weight) > 0);
  const submitDeal = () => save({ inputs: { ...d.inputs, deal_submitted_at: new Date().toISOString(), deal_submitted_by: me?.full_name || me?.email || null, deal_returned_at: null, deal_returned_by: null } });
  const returnDeal = () => save({ inputs: { ...d.inputs, deal_returned_at: new Date().toISOString(), deal_returned_by: me?.full_name || me?.email || null } });
  const preview = (print) => { if (!openProposal({ ...q, ...d }, { print })) onErr('Your browser blocked the new tab — allow pop-ups for dashboard.shipbay3pl.com and try again.'); };

  const unitWord = M.unit.replace(/s$/, '');
  return (
    <div className="card detail quote">
      <div className="cardhead">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h3>{q.company} <input className="inline" value={d.label} onChange={(e) => setD({ ...d, label: e.target.value })} /></h3>
          <div className="small"><input className="inline sm" placeholder="Contact" value={d.contact_name || ''} onChange={(e) => setD({ ...d, contact_name: e.target.value })} /> · <input className="inline sm" placeholder="email" value={d.contact_email || ''} onChange={(e) => setD({ ...d, contact_email: e.target.value })} /> · <input className="inline sm" placeholder="phone" value={d.contact_phone || ''} onChange={(e) => setD({ ...d, contact_phone: e.target.value })} />{q.org_id ? ' · client' : ' · prospect'}</div>
        </div>
        <select className="statusselect" value={d.model} onChange={(e) => setD({ ...d, model: e.target.value })} title="Quote model">{MODELS.filter((x) => x.key === 'dtc' || x.key === d.model).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
        {full && <>
        <select className={`statusselect ${STATUS[d.status]?.[1]}`} value={d.status} onChange={(e) => setD({ ...d, status: e.target.value })}>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <label className="chk"><input type="checkbox" checked={!!d.internal_only} onChange={(e) => setD({ ...d, internal_only: e.target.checked })} /> internal</label>
        <button className="btn-sm" onClick={useStandard} title="Replace the price lines with the standard rate card at this volume">Use standard rates</button>
        <button className="btn-sm" onClick={duplicate}>Duplicate</button>
        </>}
        {q.decided_at ? <button className="btn-sm" onClick={() => save({ decided_at: null })} disabled={busy}>Reopen quote</button>
          : <button className="btn-sm" onClick={() => save({ decided_at: new Date().toISOString() })} disabled={busy}>Close quote</button>}
        {full && <>
        {q.org_id && !d.internal_only && <button className="btn-sm" onClick={toRateCard} disabled={busy}>Make it their rate card</button>}
        <button className="btn-sm" onClick={() => preview(false)}>Preview proposal</button>
        <button className="btn-sm" onClick={() => preview(true)} title="Opens the proposal and the print dialog — choose Save as PDF">Save PDF</button>
        {!q.decided_at && <button className="btn-sm primary" onClick={acceptDeal} disabled={busy}>Accept deal</button>}
        {q.inputs?.deal_submitted_at && (q.decided_at ? <span className="statuspill navy">Accepted · sent to sales</span> : dealReturned(q)
          ? <span className="statuspill ok" title={`Returned ${new Date(q.inputs.deal_returned_at).toLocaleString()}`}>Returned to sales</span>
          : <button className="btn-sm" onClick={returnDeal} disabled={busy || dirty} title={dirty ? 'Save first' : 'Send this deal back to the sales rep, profit and proposal included'}>Return deal</button>)}
        </>}
        {!full && (q.decided_at && q.status === 'accepted' ? <span className="statuspill ok">Deal accepted</span> : dealReturned(q)
          ? <span className="statuspill ok" title={`Returned ${new Date(q.inputs.deal_returned_at).toLocaleString()}${q.inputs.deal_returned_by ? ` by ${q.inputs.deal_returned_by}` : ''}`}>Deal returned</span>
          : q.inputs?.deal_submitted_at
          ? <span className="statuspill warn" title={`Submitted ${new Date(q.inputs.deal_submitted_at).toLocaleString()}${q.inputs.deal_submitted_by ? ` by ${q.inputs.deal_submitted_by}` : ''}`}>Deal submitted</span>
          : <button className="btn-sm primary" onClick={submitDeal} disabled={busy || !shipReady} title={shipReady ? 'Send this quote to a manager to finish' : 'Fill in the Shipping tab first (a weight for each SKU)'}>Submit Deal</button>)}
        <button className="btn-sm primary" onClick={() => save()} disabled={busy || !dirty}>{busy ? 'Saving…' : dirty ? 'Save' : 'Saved'}</button>
      </div>
      {dirty && <div className="sm" style={{ padding: '0 18px 6px', color: 'var(--muted)' }}>Unsaved changes — the proposal prints from what’s on screen, but save before you send it.</div>}

      {/* headline (Derek, 2026-12-21): services (+ shipping subtotal), shipping, fees tacked on, then the client's total cost (profit in Deals only) */}
      <div className="kpis">
        <div><small>Services{oneTime ? '' : ' / month'}{hasIntro ? ` · ${cur.label}` : ''}</small><b>{money(m.servicesOnly, 0)}</b><span>{money(m.servicesOnly / (vol || 1))} per {unitWord}{full && vasTotal ? ` · ${money(vasTotal, 0)} added services` : ''}</span></div>
        <div><small>Shipping{oneTime ? '' : ' / month'}</small><b>{!parcel ? money(0, 0) : shipKnown(m) ? money(m.postage, 0) : 'TBD'}</b><span>{!parcel ? 'none on this model' : shipKnown(m) ? `${vol.toLocaleString()} parcels × ${money(m.postageRate)} + ${m.markupPct}% · ${POSTAGE_SRC[m.postageSource] || ''}` : 'Get real rates on the Shipping tab to calculate it'}</span></div>
        <div><small>Fees{oneTime ? '' : ' / month'}</small><b>{money(m.fees, 0)}</b><span>{[...m.lines.filter((l) => ['account_fee', 'minimum', 'intl', 'storage_min'].includes(l.key) && l.amount).map((l) => `${l.label.replace(/ top-up$/, '')} ${money(l.amount, 0)}`), ...(m.setupTotal ? [`+ ${money(m.setupTotal, 0)} one-time`] : [])].join(' · ') || 'none'}</span></div>
        <div><small>Total cost{oneTime ? '' : ' / month'}</small><b>{money(parcel && !shipKnown(m) ? m.allIn - m.postage : m.allIn, 0)}</b><span>{parcel && !shipKnown(m) ? 'before shipping (TBD) · ' : ''}{showProfit && <>Profit <b className={m.contribution < 0 ? 'neg' : 'pos'}>{money(m.contribution, 0)}</b> · {pct(m.allIn ? m.contribution / m.allIn : 0)}</>}{m.setupTotal ? `${showProfit ? ' · ' : ''}+ ${money(m.setupTotal, 0)} one-time` : ''}</span></div>
      </div>
      <div className="qtabs">
        {hasIntro && <div className="seg">{phs.map((p) => <button key={p.key} className={ph === p.key ? 'on' : ''} onClick={() => setPhase(p.key)}>{p.label}{p.key === 'waived' ? ' · waivers' : p.key === 'intro' ? ' · founding rates' : ' · standard'}</button>)}</div>}
        <div className="spacer" />
        <div className="tabs">{(full ? [['quote', 'Quote'], ['shipping', 'Shipping'], ['pricing', 'Advanced quote'], ['storage', 'Storage plan'], ['transfer', 'Transfer plan'], ['services', `Value-added services${svc.filter((s) => s.on).length ? ` · ${svc.filter((s) => s.on).length}` : ''}`], ['proposal', 'Proposal']] : [['quote', 'Quote'], ['shipping', 'Shipping']]).map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      </div>

      {tab === 'quote' && (
        <div className="quickgrid detailquick">
          <div className="quickform">
            <AboutThem inputs={d.inputs} setI={setI} />
            <QuickForm model={d.model} setModel={(k) => setD({ ...d, model: k })} orders={d.inputs.orders} setOrders={(v) => setI('orders', v)} inputs={d.inputs} setI={setI} />
            <VasInterest inputs={d.inputs} setI={setI} />
            {full && <div className="row" style={{ marginTop: 12 }}><button className="btn-sm" onClick={useStandard}>Re-price from the standard card</button><span className="sm">Rates stay as saved when you change volumes; this re-pulls the tier and every line from the card.</span></div>}
          </div>
          <div className="quickbill"><BillCard m={m} model={model} tier={d.rates.tier} title={hasIntro ? cur.label : undefined} profit={showProfit} /></div>
        </div>
      )}
      {tab === 'shipping' && <div className="quickform" style={{ padding: '16px 18px 20px' }}><ShippingForm ship={d.inputs.shipping} setShip={(v) => setI('shipping', v)} markupPct={m.markupPct} onUseAvg={(v) => setI('avg_postage', v)} est={m.postageEst} /></div>}
      {tab === 'pricing' && <>
        <div className="qgrid">
          {/* prospect profile */}
          <section>
            <div className="lbl">Prospect profile <span className="pill tiny">{M.short}</span></div>
            <Num label={M.volume} value={d.inputs.orders} onChange={(v) => setI('orders', v)} help={M.desc} />
            {model === 'subscription' && <div className="qrow"><Num label="Drops / month" value={d.inputs.drops_per_month ?? 1} onChange={(v) => setI('drops_per_month', v)} small /><Num label="Ship window (days)" value={d.inputs.batch_days ?? 0} onChange={(v) => setI('batch_days', v)} small /><Num label="Share in drops" value={d.inputs.batch_share ?? 1} onChange={(v) => setI('batch_share', v)} step={0.05} min={0} small help="rest ships off-cycle" /></div>}
            {model === 'launch' && <div className="qrow"><Num label="Ship window (days)" value={d.inputs.batch_days ?? 5} onChange={(v) => setI('batch_days', v)} small /><Num label="Months stored" value={d.inputs.storage_months ?? 1} onChange={(v) => setI('storage_months', v)} small help="from receipt to last ship" /></div>}
            {model === 'dtc' && <div className="qrow"><Num label="Optional drop share" value={d.inputs.batch_share ?? 0} onChange={(v) => setI('batch_share', v)} step={0.05} min={0} small help="share of the month that ships in one window" /><Num label="Window (days)" value={d.inputs.batch_days ?? 0} onChange={(v) => setI('batch_days', v)} small /></div>}
            {model === 'hybrid' && <div className="qrow"><Num label="Wholesale orders / mo" value={d.inputs.b2b_orders} onChange={(v) => setI('b2b_orders', v)} small /><Num label="Units per wholesale order" value={d.inputs.b2b_units_per_order ?? 24} onChange={(v) => setI('b2b_units_per_order', v)} small /><Num label="Pallets built / mo" value={d.inputs.pallets_out ?? 0} onChange={(v) => setI('pallets_out', v)} small /></div>}
            {model === 'b2b' && <div className="qrow"><Num label="Units per order" value={d.inputs.b2b_units_per_order ?? 24} onChange={(v) => setI('b2b_units_per_order', v)} small /><Num label="Pallets built / mo" value={d.inputs.pallets_out ?? 0} onChange={(v) => setI('pallets_out', v)} small /></div>}
            {model === 'fba' && <div className="qrow"><Num label="Cartons out / mo" value={d.inputs.cartons_out ?? 0} onChange={(v) => setI('cartons_out', v)} small /><Num label="Pallets built / mo" value={d.inputs.pallets_out ?? 0} onChange={(v) => setI('pallets_out', v)} small /></div>}
            {model === 'project' && <div className="qrow"><Num label="Kits to assemble" value={d.inputs.kits ?? 0} onChange={(v) => setI('kits', v)} small /><Num label="Materials at cost" value={d.inputs.materials ?? 0} onChange={(v) => setI('materials', v)} prefix="$" small /></div>}
            <div className="qrow">{model !== 'storage' && <Num label="Pallets stored" value={d.inputs.pallets} onChange={(v) => setI('pallets', v)} small />}<Num label="Shelves" value={d.inputs.shelves} onChange={(v) => setI('shelves', v)} small /><Num label="Bins" value={d.inputs.bins} onChange={(v) => setI('bins', v)} small />{model === 'storage' && <Num label="Pallet moves / mo" value={d.inputs.pallet_moves ?? 0} onChange={(v) => setI('pallet_moves', v)} small help="in + out" />}</div>
            <div className="qrow"><Num label={oneTime ? 'Inbound pallets' : 'Inbound pallets / mo'} value={d.inputs.inbound_pallets} onChange={(v) => setI('inbound_pallets', v)} small /><Num label={oneTime ? 'Loose cartons' : 'Loose cartons / mo'} value={d.inputs.inbound_cartons} onChange={(v) => setI('inbound_cartons', v)} small />{parcel && <Num label={oneTime ? 'Returns expected' : 'Returns / mo'} value={d.inputs.returns} onChange={(v) => setI('returns', v)} small />}</div>
            {parcel && <Num label="International share" value={d.inputs.intl_share} onChange={(v) => setI('intl_share', v)} step={0.01} min={0} suffix={`× ${M.unit}`} />}
            {parcel && <label className="qf"><span>Packaging</span><select value={d.inputs.packaging} onChange={(e) => setI('packaging', e.target.value)}>{PACKAGING.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
            {parcel && d.inputs.packaging !== 'client' && <Num label="Share that needs a box (rest = mailer)" value={d.inputs.box_share} onChange={(v) => setI('box_share', v)} step={0.05} min={0} />}
            {parcel && <Num label="Avg postage they pay today" value={d.inputs.avg_postage} onChange={(v) => setI('avg_postage', v)} step={0.01} prefix="$" help="What they pay per parcel today, if they know it." />}
            <Num label={oneTime ? 'Their quote elsewhere' : 'Their all-in cost today / mo'} value={d.inputs.current_cost ?? ''} onChange={(v) => setI('current_cost', v === '' ? null : v)} prefix="$" help="Optional — in-house or current 3PL, incl. postage." />
          </section>

          {/* our price */}
          <section>
            <div className="lbl">Our price</div>
            {parcel && <>
              <div className="qrow"><Num label={model === 'subscription' ? 'Pick & pack, per box' : 'Pick & pack, first unit'} value={d.rates.pick_first} onChange={(v) => setR('pick_first', v)} step={0.05} prefix="$" small /><Num label={model === 'subscription' ? 'Additional item' : 'Additional unit'} value={d.rates.pick_addl} onChange={(v) => setR('pick_addl', v)} step={0.05} prefix="$" small />{model === 'subscription' && <Num label="Assembly / box" value={d.rates.assembly ?? 0} onChange={(v) => setR('assembly', v)} step={0.05} prefix="$" small help="0 = none" />}</div>
              {!oneTime && <div className="introbox">
                <div className="qrow"><Num label="Founding months" value={d.rates.intro?.months ?? 0} onChange={(v) => setIntro('months', v)} small /><Num label="Founding first unit" value={d.rates.intro?.pick_first ?? ''} onChange={(v) => setIntro('pick_first', v)} step={0.05} prefix="$" small /><Num label="Founding addl" value={d.rates.intro?.pick_addl ?? ''} onChange={(v) => setIntro('pick_addl', v)} step={0.05} prefix="$" small /></div>
                <small>Founding-period rates apply for the first N months, then the standard lines above.</small>
              </div>}
              <div className="qrow"><Num label="Poly mailer" value={d.rates.mailer} onChange={(v) => setR('mailer', v)} step={0.05} prefix="$" small help="0 = included" /><Num label="Box single" value={d.rates.box_single} onChange={(v) => setR('box_single', v)} step={0.05} prefix="$" small /><Num label="Box double" value={d.rates.box_double} onChange={(v) => setR('box_double', v)} step={0.05} prefix="$" small /></div>
            </>}
            {(model === 'b2b' || model === 'hybrid') && <div className="qrow"><Num label="Wholesale order" value={d.rates.b2b_order ?? 5.5} onChange={(v) => setR('b2b_order', v)} step={0.25} prefix="$" small /><Num label="Per unit" value={d.rates.b2b_unit ?? 0.4} onChange={(v) => setR('b2b_unit', v)} step={0.05} prefix="$" small /><Num label="Pallet build" value={d.rates.pallet_build ?? 18} onChange={(v) => setR('pallet_build', v)} prefix="$" small /></div>}
            {model === 'fba' && <div className="qrow"><Num label="Prep / unit" value={d.rates.fba_prep ?? 0.6} onChange={(v) => setR('fba_prep', v)} step={0.05} prefix="$" small /><Num label="Carton pack" value={d.rates.fba_carton ?? 2.5} onChange={(v) => setR('fba_carton', v)} step={0.25} prefix="$" small /><Num label="Pallet build" value={d.rates.pallet_build ?? 18} onChange={(v) => setR('pallet_build', v)} prefix="$" small /></div>}
            {model === 'project' && <div className="qrow"><Num label="Labor / hr" value={d.rates.project_hr ?? 40} onChange={(v) => setR('project_hr', v)} prefix="$" small /><Num label="Per kit" value={d.rates.kit_rate ?? 0} onChange={(v) => setR('kit_rate', v)} step={0.05} prefix="$" small help="0 = hourly only" /></div>}
            <div className="qrow"><Num label={oneTime ? 'Pallet / mo stored' : 'Pallet / mo'} value={d.rates.storage_pallet} onChange={(v) => setR('storage_pallet', v)} prefix="$" small /><Num label="Shelf / mo" value={d.rates.storage_shelf} onChange={(v) => setR('storage_shelf', v)} prefix="$" small /><Num label="Bin / mo" value={d.rates.storage_bin} onChange={(v) => setR('storage_bin', v)} step={0.25} prefix="$" small />{!oneTime && <Num label="Waived mo" value={d.rates.storage_waived_months ?? 0} onChange={(v) => setR('storage_waived_months', v)} small />}</div>
            {model === 'storage' && <Num label="Pallet in / out move" value={d.rates.pallet_move ?? 12} onChange={(v) => setR('pallet_move', v)} prefix="$" small />}
            <div className="qrow"><Num label="Receiving / pallet" value={d.rates.receiving_pallet} onChange={(v) => setR('receiving_pallet', v)} prefix="$" small /><Num label="/ carton" value={d.rates.receiving_carton} onChange={(v) => setR('receiving_carton', v)} prefix="$" small />{!oneTime && <Num label="Waived mo" value={d.rates.receiving_waived_months ?? 0} onChange={(v) => setR('receiving_waived_months', v)} small />}</div>
            {parcel && <div className="qrow"><Num label="Return" value={d.rates.returns} onChange={(v) => setR('returns', v)} step={0.25} prefix="$" small /><Num label="+ addl item" value={d.rates.returns_addl ?? 0.5} onChange={(v) => setR('returns_addl', v)} step={0.25} prefix="$" small /><Num label="Intl surcharge" value={d.rates.intl} onChange={(v) => setR('intl', v)} step={0.25} prefix="$" small /></div>}
            {!oneTime && <div className="qrow"><Num label="Monthly minimum" value={d.rates.minimum} onChange={(v) => setR('minimum', v)} prefix="$" small help="0 = none" /><Num label="Waived mo" value={d.rates.minimum_waived_months ?? 0} onChange={(v) => setR('minimum_waived_months', v)} small /><Num label="Account fee / mo" value={d.rates.account_fee ?? 0} onChange={(v) => setR('account_fee', v)} prefix="$" small help="on top of the minimum" /><Num label="Onboarding fee" value={d.rates.setup ?? 0} onChange={(v) => setR('setup', v)} prefix="$" small help="one-time · 0 = none" /></div>}
            {!oneTime && <label className="sm" style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0 10px' }}><input type="checkbox" checked={!!d.rates.term_12} onChange={(e) => setD((x) => ({ ...x, rates: { ...x.rates, term_12: e.target.checked, setup: e.target.checked ? 0 : (x.rates.setup_full || 500) } }))} /> 12-month term (waives the onboarding fee)</label>}
            {['b2b', 'hybrid', 'fba'].includes(model) && <div className="sm" style={{ color: '#D14E00', marginBottom: 10 }}>Wholesale, FBA and kitting rates are on hold for review. We're not serving B2B clients yet.</div>}
            {parcel && <div className="qrow"><Num label="Postage markup" value={d.rates.postage_markup_pct || POSTAGE_MARKUP_DEFAULT} onChange={(v) => setR('postage_markup_pct', v)} suffix="%" small help="5% for now" /><Num label="Postage guarantee avg" value={d.rates.postage_guarantee_avg ?? ''} onChange={(v) => setR('postage_guarantee_avg', v === '' ? null : v)} step={0.01} prefix="$" small help="blank = none" /></div>}
          </section>

          {/* our cost */}
          <section>
            <div className="lbl" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>ShipBay cost model <button className="btn-xs" onClick={() => setShowCosts(!showCosts)}>{showCosts ? 'hide' : 'show'}</button></div>
            {showCosts && <>
              <Num label="Labor rate" value={d.costs.labor_rate} onChange={(v) => setC('labor_rate', v)} step={0.1} prefix="$" suffix="/hr" />
              {parcel && <div className="qrow"><Num label={model === 'subscription' ? 'Min / box' : 'Min / order'} value={d.costs.min_per_order} onChange={(v) => setC('min_per_order', v)} step={0.1} small help="pick, pack, label" /><Num label="Min / addl unit" value={d.costs.min_per_addl_unit} onChange={(v) => setC('min_per_addl_unit', v)} step={0.1} small />{model === 'subscription' && <Num label="Min assembly / box" value={d.costs.min_assembly_per_box} onChange={(v) => setC('min_assembly_per_box', v)} step={0.1} small />}</div>}
              {(model === 'b2b' || model === 'hybrid') && <div className="qrow"><Num label="Min / wholesale order" value={d.costs.min_per_b2b_order} onChange={(v) => setC('min_per_b2b_order', v)} small /><Num label="Min / unit" value={d.costs.min_per_b2b_unit} onChange={(v) => setC('min_per_b2b_unit', v)} step={0.05} small /><Num label="Min / pallet build" value={d.costs.min_per_pallet_build} onChange={(v) => setC('min_per_pallet_build', v)} small /></div>}
              {model === 'fba' && <div className="qrow"><Num label="Min / unit prep" value={d.costs.min_per_fba_unit} onChange={(v) => setC('min_per_fba_unit', v)} step={0.1} small /><Num label="Min / carton" value={d.costs.min_per_carton_out} onChange={(v) => setC('min_per_carton_out', v)} small /><Num label="Prep material / unit" value={d.costs.fba_material} onChange={(v) => setC('fba_material', v)} step={0.01} prefix="$" small /></div>}
              {model === 'storage' && <Num label="Min / pallet move" value={d.costs.min_per_pallet_move} onChange={(v) => setC('min_per_pallet_move', v)} small />}
              {model === 'project' && <Num label="Min / kit" value={d.costs.min_per_kit} onChange={(v) => setC('min_per_kit', v)} step={0.1} small />}
              <div className="qrow"><Num label="Min / pallet in" value={d.costs.min_per_pallet_in} onChange={(v) => setC('min_per_pallet_in', v)} small /><Num label="Min / carton in" value={d.costs.min_per_carton_in} onChange={(v) => setC('min_per_carton_in', v)} small />{parcel && <Num label="Min / return" value={d.costs.min_per_return} onChange={(v) => setC('min_per_return', v)} small />}</div>
              {parcel && <div className="qrow"><Num label="Mailer cost" value={d.costs.pack_cost_mailer} onChange={(v) => setC('pack_cost_mailer', v)} step={0.01} prefix="$" small /><Num label="Box cost" value={d.costs.pack_cost_box_single} onChange={(v) => setC('pack_cost_box_single', v)} step={0.01} prefix="$" small /><Num label="Tape/dunnage / order" value={d.costs.dunnage_per_order} onChange={(v) => setC('dunnage_per_order', v)} step={0.01} prefix="$" small /></div>}
              <div className="qrow"><Num label="Space / pallet" value={d.costs.space_cost_pallet} onChange={(v) => setC('space_cost_pallet', v)} prefix="$" small help="rent ÷ positions" /><Num label="/ shelf" value={d.costs.space_cost_shelf} onChange={(v) => setC('space_cost_shelf', v)} prefix="$" small /><Num label="/ bin" value={d.costs.space_cost_bin} onChange={(v) => setC('space_cost_bin', v)} step={0.25} prefix="$" small /></div>
              <div className="qrow"><Num label={oneTime ? 'Account overhead' : 'Account overhead / mo'} value={d.costs.overhead_per_month} onChange={(v) => setC('overhead_per_month', v)} prefix="$" small help="software, support time" />{parcel && <Num label="Postage we pay (avg)" value={d.costs.postage_cost_avg} onChange={(v) => setC('postage_cost_avg', v)} step={0.01} prefix="$" small help="vs. guarantee → margin or exposure" />}</div>
              <div className="costsum">
                <div><span>Labor</span><b>{money(m.cost.labor, 0)}</b></div><div><span>Materials</span><b>{money(m.cost.packaging, 0)}</b></div><div><span>Space</span><b>{money(m.cost.space, 0)}</b></div><div><span>Overhead</span><b>{money(m.cost.overhead, 0)}</b></div>
                <div className="tot"><span>Cost to serve</span><b>{money(m.cost.total, 0)}</b></div><div className="tot"><span>Per {unitWord}</span><b>{money(m.costPerOrder)}</b></div>
              </div>
            </>}
          </section>
        </div>

        {/* bill + scenarios */}
        <div className="qtables">
          <div>
            <div className="lbl">{oneTime ? 'The project' : 'The client’s month'} at {vol.toLocaleString()} {M.unit}{hasIntro ? ` — ${cur.label}` : ''}</div>
            <div className="tablewrap"><table className="ordertable bill">
              <thead><tr><th>Line</th><th className="n">Qty</th><th className="n">Rate</th><th className="n">Amount</th></tr></thead>
              <tbody>
                {m.lines.filter((l) => l.key !== 'minimum').map((l) => <tr key={l.key} className={l.amount === 0 ? 'zero' : ''}><td>{l.label}</td><td className="n">{l.qty ? Number(l.qty).toLocaleString() : '—'}</td><td className="n">{l.qty ? money(l.rate) : '—'}</td><td className="n">{money(l.amount)}</td></tr>)}
                {m.vasLines.map((l) => <tr key={l.key} className={`vas ${l.amount === 0 ? 'zero' : ''}`}><td>{l.label}<div className="sm">value-added · {l.unit}</div></td><td className="n">{l.qty ? Number(l.qty).toLocaleString() : '—'}</td><td className="n">{l.qty ? money(l.rate) : '—'}</td><td className="n">{money(l.amount)}</td></tr>)}
                {m.lines.filter((l) => l.key === 'minimum').map((l) => <tr key={l.key} className={l.amount === 0 ? 'zero' : ''}><td>{l.label}</td><td className="n">—</td><td className="n">—</td><td className="n">{money(l.amount)}</td></tr>)}
                <tr className="sub"><td colSpan={3}>Services</td><td className="n">{money(m.services)}</td></tr>
                {parcel && <tr><td colSpan={3}>Postage — {vol.toLocaleString()} × {money(m.postageRate)} + {m.markupPct}%</td><td className="n">{money(m.postage)}</td></tr>}
                {m.setup.map((l) => <tr key={l.key}><td colSpan={3}>{l.label} <span className="sm">one-time{l.qty > 1 ? ` · ${l.qty} × ${money(l.rate)}` : ''}</span></td><td className="n">{l.amount ? money(l.amount) : 'included'}</td></tr>)}
                <tr className="tot"><td colSpan={3}>All-in · {money(m.perOrder)} / {unitWord}</td><td className="n">{money(m.allIn + m.setupTotal)}</td></tr>
              </tbody>
            </table></div>
          </div>
          <div>
            <div className="lbl" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>Profit at volume <span className="sm" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}>{M.unit}:</span>{d.scenarios.map((v, i) => <input key={i} className="inline sm num" type="number" value={v} onChange={(e) => setD({ ...d, scenarios: d.scenarios.map((x, j) => (j === i ? Number(e.target.value) : x)) })} />)}</div>
            <div className="tablewrap"><table className="ordertable profit">
              <thead><tr><th>{M.unit[0].toUpperCase() + M.unit.slice(1)}</th>{hasIntro && <th>Phase</th>}<th className="n">Client all-in</th><th className="n">$ / {unitWord}</th><th className="n">Hrs</th><th className="n">Our cost</th><th className="n">Contribution</th><th className="n">Margin</th></tr></thead>
              <tbody>{sc.flatMap((s) => s.rows.map((x) => (
                <tr key={`${s.orders}-${x.phase}`}><td><b>{s.orders.toLocaleString()}</b></td>{hasIntro && <td style={{ whiteSpace: 'nowrap' }}>{x.label}</td>}<td className="n">{money(x.allIn, 0)}<div className="sm">{money(x.services, 0)} svc</div></td><td className="n">{money(x.perOrder)}</td><td className="n">{x.laborHours}</td><td className="n">{money(x.cost.total, 0)}</td><td className={`n ${x.contribution < 0 ? 'neg' : 'pos'}`}><b>{money(x.contribution, 0)}</b></td><td className={`n ${x.contribution < 0 ? 'neg' : ''}`}>{pct(x.margin)}</td></tr>
              )))}</tbody>
            </table></div>
            <p className="sm" style={{ marginTop: 8 }}>Contribution = services billed − labor − materials − space − account overhead (+ any postage margin). Value-added services carry their own labor minutes and material cost, so switching one on moves both sides.</p>
          </div>
        </div>
        <div style={{ padding: '0 18px' }}>
          <div className="lbl">Internal notes</div>
          <textarea className="notes" rows={3} value={d.notes || ''} onChange={(e) => setD({ ...d, notes: e.target.value })} placeholder="What they said on the call, what to watch, why these numbers. Never printed." />
        </div>
      </>}

      {tab === 'storage' && <StoragePlan d={d} m={m} setI={setI} setR={setR} oneTime={oneTime} />}
      {tab === 'transfer' && <TransferPlan t={d.inputs.transfer || {}} set={(k, v) => setI('transfer', { ...(d.inputs.transfer || {}), [k]: v })} />}
      {tab === 'services' && <div className="vaswrap">
        <div className="vashead">
          <div><div className="lbl">Value-added services</div>{(d.inputs.vas_interest || []).length > 0 && <p className="sm"><b>The client may want:</b> {d.inputs.vas_interest.map((k) => svc.find((x) => x.key === k)?.label || k).join(', ')}</p>}{d.inputs.vas_notes && <p className="sm"><b>Rep's note:</b> {d.inputs.vas_notes}</p>}<p className="sm">Tick what this brand needs. Each line bills at its rate only when it happens; the quantity follows the quote’s volume (× the share where only some orders qualify) or is one you type. Our labor minutes and material cost ride along so contribution stays honest.</p></div>
          <div className="vastot"><small>Added services / {oneTime ? 'project' : 'month'}</small><b>{money(vasTotal, 0)}</b><span>{m.setupTotal ? `+ ${money(m.setupTotal, 0)} one-time · ` : ''}{svc.filter((s) => s.on).length} on</span></div>
        </div>
        {VAS_GROUPS.map(([gk, gl]) => (
          <div className="vasgroup" key={gk}>
            <div className="lbl">{gl}</div>
            {svc.filter((s) => s.group === gk).map((s) => {
              const line = m.vasLines.find((l) => l.key === `vas_${s.key}`) || m.setup.find((l) => l.key === `vas_${s.key}`);
              const unitCost = (s.min / 60) * Number(d.costs.labor_rate || 0) + s.mat;
              const manual = s.basis === 'each' || s.basis === 'once';
              const shareable = ['order', 'unit', 'return', 'b2b_order'].includes(s.basis);
              return (
                <div className={`vasrow ${s.on ? 'on' : ''}`} key={s.key}>
                  <label className="vaschk"><input type="checkbox" checked={s.on} onChange={(e) => setS(s.key, { on: e.target.checked })} /><div><b>{s.label}</b><div className="d">{s.desc}</div></div></label>
                  <div className="vasnum"><small>Rate · {s.unit}</small><div className="qin"><i>$</i><input type="number" step={0.05} value={s.price} onChange={(e) => setS(s.key, { price: e.target.value === '' ? '' : Number(e.target.value) })} /></div><em className={s.price > 0 && s.price < unitCost ? 'neg' : ''}>our cost {money(unitCost)}</em></div>
                  {manual ? <div className="vasnum"><small>{s.basis === 'once' ? 'Quantity' : `Per ${oneTime ? 'project' : 'month'}`}</small><div className="qin"><input type="number" min={0} value={s.qty} onChange={(e) => setS(s.key, { qty: e.target.value === '' ? '' : Number(e.target.value) })} /></div></div>
                    : shareable ? <div className="vasnum"><small>Share of {s.basis === 'b2b_order' ? 'wholesale orders' : s.basis + 's'}</small><div className="qin"><input type="number" min={0} max={1} step={0.05} value={s.share} onChange={(e) => setS(s.key, { share: e.target.value === '' ? '' : Number(e.target.value) })} /><i>×</i></div></div>
                    : <div className="vasnum"><small>Basis</small><div className="qin static">{s.basis === 'month' ? 'flat monthly' : 'per pallet stored'}</div></div>}
                  <div className="vasamt"><small>{s.basis === 'once' ? 'One-time' : oneTime ? 'This project' : 'This month'}</small><b>{s.on ? (line?.amount ? money(line.amount, 0) : line && line.qty ? 'included' : '—') : '—'}</b>{s.on && line?.qty ? <span>{Number(line.qty).toLocaleString()} × {money(s.price)}</span> : null}</div>
                  <input className="vasnote" placeholder="Note for the proposal (optional — replaces the description)" value={s.note} onChange={(e) => setS(s.key, { note: e.target.value })} />
                </div>
              );
            })}
          </div>
        ))}
        <div className="vasgroup">
          <div className="lbl">Included with every account <span className="sm" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}>— ticked items print under “What’s included”</span></div>
          <div className="inclist">{INCLUDED.map((x) => { const on = (d.proposal.included || []).includes(x.key); return <label key={x.key} className={on ? 'on' : ''}><input type="checkbox" checked={on} onChange={(e) => setP('included', e.target.checked ? [...(d.proposal.included || []), x.key] : (d.proposal.included || []).filter((k) => k !== x.key))} /><div><b>{x.label}</b><div className="d">{x.desc}</div></div></label>; })}</div>
        </div>
      </div>}

      {tab === 'proposal' && <div className="propwrap">
        <section>
          <div className="lbl">The letter</div>
          <Txt label="Document title" value={d.proposal.title} onChange={(v) => setP('title', v)} />
          <Txt label="Opening" rows={7} value={d.proposal.intro} onChange={(v) => setP('intro', v)} help="Placeholders: {company} {first} {contact} {volume} {model}. Blank line = new paragraph. Keep it to two short paragraphs so the first page holds." />
          <div className="lbl">Three things that matter to them</div>
          {[0, 1, 2].map((i) => <Txt key={i} label={`Point ${i + 1}`} value={(d.proposal.highlights || [])[i] || ''} placeholder={['e.g. Every drop staffed and shipped inside four days — we put the headcount in writing.', 'e.g. Your mailers and inserts stored and used at no charge.', 'e.g. One invoice, every line itemized, exportable to CSV.'][i]} onChange={(v) => { const h = [...(d.proposal.highlights || ['', '', ''])]; h[i] = v; setP('highlights', h); }} />)}
          <div className="lbl">Prepared by</div>
          <div className="qrow"><Txt label="Name" value={d.proposal.prepared_by} onChange={(v) => setP('prepared_by', v)} /><Txt label="Title" value={d.proposal.prepared_title} onChange={(v) => setP('prepared_title', v)} /></div>
          <div className="qrow"><Txt label="Email" value={d.proposal.prepared_email} onChange={(v) => setP('prepared_email', v)} /><Txt label="Phone" value={d.proposal.prepared_phone} onChange={(v) => setP('prepared_phone', v)} /></div>
        </section>
        <section>
          <div className="lbl">Terms</div>
          <Num label="Valid for (days)" value={d.proposal.valid_days} onChange={(v) => setP('valid_days', v)} small />
          <Txt label="Billing" rows={3} value={d.proposal.payment_terms} onChange={(v) => setP('payment_terms', v)} />
          <Txt label="Agreement" rows={3} value={d.proposal.term} onChange={(v) => setP('term', v)} />
          <div className="lbl">What the document shows</div>
          <div className="chanlist tight">
            {[['show_example', oneTime ? 'The project total, line by line' : 'A typical month, line by line', 'The worked example at their volume — the same layout as the invoice.'], ['show_postage', 'Postage estimate', 'Shows postage at cost next to services so the all-in number is on the page. Turn off if they ship on their own account.'], ['show_phases', 'Founding-period schedule', 'Months 1–N vs. standard, when the quote has one.'], ['show_batch', model === 'launch' ? 'Launch window plan' : 'Drop plan & staffing', 'Boxes per drop, days, packers assigned — in writing.'], ['signature', 'Acceptance block', 'Signature lines for both sides on the last page.']].map(([k, l, dsc]) => <label key={k} className={d.proposal[k] ? 'on' : ''}><input type="checkbox" checked={!!d.proposal[k]} onChange={(e) => setP(k, e.target.checked)} /><div><b>{l}</b><div className="d">{dsc}</div></div></label>)}
          </div>
          <div className="propactions">
            <button className="btn-sm" onClick={() => preview(false)}>Preview proposal</button>
            <button className="btn-sm primary" onClick={() => preview(true)}>Save as PDF</button>
            <p className="sm">Opens in a new tab as a four-page Letter document: letter and key numbers, your rates, services and what’s included, then the worked example and terms with signature lines. In the print dialog pick “Save as PDF” with margins set to None.</p>
          </div>
        </section>
      </div>}
    </div>
  );
}

/* ---------- Standard rate card ---------- */
function RateCard({ card, onSaved, onErr, me }) {
  const [draft, setD] = useState(null);           // null = untouched → mirrors the saved card
  const [busy, setBusy] = useState(false);
  useEffect(() => setD(null), [card]);
  const d = draft || card;
  if (!d) return <div className="card detail"><div className="empty">No standard rate card yet — run the latest migration.</div></div>;
  const set = (k, v) => setD({ ...d, [k]: v });
  const setTier = (i, k, v) => setD({ ...d, tiers: d.tiers.map((t, j) => (j === i ? { ...t, [k]: v } : t)) });
  const setEx = (k, v) => setD({ ...d, extras: { ...(d.extras || {}), [k]: v } });
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(card);
  const save = async () => {
    setBusy(true);
    const { id, created_at, updated_at, ...rest } = d;
    const { error } = await supabase.from('rate_cards').update({ ...rest, pick_pack_first: d.tiers?.[0]?.pick_first ?? d.pick_pack_first, pick_pack_addl: d.tiers?.[0]?.pick_addl ?? d.pick_pack_addl }).eq('id', id);
    setBusy(false); if (error) return onErr(error.message); onSaved();
  };
  const printCard = (print) => {
    const cx = d.extras || {}; const at = (v) => (v == null || v === '' ? {} : { price: v });
    const q = { generic: true, card: d, id: 'card', company: 'Growing brands', model: 'dtc', inputs: { ...DEFAULT_INPUTS, orders: 500 }, rates: ratesFromCard(d, 500), costs: DEFAULT_COSTS, services: { rush: at(cx.priority), cancel: at(cx.cancel_fee), manual_entry: at(cx.manual_entry), fba_prep: at(cx.fba_prep), pallet_build: at(cx.pallet_build), ...(Number(cx.kit_rate) > 0 ? { kitting: at(cx.kit_rate) } : {}) }, proposal: { ...DEFAULT_PROPOSAL, standardCard, included: DEFAULT_INCLUDED } };
    if (!openProposal(q, { print })) onErr('Your browser blocked the new tab — allow pop-ups and try again.');
  };
  const ex = d.extras || {};
  const val = (key) => ({ pick_first: d.tiers?.[0]?.pick_first, pick_addl: d.tiers?.[0]?.pick_addl, storage_pallet: d.storage_pallet, storage_bin: d.storage_bin, receiving_pallet: d.receiving_pallet, returns: d.returns_fee, minimum: d.monthly_minimum, kitting_hr: ex.kitting_hr }[key]);
  // the cost floor for the lines we can see: labor minutes × burdened rate (+ packaging)
  const floor = { pick_first: (DEFAULT_COSTS.min_per_order / 60) * DEFAULT_COSTS.labor_rate + DEFAULT_COSTS.pack_cost_mailer + DEFAULT_COSTS.dunnage_per_order, pick_addl: (DEFAULT_COSTS.min_per_addl_unit / 60) * DEFAULT_COSTS.labor_rate, storage_pallet: DEFAULT_COSTS.space_cost_pallet, storage_bin: DEFAULT_COSTS.space_cost_bin, receiving_pallet: (DEFAULT_COSTS.min_per_pallet_in / 60) * DEFAULT_COSTS.labor_rate, returns: (DEFAULT_COSTS.min_per_return / 60) * DEFAULT_COSTS.labor_rate, minimum: 0, kitting_hr: DEFAULT_COSTS.labor_rate };

  return (
    <div className="card detail quote ratecard">
      <div className="cardhead">
        <div style={{ flex: 1 }}><h3>{d.label || 'Standard rate card'} <span className="pill connected">current</span></h3><div className="small">Effective {d.effective_from} · the standard rate card every new quote starts from. The website’s pricing page is separate copy; update it when a price here changes.</div></div>
        <button className="btn-sm" onClick={() => printCard(false)}>Preview rate card</button>
        <button className="btn-sm" onClick={() => printCard(true)} title="Printable rate card — the generic version you attach to a cold email">Save PDF</button>
        <button className="btn-sm primary" onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : dirty ? 'Save rate card' : 'Saved'}</button>
      </div>
      <div className="qgrid">
        <section>
          <div className="lbl">Pick & pack tiers</div>
          {(d.tiers || []).map((t, i) => (
            <div className="qrow tier" key={i}>
              <label className="qf small"><span>Tier</span><input value={t.label} onChange={(e) => setTier(i, 'label', e.target.value)} /></label>
              <Num label="Up to orders/mo" value={t.max_orders ?? ''} onChange={(v) => setTier(i, 'max_orders', v === '' ? null : v)} small help={t.max_orders == null ? 'no cap' : ''} />
              <Num label="First unit" value={t.pick_first} onChange={(v) => setTier(i, 'pick_first', v)} step={0.05} prefix="$" small />
              <Num label="Addl unit" value={t.pick_addl} onChange={(v) => setTier(i, 'pick_addl', v)} step={0.05} prefix="$" small />
            </div>
          ))}
          <label className="chk" style={{ margin: '4px 0 14px' }}><input type="checkbox" checked={!!ex.mailer_included} onChange={(e) => setEx('mailer_included', e.target.checked)} /> standard poly mailer included in pick & pack</label>
          <label className="chk" style={{ margin: '4px 0 14px' }}><input type="checkbox" checked={!!ex.packaging_quoted} onChange={(e) => setEx('packaging_quoted', e.target.checked)} /> boxes and packaging we supply are quoted per client</label>
          <div className="qrow"><Num label="Mailer (if billed)" value={d.packaging_mailer} onChange={(v) => set('packaging_mailer', v)} step={0.05} prefix="$" small /><Num label="Box single" value={d.packaging_box_single} onChange={(v) => set('packaging_box_single', v)} step={0.05} prefix="$" small /><Num label="Box double" value={d.packaging_box_double} onChange={(v) => set('packaging_box_double', v)} step={0.05} prefix="$" small /></div>
          <div className="lbl">Storage</div>
          <div className="qrow"><Num label="Pallet / mo" value={d.storage_pallet} onChange={(v) => set('storage_pallet', v)} prefix="$" small /><Num label="Shelf / mo" value={d.storage_shelf} onChange={(v) => set('storage_shelf', v)} prefix="$" small /><Num label="Bin / mo" value={d.storage_bin} onChange={(v) => set('storage_bin', v)} step={0.25} prefix="$" small /><Num label="Pallet move" value={ex.pallet_move ?? 12} onChange={(v) => setEx('pallet_move', v)} prefix="$" small help="storage-only accounts" /></div>
          <div className="qrow"><Num label={'Pallet to 60"'} value={ex.storage_pallet_60} onChange={(v) => setEx('storage_pallet_60', v)} prefix="$" small /><Num label={'Pallet to 72"'} value={ex.storage_pallet_72} onChange={(v) => setEx('storage_pallet_72', v)} prefix="$" small /><Num label="Half pallet" value={ex.storage_half} onChange={(v) => setEx('storage_half', v)} prefix="$" small /><Num label="Aged 180+ days" value={ex.storage_aged_pct} onChange={(v) => setEx('storage_aged_pct', v)} prefix="+" suffix="%" small /></div>
          <div className="qrow"><Num label="Storage minimum" value={ex.storage_min} onChange={(v) => setEx('storage_min', v)} prefix="$" small /><Num label="Oversize / cu ft" value={ex.oversize_cuft} onChange={(v) => setEx('oversize_cuft', v)} step={0.05} prefix="$" small /><Num label="Oversize minimum" value={ex.oversize_min} onChange={(v) => setEx('oversize_min', v)} prefix="$" small /></div>
          <div className="lbl">Receiving</div>
          <div className="qrow"><Num label="Pallet" value={d.receiving_pallet} onChange={(v) => set('receiving_pallet', v)} prefix="$" small /><Num label="Loose carton" value={d.receiving_carton} onChange={(v) => set('receiving_carton', v)} prefix="$" small /><Num label="Each extra SKU" value={ex.receiving_addl_sku} onChange={(v) => setEx('receiving_addl_sku', v)} prefix="$" small /><Num label="Mixed pallet" value={ex.receiving_mixed} onChange={(v) => setEx('receiving_mixed', v)} prefix="$" small /></div>
          <div className="qrow"><Num label="Blind receipt +" value={ex.blind_receipt} onChange={(v) => setEx('blind_receipt', v)} prefix="$" small /><Num label="SKU label" value={ex.sku_label} onChange={(v) => setEx('sku_label', v)} step={0.05} prefix="$" suffix="/unit" small /><Num label="Carton minimum" value={ex.receiving_carton_min} onChange={(v) => setEx('receiving_carton_min', v)} prefix="$" small help="per shipment" /></div>
          <div className="qrow"><Num label="20′ container" value={ex.container_20 ?? 350} onChange={(v) => setEx('container_20', v)} prefix="$" small /><Num label="40′ container" value={ex.container_40 ?? 500} onChange={(v) => setEx('container_40', v)} prefix="$" small /><Num label="Floor-loaded +" value={ex.floor_loaded ?? 150} onChange={(v) => setEx('floor_loaded', v)} prefix="$" small /><Num label="Carton over cap" value={ex.container_carton_over} onChange={(v) => setEx('container_carton_over', v)} step={0.05} prefix="$" small help={ex.container_cartons_20 ? `over ${ex.container_cartons_20} (20′) / ${ex.container_cartons_40} (40′)` : ''} /></div>
        </section>
        <section>
          <div className="lbl">Account</div>
          <div className="qrow"><Num label="Account fee / mo" value={ex.account_fee} onChange={(v) => setEx('account_fee', v)} prefix="$" small help="on top of the minimum" /><Num label="Monthly minimum" value={d.monthly_minimum} onChange={(v) => set('monthly_minimum', v)} prefix="$" small /><Num label="Waived months" value={d.minimum_waived_months ?? 0} onChange={(v) => set('minimum_waived_months', v)} small help="of the minimum" /></div>
          <div className="qrow"><Num label="Onboarding" value={ex.setup ?? 0} onChange={(v) => setEx('setup', v)} prefix="$" small /><Num label="Waived on a term of" value={ex.setup_waived_on_term} onChange={(v) => setEx('setup_waived_on_term', v)} suffix="mo" small help="onboarding" /><Num label="Annual adjustment" value={ex.escalator_pct} onChange={(v) => setEx('escalator_pct', v)} suffix="%" small /><Num label="Postage markup" value={d.postage_markup_pct ?? 0} onChange={(v) => set('postage_markup_pct', v)} suffix="%" small help="0 = quotes use the 5% default" /></div>
          <div className="lbl">Orders & service</div>
          <div className="qrow"><Num label="Priority order" value={ex.priority} onChange={(v) => setEx('priority', v)} step={0.5} prefix="$" small /><Num label="Cancel after pick" value={ex.cancel_fee} onChange={(v) => setEx('cancel_fee', v)} step={0.5} prefix="$" small /><Num label="Manual entry" value={ex.manual_entry} onChange={(v) => setEx('manual_entry', v)} step={0.5} prefix="$" small /><Num label="EDI setup" value={ex.edi_setup} onChange={(v) => setEx('edi_setup', v)} prefix="$" small /></div>
          <p className="sm">For reference on this card. On a quote, these come from the value-added services list, which has its own prices.</p>
          <div className="lbl">Everything else</div>
          <div className="qrow"><Num label="Return processed" value={d.returns_fee} onChange={(v) => set('returns_fee', v)} step={0.25} prefix="$" small /><Num label="+ addl item" value={ex.returns_addl ?? 0.5} onChange={(v) => setEx('returns_addl', v)} step={0.25} prefix="$" small /><Num label="Intl surcharge" value={d.intl_surcharge} onChange={(v) => set('intl_surcharge', v)} step={0.25} prefix="$" small /></div>
          <div className="qrow"><Num label="B2B order" value={ex.b2b_order ?? 5.5} onChange={(v) => setEx('b2b_order', v)} step={0.25} prefix="$" small /><Num label="B2B unit" value={ex.b2b_unit ?? 0.4} onChange={(v) => setEx('b2b_unit', v)} step={0.05} prefix="$" small /><Num label="Pallet build" value={ex.pallet_build ?? 18} onChange={(v) => setEx('pallet_build', v)} prefix="$" small /></div>
          <div className="qrow"><Num label="Box assembly" value={ex.assembly ?? 1.25} onChange={(v) => setEx('assembly', v)} step={0.05} prefix="$" suffix="/box" small help="subscription drops" /><Num label="FBA prep" value={ex.fba_prep ?? 0.6} onChange={(v) => setEx('fba_prep', v)} step={0.05} prefix="$" suffix="/unit" small /><Num label="FBA carton" value={ex.fba_carton ?? 2.5} onChange={(v) => setEx('fba_carton', v)} step={0.25} prefix="$" small /></div>
          <div className="qrow"><Num label="Kitting / projects" value={ex.kitting_hr ?? 40} onChange={(v) => setEx('kitting_hr', v)} prefix="$" suffix="/hr" small /><Num label="Per kit" value={ex.kit_rate ?? 1.5} onChange={(v) => setEx('kit_rate', v)} step={0.05} prefix="$" small help={ex.kit_rate === 0 ? 'quoted per project' : ''} /></div>
          {ex.b2b_review && <p className="sm">B2B, FBA and kitting rates are carried over from v2 and still need review.</p>}
          <div className="lbl">Notes</div>
          <textarea className="notes" rows={5} value={d.notes || ''} onChange={(e) => set('notes', e.target.value)} />
        </section>
      </div>
      <div className="benchwrap">
          <div className="lbl">Where we sit — 2026 published benchmarks</div>
          <table className="bench">
            <thead><tr><th>Line</th><th className="n">Ours</th><th>Industry typical</th><th>The majors</th><th className="n">Our floor</th></tr></thead>
            <tbody>{BENCHMARKS.map((b) => { const v = Number(val(b.key)); const f = floor[b.key]; const isSpace = b.key.startsWith('storage'); const under = f != null && v > 0 && v < (isSpace ? f * 0.9 : f); const near = isSpace && !under && v < f; return (
              <tr key={b.key} className={under ? 'warnrow' : ''}><td>{b.label}<div className="sm">{b.unit}</div></td><td className="n"><b>{money(v)}</b></td><td>{b.typical}</td><td>{b.majors}</td><td className="n">{b.key === 'minimum' ? '—' : money(f)}<div className={`sm ${under ? 'neg' : ''}`}>{under ? 'below cost' : near ? 'rent share — storage pays the rent, pick & pack carries margin' : isSpace ? 'rent share' : 'labor at ' + money(DEFAULT_COSTS.labor_rate) + '/hr'}</div></td></tr>
            ); })}</tbody>
          </table>
          <p className="sm" style={{ marginTop: 8 }}>“Our floor” = labor minutes × {money(DEFAULT_COSTS.labor_rate)}/hr burdened (+ mailer and dunnage on the first unit). Storage floor = rent ÷ ~62 pallet positions, a fixed cost we pay either way. Anything priced under its floor is a loss leader on purpose, not an accident.</p>
          <p className="sm">Sources: {BENCHMARK_SOURCES.map(([t, u], i) => <span key={u}>{i ? ' · ' : ''}<a href={u} target="_blank" rel="noreferrer">{t}</a></span>)}</p>
      </div>
    </div>
  );
}
