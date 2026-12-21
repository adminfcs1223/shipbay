// Real postage for a quote, from ShipHero (Derek, 2026-12-19: "ShipHero via a hidden test order").
// ShipHero only quotes rates for an existing order, so for each sample destination this makes a hidden order
// (operator hold, tag shipbay-quote, no sales platform), asks ShipHero's experimental label_quote for every SKU's
// package, then cancels the order. Returns carrier cost; the portal adds ShipBay's markup from the quote's rates.
//   POST { action:'quote', skus:[{name, weight, l, w, h}] }   staff (or x-cron-key, for testing from the DB)
//   POST { action:'carriers' }                                 staff: carriers and RateShop+ profiles on the account
// UPS direct (Derek, 2026-12-21: "why not have the dashboard quote ups directly"): when UPS_CLIENT_ID / UPS_CLIENT_SECRET /
// UPS_ACCOUNT_NUMBER are saved in platform_secrets, action 'quote' asks the UPS Rating API (Shop, negotiated rates) instead —
// no test orders. Pass source:'shiphero' to force the ShipHero path.
// FedEx direct (Derek, 2026-12-21: "can i connect fedex to dashboard"): FEDEX_API_KEY / FEDEX_SECRET_KEY / FEDEX_ACCOUNT_NUMBER
// (+ FEDEX_SANDBOX=1 for test keys) add FedEx Rate API quotes. With both carriers saved, every SKU gets both and the cheapest wins.
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info, x-cron-key' };
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: cors });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = 'https://public-api.shiphero.com/graphql';
const EXP = 'https://public-api.shiphero.com/graphql/experimental';
// The "ShipBay Quotes" client in ShipHero (Derek created it 2026-12-21): ShipHero won't hold orders on the 3PL account itself.
const QUOTES_ACCOUNT = 'QWNjb3VudDoxMDM0OTQ=';
// Carriers to ask when none is named: RateShop+ first, then each carrier code ShipHero may have connected.
const TRY_CARRIERS = ['cheapest', 'shippo', 'usps', 'fedex', 'ups', 'dhl'];

// Sample destinations from Hillsborough, NJ: near, mid-country, far. Public buildings, marked residential.
const DESTS = [
  { key: 'near', label: 'Near (Philadelphia, PA)', address: { address1: '520 Chestnut St', city: 'Philadelphia', state: 'PA', zip: '19106', country: 'US' } },
  { key: 'mid', label: 'Mid (Chicago, IL)', address: { address1: '233 S Wacker Dr', city: 'Chicago', state: 'IL', zip: '60606', country: 'US' } },
  { key: 'far', label: 'Far (Los Angeles, CA)', address: { address1: '200 N Spring St', city: 'Los Angeles', state: 'CA', zip: '90012', country: 'US' } },
];

async function secret(key: string): Promise<string> {
  const { data } = await admin.from('platform_secrets').select('value').eq('key', key).maybeSingle();
  return (data?.value as string) || Deno.env.get(key) || '';
}
async function setSecret(key: string, value: string) {
  await admin.from('platform_secrets').upsert({ key, value, updated_at: new Date().toISOString() });
}
async function accessToken(): Promise<string> {
  const refresh = await secret('SHIPHERO_REFRESH_TOKEN');
  const tok = await secret('SHIPHERO_ACCESS_TOKEN');
  const exp = Number((await secret('SHIPHERO_ACCESS_EXPIRES_AT')) || 0);
  if (tok && (!refresh || exp > Date.now() + 3600_000)) return tok;
  const r = await fetch('https://public-api.shiphero.com/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('ShipHero did not accept the saved token');
  await setSecret('SHIPHERO_ACCESS_TOKEN', j.access_token);
  await setSecret('SHIPHERO_ACCESS_EXPIRES_AT', String(Date.now() + (j.expires_in ?? 2419200) * 1000));
  return j.access_token;
}
async function gql(token: string, url: string, query: string, variables: Record<string, unknown> = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ query, variables }) });
    const text = await r.text();
    let j: Record<string, any> = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (!j.data && !j.errors) throw new Error(`ShipHero ${url.endsWith('experimental') ? 'experimental API' : 'API'} answered ${r.status}: ${text.slice(0, 300)}`);
    const err = j.errors?.[0];
    if (err && (err.code === 30 || /credits/i.test(err.message ?? ''))) { await sleep(Math.min(30, Number(String(err.time_remaining ?? '').match(/\d+/)?.[0] ?? 5) + 1) * 1000); continue; }
    if (err) throw new Error(String(err.message ?? 'ShipHero error').slice(0, 400));
    return j.data;
  }
  throw new Error('ShipHero rate limit: gave up after 6 tries');
}

