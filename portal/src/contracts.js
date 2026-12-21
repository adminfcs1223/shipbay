// Contracts for an accepted deal (Derek, 2026-12-21): the Master Fulfillment Services Agreement and the Service Order with its
// Service Level Agreement, generated from the deal and the details asked on the Contracts page, opened for Save as PDF.
// The wording follows ShipBay's lawyer-reviewed agreement (Steel Horse, 11-5-26) with Derek's standing decisions applied:
// 2:00 pm ET cutoff Monday–Saturday, no proposal reference, no postage guarantee unless the deal has one.
import LOGO from './logo-horizontal.svg?raw';
import { rateSchedule } from './proposal';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const num = (v) => Number(v || 0).toLocaleString('en-US');
const longDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '');
const blank = (v, w = 180) => (v ? esc(v) : `<span class="blank" style="width:${w}px"></span>`);
const P = (t) => `<p>${t}</p>`;
const H = (t) => `<h3>${t}</h3>`;

// What the Contracts page asks for, prefilled from the deal.
export function contractDefaults(q) {
  const i = q.inputs || {}, c = i.contract || {};
  return {
    legal_name: q.company || '', address: '', signer_name: q.contact_name || '', signer_title: 'Authorized Representative',
    email: q.contact_email || '', phone: q.contact_phone || '', products: i.product || '',
    skus: i.skus ?? '', units: '', cartons: '', orders: i.orders ?? '', peak_orders: '', retail_value: '',
    go_live: '', postage: 'shipbay', instructions: '',
    freight: /billed/i.test(i.transfer?.who_pays || '') ? 'yes' : 'no',
    ...c,
  };
}
export const CONTRACT_REQUIRED = [['legal_name', 'Customer legal name'], ['address', 'Business address'], ['signer_name', 'Who signs for them'], ['signer_title', 'Their title'], ['email', 'Email'], ['go_live', 'Target go-live date']];

const CSS = `
@page { size: letter; margin: 0.8in 0.85in 0.9in; }
* { box-sizing: border-box; }
body { font-family: 'Inter', -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif; color: #141C26; font-size: 10pt; line-height: 1.5; margin: 0; }
@media screen { body { background: #e9e7e2; padding: 24px 0; } .doc { background: #fff; width: 8.5in; margin: 0 auto 24px; padding: 0.8in 0.85in; box-shadow: 0 12px 40px rgba(0,0,0,.08); } .toolbar { position: fixed; top: 14px; right: 18px; } .toolbar button { font: 600 13px Inter, sans-serif; padding: 9px 16px; border-radius: 8px; border: 0; background: #FF6B15; color: #fff; cursor: pointer; } }
@media print { .toolbar { display: none; } .doc { break-after: page; } .doc:last-child { break-after: auto; } }
.mast { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #DAD7D0; padding-bottom: 14px; margin-bottom: 22px; }
.mast svg { height: 24px; width: auto; display: block; }
.mast .addr { text-align: right; font-size: 8.5pt; color: #5B6573; }
h1 { font: 800 17pt Archivo, Inter, sans-serif; letter-spacing: -0.01em; margin: 0 0 14px; }
h2 { font: 800 13pt Archivo, Inter, sans-serif; margin: 26px 0 10px; break-after: avoid; }
h3 { font: 700 10.5pt Archivo, Inter, sans-serif; margin: 16px 0 6px; break-after: avoid; }
p { margin: 0 0 8pt; text-align: justify; }
.blank { display: inline-block; border-bottom: 1px solid #141C26; height: 1em; vertical-align: bottom; }
table { width: 100%; border-collapse: collapse; margin: 8px 0 12px; font-size: 9.25pt; break-inside: auto; }
th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid #E5E2DC; vertical-align: top; }
th { font-weight: 700; background: #F7F6F3; }
tr.grp td { font-weight: 700; background: #FBFAF8; }
.info td:first-child { width: 160px; color: #5B6573; }
.sig { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-top: 26px; break-inside: avoid; }
.sig div { font-size: 9.5pt; }
.sig .line { border-bottom: 1px solid #141C26; height: 30px; margin: 4px 0 4px; }
.sig small { display: block; color: #5B6573; }
`;

