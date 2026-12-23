// Prep station (Derek, 2026-12-22): what a prep_station login gets on the dashboard. Deliveries, Stock and Drops for the live clients,
// read-only, behind the station's PIN. Everything comes from one server call (station_board) that refuses a locked screen and
// carries no prices, billing, orders or contacts. The work itself is done on the warehouse screens (Open Warehouse).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib';
import { useStationLock, LockScreen } from '../stationLock';
import { openWms } from './ShipHeroWindow';
import VersionWatch from '../VersionWatch';

const num = (n) => Number(n || 0).toLocaleString('en-US');
const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null);
const PAGES = [['deliveries', 'Deliveries'], ['stock', 'Stock'], ['drops', 'Drops']];
function status(d) {
  const got = d.lines.reduce((t, l) => t + (l.received || 0), 0);
  if (d.done) return ['Received', 'ok']; if (d.status === 'discrepancy') return ['Count is off', 'bad'];
  return got > 0 ? ['Partially delivered', 'warn'] : d.delivered_at ? ['Delivered, awaiting receival', 'navy'] : ['On the way', 'muted'];
}

export default function Station({ me, onSignOut }) {
  const lk = useStationLock(supabase, true); const name = me.full_name || me.email;
  const [page, setPage] = useState('deliveries'); const [d, setD] = useState(null); const [err, setErr] = useState(''); const [client, setClient] = useState(''); const [q, setQ] = useState(''); const [opening, setOpening] = useState(false);
  const { open, check } = lk;
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('station_board');
    if (error) { setErr('Could not load. Check the connection.'); return; }
    if (!data?.ok) { check(); return; }
    setErr(''); setD(data);
  }, [check]);
  useEffect(() => { if (open) load(); else setD(null); }, [open, load]);
  const warehouse = async () => { setOpening(true); setErr(''); const e = await openWms(); setOpening(false); if (e) { setErr(e); check(); } };
  const has = (...t) => !q || t.filter(Boolean).some((x) => String(x).toLowerCase().includes(q.toLowerCase()));
  const mine = (r) => !client || r.org_id === client;
  const deliveries = useMemo(() => (d?.deliveries || []).filter((r) => mine(r) && has(r.reference, r.tracking, r.client, ...r.lines.flatMap((l) => [l.sku, l.name]))), [d, client, q]);   // eslint-disable-line react-hooks/exhaustive-deps
  const stock = useMemo(() => (d?.stock || []).filter((r) => mine(r) && has(r.sku, r.name, r.bin)), [d, client, q]);   // eslint-disable-line react-hooks/exhaustive-deps
  const drops = (d?.drops || []).filter(mine); const clientName = (id) => (d?.clients || []).find((c) => c.id === id)?.name || '';

  if (!lk.ready) return null;
  if (!open) return <LockScreen supabase={supabase} name={name} logo="/brand/01-horizontal.svg" state={lk.state} onOpen={lk.opened} onRetry={lk.check} onSignOut={onSignOut} />;
  return (
    <div className="app">
      <VersionWatch />
      <aside className="sidenav">
        <a className="logo" href="/"><img src="/brand/01-horizontal.svg" alt="shipbay." /></a>
        {PAGES.map(([k, l]) => <button key={k} className={`navitem ${page === k ? 'active' : ''}`} onClick={() => setPage(k)} data-testid={`st-${k}`}>{l}</button>)}
        <button className="btn-sm primary" style={{ margin: '16px 8px 0', justifyContent: 'center' }} onClick={warehouse} disabled={opening} data-testid="st-warehouse">{opening ? 'Opening…' : 'Open Warehouse'}</button>
        <div className="me"><b>{lk.state?.person || name}</b>{lk.state?.shared === false && name}<br /><span className="role">{lk.state?.role === 'manager' ? 'Warehouse manager' : 'Packer'}</span><br /><button onClick={lk.lock} data-testid="st-lock">Lock</button> <button onClick={onSignOut}>Sign out</button></div>
      </aside>
      <main className="content">
        <div className="pagehead"><div><h1>{PAGES.find((p) => p[0] === page)[1]}<span className="dot">.</span></h1></div></div>
        {err && <div className="msg err flash">{err}</div>}
        <div className="st-bar">
          <select value={client} onChange={(e) => setClient(e.target.value)} aria-label="Client"><option value="">All clients</option>{(d?.clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          {page !== 'drops' && <input type="search" placeholder={page === 'stock' ? 'Find a product or SKU' : 'Find a delivery, product or tracking number'} value={q} onChange={(e) => setQ(e.target.value)} />}
          <button className="btn-sm" onClick={load}>Refresh</button>
        </div>
        {!d ? <div className="card"><div className="empty">Loading…</div></div> : page === 'deliveries' ? (
          <div className="st-list">{deliveries.length ? deliveries.map((r) => { const [t, k] = status(r); return (
            <div className="card" key={r.id}>
              <div className="st-head"><div><b>{r.reference || 'Delivery'}</b><div className="sm">{[r.client, r.carrier, r.tracking, r.pallets ? `${num(r.pallets)} pallets` : null, r.cartons ? `${num(r.cartons)} cartons` : null, r.done ? `received ${day(r.received_at)}` : r.expected_at ? `expected ${day(r.expected_at)}` : null].filter(Boolean).join(' · ')}</div></div><span className={`statuspill ${k}`}>{t}</span></div>
              <div className="tablewrap"><table className="ordertable"><thead><tr><th>Product</th><th className="n">Per carton</th><th className="n">Expected</th><th className="n">Received</th></tr></thead>
                <tbody>{r.lines.map((l) => <tr key={l.sku}><td><b>{l.name}</b><div className="sm">{l.sku}</div></td><td className="n">{l.per_case ? num(l.per_case) : '—'}</td><td className="n">{num(l.expected)}</td><td className="n"><b>{num(l.received)}</b></td></tr>)}</tbody></table></div>
            </div>); }) : <div className="card"><div className="empty">No deliveries match.</div></div>}</div>
        ) : page === 'stock' ? (
          <div className="card">{stock.length ? <div className="tablewrap"><table className="ordertable"><thead><tr><th style={{ width: 64 }} /><th>Product</th><th>Client</th><th>Shelf</th><th className="n">Per carton</th><th className="n">In the building</th></tr></thead>
            <tbody>{stock.map((r) => <tr key={r.id}><td>{/^https?:/.test(r.image || '') ? <img className="st-pic" src={r.image} alt="" loading="lazy" /> : <div className="st-pic" />}</td><td><b>{r.name}</b><div className="sm">{r.sku}{r.assembled ? ' · assembled' : ''}</div></td><td>{clientName(r.org_id)}</td><td>{r.bin || '—'}</td><td className="n">{r.per_case ? num(r.per_case) : '—'}</td><td className="n"><b>{num(r.on_hand)}</b></td></tr>)}</tbody></table></div> : <div className="empty">No product matches.</div>}</div>
        ) : (
          <div className="card">{drops.length ? <div className="tablewrap"><table className="ordertable"><thead><tr><th>Drop</th><th>Client</th><th className="n">Boxes packed</th><th className="n">Left</th><th /></tr></thead>
            <tbody>{drops.map((r) => <tr key={r.id}><td><b>{r.label}</b></td><td>{r.client}</td><td className="n">{num(r.packed)} of {num(r.qty)}</td><td className="n">{num(Math.max(0, r.qty - r.packed))}</td><td><div className="st-track"><i style={{ width: `${Math.min(100, (r.packed / r.qty) * 100)}%` }} /></div></td></tr>)}</tbody></table></div> : <div className="empty">No drops being packed.</div>}</div>
        )}
      </main>
    </div>
  );
}