const CREATE = `mutation($d: CreateOrderInput!) { order_create(data: $d) { order { id line_items(first: 50) { edges { node { id sku } } } } } }`;
const PRODUCT = `mutation($d: CreateProductInput!) { product_create(data: $d) { request_id } }`;
const WAREHOUSE_ID = 'V2FyZWhvdXNlOjE1MTM3OQ=='; // Hillsborough (Primary)
// Placeholder products SBQ-1…SBQ-6 on the ShipBay Quotes client, made the first time ShipHero says they're missing.
async function ensureProducts(token: string) {
  for (let i = 1; i <= 6; i++) {
    await gql(token, API, PRODUCT, { d: { customer_account_id: QUOTES_ACCOUNT, sku: `SBQ-${i}`, name: `Rate quote placeholder ${i}`, price: '1.00', value: '1.00', warehouse_products: [{ warehouse_id: WAREHOUSE_ID, on_hand: 0 }] } })
      .catch((e) => { if (!/exist/i.test(String(e.message))) throw e; });
  }
}
const CANCEL = `mutation($d: CancelOrderInput!) { order_cancel(data: $d) { request_id } }`;
// ---- UPS Rating API ----
const UPS = 'https://onlinetools.ups.com';
const UPS_SERVICES: Record<string, string> = { '01': 'UPS Next Day Air', '02': 'UPS 2nd Day Air', '03': 'UPS Ground', '12': 'UPS 3 Day Select', '13': 'UPS Next Day Air Saver', '14': 'UPS Next Day Air Early', '59': 'UPS 2nd Day Air A.M.', '92': 'UPS SurePost', '93': 'UPS Ground Saver', '75': 'UPS Heavy Goods' };
const ORIGIN = { AddressLine: ['115 Stryker Ln'], City: 'Hillsborough', StateProvinceCode: 'NJ', PostalCode: '08844', CountryCode: 'US' };
async function upsToken(): Promise<string> {
  const tok = await secret('UPS_ACCESS_TOKEN');
  const exp = Number((await secret('UPS_ACCESS_EXPIRES_AT')) || 0);
  if (tok && exp > Date.now() + 300_000) return tok;
  const id = await secret('UPS_CLIENT_ID'); const sec = await secret('UPS_CLIENT_SECRET');
  const r = await fetch(`${UPS}/security/v1/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${btoa(`${id}:${sec}`)}` }, body: 'grant_type=client_credentials' });
  const text = await r.text(); let j: Record<string, any> = {}; try { j = JSON.parse(text); } catch { /* */ }
  if (!r.ok || !j.access_token) throw new Error(`UPS sign-in failed (${r.status}): ${text.slice(0, 200)}`);
  await setSecret('UPS_ACCESS_TOKEN', j.access_token);
  await setSecret('UPS_ACCESS_EXPIRES_AT', String(Date.now() + Number(j.expires_in ?? 14399) * 1000));
  return j.access_token;
}
async function upsQuote(skus: { name?: string; weight: number; l?: number; w?: number; h?: number }[]) {
  const token = await upsToken(); const acct = await secret('UPS_ACCOUNT_NUMBER');
  const items = skus.filter((s) => Number(s.weight) > 0).slice(0, 10);
  if (!items.length) throw new Error('Add a weight for at least one SKU.');
  const out = [];
  for (const d of DESTS) {
    for (const s of items) {
      const dims = Number(s.l) > 0 && Number(s.w) > 0 && Number(s.h) > 0;
      const body = { RateRequest: { Request: { RequestOption: 'Shop', TransactionReference: { CustomerContext: 'ShipBay quote' } }, Shipment: {
        Shipper: { Name: 'ShipBay 3PL', ShipperNumber: acct, Address: ORIGIN },
        ShipFrom: { Name: 'ShipBay 3PL', Address: ORIGIN },
        ShipTo: { Name: 'Customer', Address: { AddressLine: [d.address.address1], City: d.address.city, StateProvinceCode: d.address.state, PostalCode: d.address.zip, CountryCode: 'US', ResidentialAddressIndicator: '' } },
        ...(acct ? { PaymentDetails: { ShipmentCharge: [{ Type: '01', BillShipper: { AccountNumber: acct } }] }, ShipmentRatingOptions: { NegotiatedRatesIndicator: '' } } : {}),
        NumOfPieces: '1',
        Package: { PackagingType: { Code: '02' }, ...(dims ? { Dimensions: { UnitOfMeasurement: { Code: 'IN' }, Length: String(s.l), Width: String(s.w), Height: String(s.h) } } : {}), PackageWeight: { UnitOfMeasurement: { Code: 'LBS' }, Weight: String(Number(s.weight)) } },
      } } };
      const rates: { name: string; value: string; cost: string; list: string; carrier: string }[] = []; const errors: string[] = [];
      try {
        const r = await fetch(`${UPS}/api/rating/v2409/Shop`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, transId: crypto.randomUUID().slice(0, 32), transactionSrc: 'shipbay' }, body: JSON.stringify(body) });
        const text = await r.text(); let j: Record<string, any> = {}; try { j = JSON.parse(text); } catch { /* */ }
        if (!r.ok) errors.push(`UPS ${r.status}: ${(j?.response?.errors ?? []).map((e: { message: string }) => e.message).join('; ') || text.slice(0, 200)}`);
        const rs = j?.RateResponse?.RatedShipment; const list = Array.isArray(rs) ? rs : rs ? [rs] : [];
        for (const x of list) {
          const code = x?.Service?.Code; const listed = x?.TotalCharges?.MonetaryValue; const neg = x?.NegotiatedRateCharges?.TotalCharge?.MonetaryValue;
          rates.push({ carrier: 'ups', value: code, name: UPS_SERVICES[code] ?? `UPS service ${code}`, cost: String(neg ?? listed), list: String(listed) });
        }
      } catch (e) { errors.push(`UPS: ${String((e as Error).message ?? e)}`); }
      rates.sort((a, b) => Number(a.cost) - Number(b.cost));
      out.push({ dest: d.key, dest_label: d.label, sku: s.name || 'SKU', weight: Number(s.weight), cheapest: rates[0] ?? null, rates, errors });
    }
  }
  return { source: 'ups', negotiated: !!acct, destinations: DESTS.map(({ key, label }) => ({ key, label })), results: out, left_open: [], quoted_at: new Date().toISOString() };
}