const mast = () => `<div class="mast">${LOGO}<div class="addr">ShipBay 3PL LLC<br>115 Stryker Ln · Hillsborough Township, NJ 08844</div></div>`;
const sigBlock = (c) => `<div class="sig">
  <div><b>SHIPBAY 3PL LLC</b><div class="line"></div><small>By: Derek Harrison, Managing Member</small><div class="line"></div><small>Date</small></div>
  <div><b>${esc((c.legal_name || '').toUpperCase())}</b><div class="line"></div><small>By: ${blank(c.signer_name, 140)}, ${blank(c.signer_title, 120)}</small><div class="line"></div><small>Date</small></div>
</div>`;

function postageTerms(q, c) {
  if (c.postage === 'own') return { msa4: 'Where Customer ships on its own carrier accounts, the carrier bills Customer directly and ShipBay does not invoice postage.', msa5: 'Postage is purchased on Customer’s own carrier accounts and billed to Customer by the carrier; ShipBay does not invoice postage.', so: 'Postage is purchased on Customer’s own carrier accounts and billed to Customer directly by the carrier. ShipBay does not invoice postage.' };
  return {
    msa4: `Postage and approved shipping supplies will appear separately on Customer’s invoices, billed as set out in the Service Order. ShipBay may require funding before buying postage.`,
    msa5: 'Postage, permitted carrier surcharges, and address corrections are billed at ShipBay’s shipping rates, as stated in the Service Order.',
    so: `Postage is purchased by ShipBay on its carrier accounts, rate-shopped across USPS, UPS and FedEx, and billed weekly at ShipBay’s shipping rates.${q.rates?.postage_guarantee_avg ? ` The guaranteed average of $${Number(q.rates.postage_guarantee_avg).toFixed(2)} per eligible domestic parcel applies as agreed in writing.` : ''}`,
  };
}

// Initial freight transfer (Derek, 2026-12-21): a yes/no on the Contracts page; the details come from the deal's transfer plan.
function freightClause(q, c) {
  const t = q.inputs?.transfer || {};
  const from = [t.from_name, t.from_address].filter(Boolean).join(', ');
  if (c.freight !== 'yes') return P(`Customer is responsible for arranging and paying for the transfer of its inventory${from ? ` from ${esc(from)}` : ''} to the fulfillment facility.`);
  return P(`Initial freight transfer: ShipBay will arrange the initial transfer of Customer’s inventory${from ? ` from ${esc(from)}` : ''} to the fulfillment facility and bill Customer for it on the first invoice${n(t.freight_cost) > 0 ? `, estimated at $${n(t.freight_cost).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} and confirmed with Customer before booking` : ', at the freight cost confirmed with Customer before booking'}.`);
}

