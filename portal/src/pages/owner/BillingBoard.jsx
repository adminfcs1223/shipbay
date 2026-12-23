// Admin, Billing (Derek, 2026-12-22): every client's current billing, read live from ShipHero (`wms` function, action billing).
// Nothing here creates a bill or an invoice; the client's own Billing page does that.
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { fn } from '../../lib';

const usd = (n) => Number(n || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const rate = (n) => (n == null ? 'no rate' : `$${Number(n).toFixed(Math.round(n * 1000) % 10 ? 3 : 2)}`);
const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const ym = (d) => String(d || '').slice(0, 7);
const monthName = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const sum = (rows) => rows.reduce((t, r) => t + (r.amount || 0), 0);
const words = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export default function BillingBoard({ openClient }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [month, setMonth] = useState(thisMonth); const [open, setOpen] = useState(null);
  const load = useCallback(async () => { setBusy(true); const r = await fn('wms', { action: 'billing' }); setBusy(false); if (!r?.ok) { setErr(r?.error || 'Could not read ShipHero. Try again.'); return; } setErr(''); setD(r); }, []);
  useEffect(() => { load(); }, [load]);
  const months = useMemo(() => [...new Set([thisMonth(), ...(d?.clients || []).flatMap((c) => c.charges.map((x) => ym(x.date)))])].filter(Boolean).sort().reverse(), [d]);
  const rows = useMemo(() => (d?.clients || []).map((c) => { const loose = c.charges.filter((x) => !x.bill_id); return { ...c, loose, unbilled: sum(loose), inMonth: sum(c.charges.filter((x) => ym(x.date) === month)), billed: sum(c.bills), noRate: c.charges.some((x) => x.amount == null) }; }).sort((a, b) => b.unbilled - a.unbilled || a.name.localeCompare(b.name)), [d, month]);
  const nBills = rows.reduce((t, r) => t + r.bills.length, 0);
  const tot = (k) => rows.reduce((t, r) => t + r[k], 0);

  if (!d) return <div className="card"><div className="empty">{err || 'Reading billing from ShipHero…'}</div>{err && <div className="actions" style={{ justifyContent: 'center' }}><button className="btn-sm" onClick={load} disabled={busy}>Try again</button></div>}</div>;
  return (
    <div data-testid="billing-board">
      <div className="bb-top"><h2>Billing<span className="dot">.</span></h2><span className="sm">From ShipHero, {new Date(d.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span><div style={{ flex: 1 }} />
        <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select><button className="btn-sm" onClick={load} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button></div>
      {err && <div className="msg err">{err}</div>}
      <div className="bb-tiles">
        <div className="card"><small>Not billed yet</small><b data-testid="bb-unbilled">{usd(tot('unbilled'))}</b><span>Logged charges on no bill, any date</span></div>
        <div className="card"><small>Logged in {monthName(month)}</small><b>{usd(tot('inMonth'))}</b><span>All charges dated that month</span></div>
        <div className="card"><small>On ShipHero bills</small><b>{usd(tot('billed'))}</b><span>{nBills} {nBills === 1 ? 'bill' : 'bills'}</span></div>
      </div>
      <div className="card">
        <div className="tablewrap"><table className="ordertable bb"><thead><tr><th>Client</th><th className="n">Not billed yet</th><th className="n">{monthName(month)}</th><th className="n">On bills</th><th>Rate card in ShipHero</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <Fragment key={r.account}>
              <tr><td><b>{r.name}</b>{r.noRate && <div className="sm">Has a charge with no rate</div>}</td><td className="n"><b>{usd(r.unbilled)}</b></td><td className="n">{usd(r.inMonth)}</td><td className="n">{usd(r.billed)}</td>
                <td>{r.rate_card ? <>{r.rate_card.name} <span className="sm">· {r.rate_card.fees} fees</span></> : <span className="statuspill warn">Not set up</span>}</td>
                <td className="n" style={{ whiteSpace: 'nowrap' }}><button className="btn-xs" aria-expanded={open === r.account} onClick={() => setOpen(open === r.account ? null : r.account)} data-testid={`bb-${r.name}`}>{open === r.account ? 'Hide' : 'Details'}</button>{openClient && r.org_id && <>{' '}<button className="btn-xs" onClick={() => openClient({ id: r.org_id, name: r.name }, 'billing')}>Client billing</button></>}</td></tr>
              {open === r.account && <tr className="bb-open"><td colSpan={6}><Detail r={r} /></td></tr>}
            </Fragment>))}</tbody></table></div>
        {!rows.length && <div className="empty">No client is linked to ShipHero.</div>}
      </div>
      <p className="sm bb-note">These are the charges logged so far: receiving when a delivery is closed, and anything added by hand. ShipHero adds a rate card’s order and storage fees only when a bill is made there.{d.not_linked.length > 0 && <> Not linked to ShipHero, so not shown: {d.not_linked.map((o) => o.name).join(', ')}.</>}</p>
    </div>
  );
}

function Detail({ r }) {
  const groups = [...new Set(r.loose.map((x) => x.name))].map((n) => ({ n, rows: r.loose.filter((x) => x.name === n) }));
  return (
    <div className="bb-detail">
      <h4>Not billed yet</h4>
      {groups.length ? <table><thead><tr><th>Charge</th><th>Date</th><th className="n">Quantity</th><th className="n">Rate</th><th className="n">Amount</th></tr></thead>
        <tbody>{groups.map((g) => <Fragment key={g.n}>{g.rows.map((x) => <tr key={x.id}><td><b>{x.name}</b><div className="sm">{x.description}</div></td><td>{day(x.date)}</td><td className="n">{x.units.toLocaleString('en-US')}</td><td className="n">{rate(x.rate)}</td><td className="n">{x.amount == null ? '—' : usd(x.amount)}</td></tr>)}{g.rows.length > 1 && <tr className="sub"><td colSpan={4}>{g.n}, {g.rows.length} charges</td><td className="n"><b>{usd(sum(g.rows))}</b></td></tr>}</Fragment>)}</tbody></table> : <p className="sm">Nothing waiting.</p>}
      {r.more_charges && <p className="sm">Showing the newest 1,000 charges only.</p>}
      <h4>Bills</h4>
      {r.bills.length ? <table><thead><tr><th>Bill</th><th>Status</th><th>Due</th><th className="n">Amount</th></tr></thead>
        <tbody>{r.bills.map((b) => <tr key={b.id}><td><b>{b.from && b.to ? `${day(b.from)} to ${day(b.to)}` : day(b.created_at)}</b><div className="sm">{b.totals.map((t) => `${words(t.category)} ${usd(t.amount)}`).join(' · ')}</div></td><td>{words(b.status)}{b.out_of_date && <div className="sm">Needs recalculating</div>}</td><td>{day(b.due_date)}</td><td className="n"><b>{usd(b.amount)}</b></td></tr>)}</tbody></table> : <p className="sm">No bills in ShipHero yet.</p>}
      {r.more_bills && <p className="sm">Showing the newest 24 bills only.</p>}
      {!r.rate_card && <p className="sm"><b>No rate card in ShipHero.</b> Until {r.name} has one, a bill there won’t include order or storage fees.</p>}
    </div>
  );
}