// ---- FedEx Rate API ----
async function fedexBase() { return (await secret('FEDEX_SANDBOX')) === '1' ? 'https://apis-sandbox.fedex.com' : 'https://apis.fedex.com'; }
async function fedexToken(base: string): Promise<string> {
  const tok = await secret('FEDEX_ACCESS_TOKEN');
  const exp = Number((await secret('FEDEX_ACCESS_EXPIRES_AT')) || 0);
  if (tok && exp > Date.now() + 300_000) return tok;
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: await secret('FEDEX_API_KEY'), client_secret: await secret('FEDEX_SECRET_KEY') });
  const r = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
  const text = await r.text(); let j: Record<string, any> = {}; try { j = JSON.parse(text); } catch { /* */ }
  if (!r.ok || !j.access_token) throw new Error(`FedEx sign-in failed (${r.status}): ${text.slice(0, 200)}`);
  await setSecret('FEDEX_ACCESS_TOKEN', j.access_token);
  await setSecret('FEDEX_ACCESS_EXPIRES_AT', String(Date.now() + Number(j.expires_in ?? 3599) * 1000));
  return j.access_token;
}
const FEDEX_ORIGIN = { streetLines: ['115 Stryker Ln'], city: 'Hillsborough', stateOrProvinceCode: 'NJ', postalCode: '08844', countryCode: 'US' };
async function fedexQuote(skus: { name?: string; weight: number; l?: number; w?: number; h?: number }[], opts: { pickup?: string; rateTypes?: string[] } = {}) {
  const base = await fedexBase(); const token = await fedexToken(base); const acct = await secret('FEDEX_ACCOUNT_NUMBER');
  const items = skus.filter((s) => Number(s.weight) > 0).slice(0, 10);
  const out = [];
  for (const d of DESTS) {
    for (const s of items) {
      const dims = Number(s.l) > 0 && Number(s.w) > 0 && Number(s.h) > 0;
      const body = { accountNumber: { value: acct }, rateRequestControlParameters: { returnTransitTimes: false }, requestedShipment: {
        shipper: { address: FEDEX_ORIGIN },
        recipient: { address: { streetLines: [d.address.address1], city: d.address.city, stateOrProvinceCode: d.address.state, postalCode: d.address.zip, countryCode: 'US', residential: true } },
        pickupType: opts.pickup || 'DROPOFF_AT_FEDEX_LOCATION', rateRequestType: opts.rateTypes || ['ACCOUNT', 'LIST'], packagingType: 'YOUR_PACKAGING',
        requestedPackageLineItems: [{ weight: { units: 'LB', value: Number(s.weight) }, ...(dims ? { dimensions: { length: Math.ceil(Number(s.l)), width: Math.ceil(Number(s.w)), height: Math.ceil(Number(s.h)), units: 'IN' } } : {}) }],
      } };
      const rates: { name: string; value: string; cost: string; list: string; carrier: string }[] = []; const errors: string[] = [];
      try {
        const r = await fetch(`${base}/rate/v1/rates/quotes`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-locale': 'en_US' }, body: JSON.stringify(body) });
        const text = await r.text(); let j: Record<string, any> = {}; try { j = JSON.parse(text); } catch { /* */ }
        if (!r.ok) errors.push(`FedEx ${r.status}: ${(j?.errors ?? []).map((e: { message: string }) => e.message).join('; ') || text.slice(0, 200)}`);
        for (const x of j?.output?.rateReplyDetails ?? []) {
          const det = x?.ratedShipmentDetails ?? [];
          const acc = det.find((y: { rateType: string }) => y.rateType === 'ACCOUNT') ?? det[0]; const lst = det.find((y: { rateType: string }) => y.rateType === 'LIST') ?? acc;
          if (acc?.totalNetCharge != null) rates.push({ carrier: 'fedex', value: x.serviceType, name: x.serviceName || x.serviceType, cost: String(acc.totalNetCharge), list: String(lst?.totalNetCharge ?? acc.totalNetCharge) });
        }
      } catch (e) { errors.push(`FedEx: ${String((e as Error).message ?? e)}`); }
      rates.sort((a, b) => Number(a.cost) - Number(b.cost));
      out.push({ dest: d.key, dest_label: d.label, sku: s.name || 'SKU', weight: Number(s.weight), cheapest: rates[0] ?? null, rates, errors });
    }
  }
  return out;
}
// Every carrier with saved keys, merged per SKU and destination.
async function directQuote(skus: { name?: string; weight: number; l?: number; w?: number; h?: number }[], hasUps: boolean, hasFedex: boolean, fedexOpts: { pickup?: string; rateTypes?: string[] } = {}) {
  if (!skus.some((s) => Number(s.weight) > 0)) throw new Error('Add a weight for at least one SKU.');
  const parts: { results: any[] }[] = [];
  const sources: string[] = [];
  if (hasUps) { sources.push('UPS'); parts.push(await upsQuote(skus).catch((e) => ({ results: DESTS.map((d) => ({ dest: d.key, dest_label: d.label, sku: 'all', rates: [], errors: [String(e.message ?? e)] })) }))); }
  if (hasFedex) { sources.push('FedEx'); parts.push({ results: await fedexQuote(skus, fedexOpts).catch((e) => DESTS.map((d) => ({ dest: d.key, dest_label: d.label, sku: 'all', rates: [], errors: [String(e.message ?? e)] }))) }); }
  const merged = new Map<string, any>();
  for (const p of parts) for (const x of p.results) {
    const k = `${x.dest}|${x.sku}`; const m = merged.get(k) ?? { ...x, rates: [], errors: [] };
    m.rates.push(...(x.rates ?? [])); m.errors.push(...(x.errors ?? [])); merged.set(k, m);
  }
  const results = [...merged.values()].filter((x) => x.sku !== 'all' || x.rates.length || x.errors.length).map((x) => { x.rates.sort((a: any, b: any) => Number(a.cost) - Number(b.cost)); x.cheapest = x.rates[0] ?? null; return x; });
  return { source: sources.join(' + '), negotiated: true, destinations: DESTS.map(({ key, label }) => ({ key, label })), results, left_open: [], quoted_at: new Date().toISOString() };
}

const QUOTE = `mutation($d: LabelQuoteInput!) { label_quote(data: $d) { rates { name value cost carrier } cheapest { name value cost carrier } errors warnings carrier_errors { carrier errors } } }`;

async function quote(skus: { name?: string; weight: number; l?: number; w?: number; h?: number }[], carriers: string[], method: string | null) {
  const token = await accessToken();
  const items = skus.filter((s) => Number(s.weight) > 0).slice(0, 6).map((s, i) => ({ ...s, sku: `SBQ-${i + 1}` }));
  if (!items.length) throw new Error('Add a weight for at least one SKU.');
  const out = []; const leftOpen: string[] = [];
  for (const d of DESTS) {
    const stamp = `${Date.now()}`.slice(-8);
    const orderInput = {
      customer_account_id: QUOTES_ACCOUNT, order_number: `QUOTE-${stamp}-${d.key}`, shop_name: 'ShipBay quote', fulfillment_status: 'pending', tags: ['shipbay-quote'],
      holds: { operator_hold: true }, address_is_business: false, skip_address_validation: true, email: 'quotes@shipbay3pl.com',
      shipping_address: { first_name: 'Rate', last_name: 'Quote', ...d.address },
      line_items: items.map((s) => ({ sku: s.sku, partner_line_item_id: `${stamp}-${d.key}-${s.sku}`, quantity: 1, price: '1.00', product_name: s.name || s.sku })),
    };
    let created;
    try { created = await gql(token, API, CREATE, { d: orderInput }); }
    catch (e) { if (!/SKUs not found/i.test(String((e as Error).message))) throw e; await ensureProducts(token); created = await gql(token, API, CREATE, { d: orderInput }); }
    const order = created?.order_create?.order;
    if (!order?.id) throw new Error('ShipHero did not create the quote order');
    const lineId = Object.fromEntries((order.line_items?.edges ?? []).map((e: { node: { id: string; sku: string } }) => [e.node.sku, e.node.id]));
    try {
      for (const s of items) {
        const dims = { weight: Number(s.weight), length: Number(s.l) || 1, width: Number(s.w) || 1, height: Number(s.h) || 1 };
        const rates: { name: string; value: string; cost: string; carrier: string }[] = []; const errors: string[] = [];
        for (const carrier of carriers) {
          try {
            const q = await gql(token, EXP, QUOTE, { d: { order_id: order.id, shipping_carrier: carrier, ...(method ? { shipping_method: method } : {}), include_partial_rates: true, packages: [{ line_items: [{ line_item_id: lineId[s.sku], quantity: 1 }], dimensions: dims }] } });
            const res = q?.label_quote;
            for (const r of res?.rates ?? []) if (Number(r.cost) > 0 && !rates.some((x) => x.carrier === r.carrier && x.value === r.value)) rates.push(r);
            if (!(res?.rates ?? []).length && !(res?.errors ?? []).length && !(res?.carrier_errors ?? []).length) errors.push(`${carrier}: no rates (${JSON.stringify(res ?? q).slice(0, 200)})`);
            for (const w of res?.warnings ?? []) errors.push(`${carrier} warning: ${w}`);
            for (const e of [...(res?.errors ?? []), ...((res?.carrier_errors ?? []).flatMap((c: { carrier: string; errors: string[] }) => (c.errors ?? []).map((m) => `${c.carrier}: ${m}`)))]) errors.push(`${carrier}: ${e}`);
          } catch (e) { errors.push(`${carrier}: ${String((e as Error).message ?? e)}`); }
        }
        rates.sort((a, b) => Number(a.cost) - Number(b.cost));
        out.push({ dest: d.key, dest_label: d.label, sku: s.name || s.sku, weight: dims.weight, cheapest: rates[0] ?? null, rates, errors });
      }
    } finally {
      await gql(token, API, CANCEL, { d: { customer_account_id: QUOTES_ACCOUNT, order_id: order.id, reason: 'ShipBay rate quote', cancel_on_platform: false } }).catch((e) => leftOpen.push(`${order.id}: ${String(e.message ?? e)}`));
    }
  }
  return { source: 'shiphero', carriers, method, destinations: DESTS.map(({ key, label }) => ({ key, label })), results: out, left_open: leftOpen, quoted_at: new Date().toISOString() };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({}));
  const cronKey = req.headers.get('x-cron-key');
  if (cronKey) {
    const want = await secret('CRON_KEY');
    if (!want || cronKey !== want) return json({ error: 'bad cron key' }, 403);
  } else {
    const userClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: isStaff } = await userClient.rpc('is_shipbay');
    if (!isStaff) return json({ error: 'not authorized' }, 403);
  }
  try {
    if (body.action === 'carriers') {
      const token = await accessToken();
      const c = await gql(token, EXP, `query { carriers { request_id data { carrier carrier_name shipping_methods { method method_name } } } }`);
      const c2 = await gql(token, EXP, `query($c: String) { carriers(customer_account_id: $c) { data { carrier carrier_name } } }`, { c: QUOTES_ACCOUNT }).catch((e) => ({ error: String(e.message) }));
      const p = await gql(token, EXP, `query { cheapest_profiles { data(first: 50) { edges { node { id name } } } } }`).catch((e) => ({ error: String(e.message) }));
      return json({ raw: c, quotes_client: c2, profiles: p });
    }
    if (body.action === 'quote' && body.source !== 'shiphero') {
      const hasUps = !!(await secret('UPS_CLIENT_ID')); const hasFedex = !!(await secret('FEDEX_API_KEY'));
      if (hasUps || hasFedex) return json(await directQuote(Array.isArray(body.skus) ? body.skus : [], hasUps, hasFedex, { pickup: body.fedex_pickup, rateTypes: body.fedex_rate_types }));
    }
    if (body.action === 'quote') return json(await quote(Array.isArray(body.skus) ? body.skus : [], (body.carrier ? [String(body.carrier)] : TRY_CARRIERS), body.method ? String(body.method) : null));
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message ?? e).slice(0, 400) }, 500);
  }
});