function msaBody(q, c) {
  const pt = postageTerms(q, c);
  const introM = n(q.rates?.intro?.months);
  return `${mast()}<h1>Master Fulfillment Services Agreement</h1>
${P(`This Master Fulfillment Services Agreement (“Agreement”) is between ShipBay 3PL LLC (“ShipBay”) and ${blank(c.legal_name)} (“Customer”). The Agreement becomes effective on the date both parties sign, unless the Service Order states a later effective date. The signed Service Order and Service Level Agreement (“SLA”) are incorporated. The Service Order governs prices and customer-specific terms; the SLA governs measurable operational standards; this Agreement governs liability, payment, remedies, and all other legal matters, unless the parties expressly agree otherwise in a signed writing.`)}
${H('1. Services and instructions')}
${P('ShipBay contracts directly with Customer to arrange inventory receiving, storage, order fulfillment, packing, carrier handoff, and returns processing. ShipBay may perform services through a qualified independent fulfillment subcontractor, including Souled Sneakers LLC (115 Stryker Ln, Hillsborough Township, NJ 08844), without transferring its obligations to Customer. ShipBay remains responsible to Customer under this Agreement for services performed by its subcontractor, subject to the lawful limitations in this Agreement. Customer must provide accurate product descriptions, SKUs, quantities, shipping instructions, packaging requirements, and lawful directions. ShipBay may reject products it cannot safely or lawfully handle.')}
${H('2. Customer’s products and warehouse care')}
${P('Customer represents that it owns or is authorized to control the inventory and will provide goods with proper packaging, identification, and documentation. Ownership of goods remains with Customer, subject to any lawful warehouse lien. The physical warehouse operator will exercise the care required of a reasonably careful warehouse under similar circumstances, and ShipBay remains responsible for its contractual undertakings. The warehouse receiving procedure will specify whether counts are by carton, unit, or serial number. Customer goods must remain identified separately from inventory owned by the warehouse provider.')}
${H('3. Inventory records, receiving and discrepancies')}
${P('ShipBay will maintain or obtain electronic records of inbound, available, outbound, and adjusted inventory by SKU. The physical fulfillment provider will note visible damage or shortages reasonably discoverable using the agreed receiving process. Customer should raise documented discrepancies within ten (10) business days after receipt of the relevant report; this does not waive latent issues not reasonably discoverable during that period. Recounts and special investigations are governed by the agreed rate schedule.')}
${H('4. Fulfillment, postage, carriers and returns')}
${P(`Customer authorizes ShipBay to process orders on authorized channels and purchase shipping labels using agreed carrier accounts and access permissions. Customer remains responsible for carrier services and delays beyond ShipBay’s actual control, without excusing ShipBay’s own negligent label selection, packing or handoff. ${pt.msa4} Returned goods are inspected to the signed SOP; refurbishing, destruction and disposal require Customer authorization.`)}
${H('5. Rates, invoicing and payment')}
${P(`Customer shall pay only charges authorized by its signed Service Order and attached rate schedule.${introM ? ` Founding rates apply during months 1–${introM} after the confirmed go-live date; any first-months waivers shown in the Service Order apply only during those months. The month-to-month contract term is separate from the founding-rate period.` : ''} ${pt.msa5}`)}
${P('Fulfillment and storage charges are invoiced monthly in arrears, due fifteen (15) days after invoice. Customer shall raise good-faith invoice disputes in writing within fifteen (15) days after receipt and timely pay undisputed charges. Changes in rates shall be made only as allowed by the signed Service Order; nonlisted services require an agreed written charge.')}
${H('6. Loss, damage, liability and claims')}
${P('<b>6.1 Standard of Care.</b> ShipBay shall exercise reasonable care when receiving, storing, handling, and fulfilling Customer’s inventory, consistent with the level of care a reasonably careful warehouse operator would exercise under similar circumstances. ShipBay shall not be liable for loss or damage that could not have been avoided through the exercise of reasonable care.')}
${P('<b>6.2 Limitation of Liability for Inventory.</b> To the fullest extent permitted by N.J.S.A. 12A:7-204, ShipBay’s liability for loss of or damage to Customer inventory caused by a failure to exercise legally required care shall not exceed the lesser of (a) documented actual landed replacement cost of the affected units, without retail markup or anticipated profit, or (b) $0.50 per pound of the affected goods, capped at $500 in the aggregate per event or related series of events. The limitation does not apply to conversion to ShipBay’s own use and is subject to Customer’s statutory right to request increased liability limits under Section 6.3. Customer is specifically advised that these limits may be substantially less than its merchandise value and that it may request an increased valuation at additional charge.')}
${P('<b>6.3 Higher Declared Value.</b> Customer may request an increased limitation for specified goods in writing at signing or within a reasonable time after receiving the warehouse receipt. ShipBay will provide a written schedule of increased limits and associated rates, if any, before the increase takes effect. The applicable statutory right to request a higher liability limit shall not be waived. A declared inventory value is not itself proof of insurance or an agreement to insure the inventory.')}
${P('<b>6.4 Customer Insurance.</b> Customer is responsible for first-party inventory property or stock-throughput coverage at replacement value, unless the parties expressly agree otherwise in a signed insurance schedule. Before receipt of goods, ShipBay shall verify that its physical warehouse provider maintains warehouse legal liability or bailee coverage appropriate for the goods and shall disclose any material coverage gaps to Customer. Neither the coverage obligation nor this Agreement makes ShipBay an insurer.')}
${P('<b>6.5 Excluded Losses.</b> ShipBay shall not be responsible for loss, damage, delay, or additional expense caused by events beyond its reasonable control, including carrier delays or errors occurring after proper carrier acceptance, inaccurate or incomplete information supplied by Customer, improper product labeling or packaging supplied by Customer, inherent product defects or deterioration, or other circumstances that could not reasonably have been prevented through ShipBay’s exercise of reasonable care. Nothing in this provision excuses ShipBay from liability for its own failure to exercise the care required by applicable law.')}
${P('<b>6.6 Limitation of Liability for Other Claims.</b> For claims arising from this Agreement other than loss of or damage to inventory, ShipBay’s total aggregate liability shall not exceed the fulfillment service fees actually paid by Customer to ShipBay during the three months immediately preceding the event giving rise to the claim, excluding postage, carrier charges, taxes, and other pass-through expenses.')}
${P('<b>6.7 Exclusion of Consequential Damages.</b> To the fullest extent permitted by law, ShipBay shall not be liable for lost profits, lost sales, business interruption, loss of business opportunities, reputational harm, or indirect, incidental, special, exemplary, or consequential damages arising from this Agreement, even if advised of the possibility of such damages.')}
${P('<b>6.8 Claims Procedure.</b> Customer shall notify ShipBay in writing of any alleged inventory loss, damage, or fulfillment error within thirty days after Customer discovers or reasonably should have discovered the issue. The notice shall reasonably identify the affected goods, the alleged loss, supporting documentation, and the amount claimed. Customer shall cooperate in any reasonable investigation and efforts to mitigate further damage. Failure to provide timely notice shall limit recovery only to the extent permitted by applicable law.')}
${P('<b>6.9 Exceptions.</b> Nothing in this Agreement shall limit ShipBay’s liability for conversion of inventory to its own use, or for any other liability that cannot lawfully be limited or excluded under applicable law. All limitations and exclusions in this Section shall apply only to the extent permitted by law.')}
${H('7. Inventory liens, suspension and return')}
${P('ShipBay may assert only warehouse lien rights that are legally available to it or its authorized warehouse subcontractor, subject to applicable notices and statutory requirements. Customer must pay lawful outstanding charges and cooperate with orderly transfer or release of inventory on termination. The parties shall not use customer property as leverage in any dispute unrelated to lawfully enforceable storage charges. Release and transfer services are billed only as authorized by the signed pricing schedule; no separate exit fee applies.')}
${H('8. Term, termination and continuity')}
${P(`The Agreement continues month-to-month beginning on the effective date of the signed Service Order. Either party may end it for convenience by giving at least thirty (30) days’ written notice.${introM ? ' A founding pricing period does not create a minimum service commitment.' : ''}`)}
${P('Either party may terminate for a material breach that remains uncured fifteen (15) days after written notice describing the breach. A party may suspend or terminate immediately to the extent continuing performance would be unlawful or would create an imminent substantial safety threat, with prompt written notice and reasonable cooperation to protect inventory.')}
${P('Following termination, Customer shall pay accrued lawful charges and arrange transfer of its inventory within thirty (30) days, unless another period is agreed. ShipBay will cooperate with a reasonable transition and return of goods. Storage charges continue only for the period goods remain stored, at agreed rates. Any lawful lien and statutory release procedure controls.')}
${P('If the fulfillment subcontractor loses the legal ability to store or handle Customer’s goods at the existing location, ShipBay shall promptly notify Customer and coordinate a reasonable transfer to another authorized location or return of the goods. Nothing promises Customer an independent leasehold at the subcontractor’s premises. Responsibility for resulting costs or damage is governed by the Agreement and applicable law.')}
${P('Termination shall not affect any payment obligations, accrued rights, confidentiality requirements, liability limitations, or other provisions that by their nature are intended to survive termination.')}
${H('9. Systems, data, confidentiality and general terms')}
${P('Each party shall protect the other’s nonpublic business, pricing, inventory, and personal information and use it only as needed to provide or obtain services. Customer authorizes limited systems access for order fulfillment. ShipBay may grant necessary restricted access to its approved subcontractor, subject to confidentiality and security safeguards. New Jersey law governs. Disputes may be brought in the Superior Court of New Jersey, Somerset County, to the extent jurisdiction and venue are proper. Amendments must be signed by both parties. Electronic signatures and counterparts are valid.')}
${sigBlock(c)}`;
}

function soBody(q, c) {
  const pt = postageTerms(q, c);
  const { groups, introMonths } = rateSchedule(q);
  const r = q.rates || {};
  const waived = ['storage', 'receiving', 'minimum'].filter((k) => n(r[`${k}_waived_months`]) > 0).map((k) => `${k === 'minimum' ? 'the monthly minimum' : k} (${n(r[`${k}_waived_months`])} months)`);
  const rows = groups.map((g) => `<tr class="grp"><td colspan="${introMonths ? 4 : 3}">${esc(g.title)}</td></tr>${g.rows.map((x) => `<tr><td>${esc(x.label)}</td>${introMonths ? `<td>${esc(x.intro || x.rate)}</td>` : ''}<td>${esc(x.rate)}${x.unit ? ` <small>${esc(x.unit)}</small>` : ''}</td><td>${esc(x.note || '')}</td></tr>`).join('')}`).join('');
  return `${mast()}<h1>Service Order</h1>
${P(`This Service Order is entered into between ShipBay 3PL LLC (“ShipBay”) and ${blank(c.legal_name)} (“Customer”) and is governed by the Master Fulfillment Services Agreement between the parties.`)}
${H('Customer information')}
<table class="info"><tbody>
<tr><td>Customer</td><td>${blank(c.legal_name)}</td></tr><tr><td>Business address</td><td>${blank(c.address, 300)}</td></tr>
<tr><td>Contact</td><td>${blank(c.signer_name)}${c.signer_title ? `, ${esc(c.signer_title)}` : ''}</td></tr><tr><td>Email</td><td>${blank(c.email)}</td></tr><tr><td>Phone</td><td>${blank(c.phone)}</td></tr>
</tbody></table>
${H('1. Services provided')}
${P(`ShipBay will arrange storage, inventory management, order fulfillment, packaging, shipping coordination and returns processing for Customer’s ${c.products ? esc(c.products) : 'products'} through Souled Sneakers LLC as independent warehouse subcontractor. ShipBay remains Customer’s contracting party and remains responsible for its own contractual duties.`)}
${P('Customer will send its goods to the fulfillment facility at 115 Stryker Lane, Building 4, Hillsborough, New Jersey 08844, where ShipBay intends to arrange services through Souled Sneakers LLC as an independent fulfillment subcontractor. ShipBay does not lease the warehouse and does not acquire independent warehouse possession. Services at this location are subject to lawful operation, insurance, and onboarding readiness.')}
${P('Customer will remain the owner of its inventory at all times, subject to applicable lawful warehouse liens. ShipBay will not purchase or resell Customer’s products.')}
${H('2. Estimated inventory and order volume')}
${P(`Based on Customer’s intake information, Customer expects to maintain approximately ${c.skus ? num(c.skus) : blank('', 50)} active products or product variations, representing approximately ${c.units ? num(c.units) : blank('', 60)} individual units${c.cartons ? ` in about ${esc(c.cartons)} cartons` : ''}.`)}
${P(`Customer has reported an average of approximately ${c.orders ? num(c.orders) : blank('', 60)} orders per month${c.peak_orders ? `, with peak monthly volume of approximately ${num(c.peak_orders)} orders` : ''}.`)}
${P('These figures are estimates provided for planning purposes and do not guarantee any minimum order volume or inventory quantity.')}
${H('3. Start date and term')}
${P(`Target go-live date: ${c.go_live ? longDate(c.go_live) : blank('', 140)}, subject to satisfaction of launch-readiness conditions and written confirmation by both parties.`)}
${P(`Contract term: month-to-month; either party may terminate on 30 days’ written notice.${introMonths ? ` Founding prices apply for ${introMonths} months from go-live${waived.length ? `, with ${waived.join(', ')} waived from go-live` : ''}.` : waived.length ? ` Waived from go-live: ${waived.join(', ')}.` : ''}`)}
${freightClause(q, c)}
${P('Go-live requires completed account setup, confirmation of inventory-receiving and shipping processes, insurance arrangements, and the actual ability of the fulfillment provider to perform the agreed service levels.')}
${H('4. Pricing and payment')}
${P('The rates below are accepted by Customer in this signed Service Order. No service charge not listed in the agreed rate schedule may be assessed without written approval. Rates are reviewed no more than once per year with 30 days’ written notice.')}
<table><thead><tr><th>Service</th>${introMonths ? `<th>Founding (${introMonths} mo)</th><th>Standard</th>` : '<th>Rate</th>'}<th>Notes</th></tr></thead><tbody>${rows}</tbody></table>
${P(`Fulfillment and storage are invoiced monthly in arrears on net-15 terms. ${pt.so}`)}
${H('5. Shipping and fulfillment')}
${P('ShipBay will receive orders through Customer’s authorized sales platforms and process them according to the Service Level Agreement below.')}
${P('Same-day shipment applies to eligible orders properly released before 2:00 p.m. Eastern, Monday through Saturday, excluding agreed holidays. Sunday service is excluded unless agreed in writing. Orders are “shipped” only upon carrier acceptance, not merely label creation.')}
${P('Customer will provide access to the necessary sales platforms and shipping information and will supply any special packaging or handling instructions.')}
${H('6. Inventory, insurance and liability')}
${c.retail_value ? P(`Customer acknowledges that the estimated retail value of its inventory is approximately $${num(c.retail_value)} based on its intake information. This figure is provided for planning purposes only and does not establish an agreed replacement value, insurance coverage amount, or increased liability limit.`) : ''}
${P('The parties’ respective responsibilities concerning lost, damaged, or missing inventory shall be governed by the Master Fulfillment Services Agreement, including its limitation of liability provisions. Customer is responsible for obtaining appropriate insurance for its inventory unless a different insurance arrangement is expressly agreed upon in writing.')}
${P('Customer acknowledges that ShipBay will arrange physical fulfillment through Souled Sneakers LLC, while remaining Customer’s contracting service provider. This Service Order and its rate schedule become binding only upon signature by both parties.')}
${H('7. Additional instructions')}
${c.instructions ? P(esc(c.instructions).replace(/\n/g, '<br>')) : ''}
${P('Any special packaging requirements, shipping instructions, returns procedures, or other customer-specific requirements shall be documented and approved in writing before implementation. All other terms shall be governed by the Master Fulfillment Services Agreement and the Service Level Agreement.')}
${sigBlock(c)}
<h2>Service Level Agreement</h2>
${P(`This Service Level Agreement is entered into between ShipBay 3PL LLC (“ShipBay”) and ${blank(c.legal_name)} (“Customer”) and forms part of the Master Fulfillment Services Agreement and the Service Order above.`)}
${H('1. Business hours and shipping schedule')}
${P('Standard same-day fulfillment operates Monday through Saturday, excluding the holidays specifically agreed in the final operational schedule. Sunday service is not included unless the parties separately agree in writing.')}
${P('Eligible orders properly released by 2:00 p.m. Eastern on an operating day will be submitted for same-day carrier handoff when stock, address information, and carrier authorization are complete. Orders received after the cutoff, on Sundays, or on agreed holidays will ordinarily be processed on the next operating day, absent a separately agreed expedited service.')}
${P('An order is considered shipped when it is delivered to and accepted by the applicable carrier. Creating a shipping label alone does not constitute shipment.')}
${H('2. Shipping performance')}
${P('ShipBay will use commercially reasonable efforts to achieve a same-day shipping rate of at least 98% of eligible orders measured monthly. An eligible order is one that is received before the applicable cutoff, contains accurate and complete shipping information, has available inventory, and is properly authorized for fulfillment.')}
${P('Orders delayed because of incomplete customer information, unavailable inventory, customer-requested holds, or other circumstances beyond ShipBay’s reasonable control will not count against this performance target, provided ShipBay documents the reason for the delay. ShipBay will notify Customer of material fulfillment delays and take reasonable steps to correct recurring performance issues.')}
${H('3. Inventory receiving and storage')}
${P('ShipBay will receive Customer’s inventory, record the products and quantities received, and update its inventory management system. The fulfillment provider will make properly identified inbound inventory available in the ShipBay system within forty-eight (48) hours after dock arrival, subject to complete receiving records and documented exceptions.')}
${P('ShipBay will notify Customer of material discrepancies, visible damage, or missing documentation discovered during the receiving process. Inventory will be tracked by product SKU and quantity. Additional tracking, including individual serial numbers or specialized inventory controls, must be agreed upon separately.')}
${H('4. Order accuracy')}
${P('ShipBay will use commercially reasonable efforts to achieve at least 99.8% correct units shipped during each calendar month; units affected solely by inaccurate customer instructions or other documented customer-caused exceptions are excluded from measurement. Every order will be scan-verified at packing.')}
${P('If ShipBay or its subcontractor ships the wrong item, ShipBay will arrange a replacement shipment at its expense and pay the reasonable return postage for the mistaken shipment. Any other claimed damages remain subject to the Master Agreement and nonwaivable law.')}
${H('5. Returns and exchanges')}
${P('ShipBay will receive, inspect, and process returned merchandise according to Customer’s approved written instructions. Returns shall be received and logged in Customer’s portal, with the stated reason and observed condition, within one (1) business day after receipt. Products requiring cleaning, repair, refurbishment, or special handling will be held pending Customer’s instructions. ShipBay will not dispose of merchandise without authorization except as otherwise permitted by the Master Agreement. Any additional charges are governed by the agreed rate schedule.')}
${H('6. Reporting and communication')}
${P('The portal will provide available inventory, orders, tracking, and relevant documents as operations proceed. ShipBay will provide an inventory reconciliation monthly and promptly report material discrepancies, significant service interruptions, or other issues affecting Customer’s orders.')}
${H('7. Promotions and increased order volume')}
${P('Customer will provide ShipBay with reasonable advance notice of planned promotions, product launches, or anticipated significant increases in order volume. The parties will coordinate staffing, receiving schedules, inventory availability, and fulfillment capacity before major promotional periods. ShipBay will use commercially reasonable efforts to accommodate increased volumes, but temporary changes to service commitments or additional charges must be agreed upon in writing.')}
${H('8. Failure to meet service standards')}
${P('If ShipBay fails to meet an applicable performance target, Customer may notify ShipBay in writing and request a review of the issue. ShipBay will investigate the circumstances and take commercially reasonable corrective measures, where appropriate.')}
${P('A missed performance target does not automatically create a general monetary service credit; however, the wrong-item reshipment and return-postage remedy in Section 4 applies. Repeated material failures to meet agreed service standards shall be addressed under the termination and default provisions of the Master Agreement.')}
${H('9. Relationship to the Master Agreement')}
${P('This SLA describes the service standards applicable to Customer’s account. All services remain subject to the Master Fulfillment Services Agreement and Service Order. If any provision of this SLA conflicts with the Master Agreement concerning liability, indemnification, insurance, payment, or remedies, the Master Agreement shall control.')}
${sigBlock(c)}`;
}

export function contractHtml(kind, q, c, { autoPrint = false } = {}) {
  const title = kind === 'msa' ? `ShipBay Master Fulfillment Services Agreement — ${c.legal_name}` : `ShipBay Service Order and SLA — ${c.legal_name}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800&family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body><div class="toolbar"><button onclick="window.print()">Save as PDF</button></div>
<div class="doc">${kind === 'msa' ? msaBody(q, c) : soBody(q, c)}</div>
<script>${autoPrint ? "document.fonts.ready.then(function(){ setTimeout(function(){ window.print(); }, 250); });" : ''}</script></body></html>`;
}

export function openContract(kind, q, c, opts) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(contractHtml(kind, q, c, opts)); w.document.close();
  return true;
}
