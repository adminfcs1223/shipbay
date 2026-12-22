import { useEffect, useState } from 'react';
import { supabase, forgetLocalSession, RECOVERY_LANDING, RESET_TOKEN, setViewAsOrg } from './lib';
import { isAuthHost, isAppHost, splitMode, authUrl, handoffToApp, takeHandoff } from './hosts';
import ClientHome from './pages/ClientHome';
import ClientDocuments from './pages/ClientDocuments';
import ClientProducts from './pages/ClientProducts';
import ClientOrders from './pages/ClientOrders';
import ClientWarehouse from './pages/ClientWarehouse';
import ClientDash from './pages/ClientDash';
import ClientOrdersNew from './pages/ClientOrdersNew';
import ClientProductsNew from './pages/ClientProductsNew';
import ClientWarehouseNew from './pages/ClientWarehouseNew';
import ClientFreight from './pages/ClientFreight';
import ClientReturns from './pages/ClientReturns';
import ClientAccuracy from './pages/ClientAccuracy';
import ClientAlerts from './pages/ClientAlerts';
import AdminHome from './pages/AdminHome';
import AdminClients from './pages/AdminClients';
import Quotes from './pages/Quotes';
import { AdminClientSettings, AdminClientDocuments, AdminClientBilling } from './pages/AdminClient';
import ShipHeroWindow from './pages/ShipHeroWindow';
import { OrgOnboarding, SetupIntegrations } from './pages/Onboarding';
import DealContracts from './pages/DealContracts';
import Owner from './pages/owner/Owner';
import Station from './pages/Station';
import VersionWatch from './VersionWatch';
import { PageHelp } from './shared';

const STAFF = ['shipbay_admin', 'shipbay_staff'];

export default function App() {
  const [session, setSession] = useState(undefined);
  const [me, setMe] = useState(null);

  const [handoffFailed, setHandoffFailed] = useState(false);
  const [recovery, setRecovery] = useState(RECOVERY_LANDING || !!RESET_TOKEN);
  const [resetFailed, setResetFailed] = useState(false);

  useEffect(() => {
    let booted = false;
    // Ignore auth events (incl. the INITIAL_SESSION=null that fires immediately) until the bootstrap below has settled;
    // otherwise dashboard. bounces to auth. before the handed-off session is stored → redirect loop.
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => { if (e === 'PASSWORD_RECOVERY') setRecovery(true); if (booted) setSession(s); });
    (async () => {
      if (RESET_TOKEN) { // our reset link: turn the one-time token into a session, then the new-password screen shows
        const { error } = await supabase.auth.verifyOtp({ token_hash: RESET_TOKEN, type: 'recovery' });
        if (error) { setRecovery(false); setResetFailed(true); }
      }
      const t = isAppHost ? takeHandoff() : null;
      if (t) {
        const { error } = await supabase.auth.setSession(t);
        if (error) setHandoffFailed(true);
      }
      const { data } = await supabase.auth.getSession();
      booted = true;
      setSession(data.session);
    })();
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setMe(null); return; }
    (async () => {
      const { data: p } = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
      let orgName = null; let newPortal = false;
      if (p?.org_id) { const { data: o } = await supabase.from('orgs').select('name, client_portal_v2').eq('id', p.org_id).single(); orgName = o?.name ?? null; newPortal = !!o?.client_portal_v2; }
      setMe({ ...p, isStaff: STAFF.includes(p?.role), isSetter: p?.role === 'shipbay_setter', isSalesOnly: p?.role === 'shipbay_sales', orgName, newPortal });
    })();
  }, [session]);

  if (session === undefined) return null;
  // came in from a password-reset email: set the new password first, on whichever host the link opened
  if (recovery && session) return <SetPassword session={session} onDone={() => setRecovery(false)} />;
  if (isAuthHost) {
    // auth. never shows the app: a stored session is handed to dashboard. once the server confirms it is still valid
    if (session) return <AuthHandoff session={session} onInvalid={() => setSession(null)} />;
    return <SignIn note={resetFailed ? 'That reset link has expired or was already used. Enter your email and tap “Forgot password?” for a fresh one.' : undefined} />;
  }
  if (!session) {
    if (isAppHost) {
      if (handoffFailed) return <SignIn note="Your sign-in didn’t carry over. Please sign in again." />;
      window.location.replace(authUrl()); return null;
    }
    return <SignIn />;
  }
  // a prep station login gets its own PIN-locked pages and nothing of the staff or client dashboard
  if (me?.role === 'prep_station') return <Station me={me} onSignOut={async () => { await supabase.auth.signOut(); if (splitMode) window.location.replace(authUrl()); }} />;
  return <ViewAs me={me} />;
}

function AuthHandoff({ session, onInvalid }) {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { error } = await supabase.auth.getUser(session.access_token);
      if (cancelled) return;
      forgetLocalSession();
      if (error) onInvalid(); else handoffToApp(session);
    })();
    return () => { cancelled = true; };
  }, [session, onInvalid]);
  return null;
}

/* ---------- Password reset landing ---------- */
function SetPassword({ session, onDone }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setMsg(null);
    if (pw.length < 10) return setMsg({ kind: 'err', text: 'Use at least 10 characters.' });
    if (pw !== pw2) return setMsg({ kind: 'err', text: 'Those two don’t match.' });
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) { setBusy(false); return setMsg({ kind: 'err', text: error.message }); }
    setMsg({ kind: 'ok', text: 'Password updated — taking you in…' });
    const { data } = await supabase.auth.getSession();
    const s = data.session || session;
    if (isAuthHost) { forgetLocalSession(); handoffToApp(s); return; }
    onDone();
  };
  return (
    <div className="split">
      <aside className="brandside">
        <div>
          <a className="logo" href="https://www.shipbay3pl.com"><img src="/brand/13-mono-horizontal-white.svg" alt="shipbay." /></a>
          <div className="tagline">The dashboard</div>
        </div>
        <h1>Choose a new password<em>.</em></h1>
        <p className="sub">You’re signed in as <b>{session.user?.email}</b>. Pick a password you’ll remember and you’ll go straight to your dashboard.</p>
        <div className="foot">© 2026 ShipBay 3PL · 115 Stryker Ln, Building 4, Hillsborough, NJ</div>
      </aside>
      <section className="formside">
        <div className="top">&nbsp;</div>
        <form className="formbox" onSubmit={submit}>
          <h2>New password<span className="dot">.</span></h2>
          <p className="lead">At least 10 characters. Use a mix you don’t use anywhere else.</p>
          {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
          <div className="field"><label htmlFor="npw">New password</label><input id="npw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus /></div>
          <div className="field"><label htmlFor="npw2">Confirm new password</label><input id="npw2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></div>
          <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save password & continue'}</button>
        </form>
        <div className="legal">Didn’t request this? <a href="mailto:derekh@shipbay3pl.com">Let us know</a>.</div>
      </section>
    </div>
  );
}

/* ---------- Sign-in (ported from site/portal.html) ---------- */
function SignIn({ note }) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [remember, setRemember] = useState(true);
  const [msg, setMsg] = useState(note ? { kind: 'err', text: note } : null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: pw });
    if (!error && isAuthHost) return; // stay busy; the session event mounts AuthHandoff, which carries it to dashboard.
    setBusy(false);
    if (error) setMsg({ kind: 'err', text: error.message === 'Invalid login credentials' ? 'That email and password don’t match. Try again or reset your password.' : error.message });
  };
  const reset = async () => {
    if (!email.trim()) return setMsg({ kind: 'err', text: 'Enter your work email first, then tap “Forgot password?”' });
    setBusy(true);
    const { data, error } = await supabase.functions.invoke('password-reset', { body: { action: 'request', email: email.trim() } });
    setBusy(false);
    setMsg(error ? { kind: 'err', text: 'Couldn’t send the reset email just now — try again in a minute.' } : { kind: 'ok', text: data?.message || 'If that email has a shipbay login, a reset link is on its way.' });
  };

  return (
    <div className="split">
      <aside className="brandside">
        <div>
          <a className="logo" href="https://www.shipbay3pl.com"><img src="/brand/13-mono-horizontal-white.svg" alt="shipbay." /></a>
          <div className="tagline">The dashboard</div>
        </div>
        <h1>Your orders, inventory and billing. Live<em>.</em></h1>
        <p className="sub">Everything happening to your brand on our floor in Hillsborough, as it happens — synced from your store, down to the label.</p>
        <div className="mock" aria-hidden="true">
          <div className="mh"><b>Today on the floor</b><span className="pill">Live</span></div>
          <div className="mstats">
            <div className="ms"><b>2,847</b><small>Orders shipped</small></div>
            <div className="ms"><b>14,208</b><small>Units on hand</small></div>
            <div className="ms"><b>99.8%</b><small>Pick accuracy, 30 days</small></div>
          </div>
        </div>
        <div className="foot">© 2026 ShipBay 3PL · 115 Stryker Ln, Building 4, Hillsborough, NJ</div>
      </aside>

      <section className="formside">
        <div className="top">New to ShipBay?&nbsp;<a href="https://www.shipbay3pl.com/book">Book a call</a></div>
        <form className="formbox" onSubmit={submit}>
          <h2>Sign in<span className="dot">.</span></h2>
          <p className="lead">Orders, inventory and billing for your brand.</p>
          {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
          <div className="field"><label htmlFor="email">Work email</label><input id="email" type="email" placeholder="you@yourbrand.com" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></div>
          <div className="field"><label htmlFor="pw">Password</label><input id="pw" type="password" placeholder="••••••••••" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></div>
          <div className="row-between">
            <label><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Keep me signed in</label>
            <button type="button" className="linkbtn" onClick={reset}>Forgot password?</button>
          </div>
          <button className="btn" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <div className="signup-note"><b>No login yet?</b> Your account manager creates it when your brand goes live with ShipBay — or <a href="https://www.shipbay3pl.com/book" style={{ color: 'var(--ink)', fontWeight: 600 }}>book a call</a> to get started.</div>
        </form>
        <div className="legal">Trouble signing in? <a href="mailto:derekh@shipbay3pl.com">Email us</a> · <a href="https://www.shipbay3pl.com">shipbay3pl.com</a></div>
      </section>
    </div>
  );
}

/* ---------- Signed-in app: left nav column + content ---------- */
const svg = (d) => <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>;
const Ico = {
  onboarding: svg(<><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></>),
  home: svg(<><path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/></>),
  documents: svg(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/></>),
  skus: svg(<><path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5"/><path d="M12 13v8"/></>),
  settings: svg(<><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></>),
  markets: svg(<><path d="M3 9l1.5-5h15L21 9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 11v9h14v-9"/><path d="M9 20v-5h6v5"/></>),
  compliance: svg(<><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/></>),
  orders: svg(<><path d="M4 4h16v16H4z"/><path d="M4 9h16"/><path d="M9 13h6"/></>),
  receiving: svg(<><path d="M3 12l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M12 14v6"/><path d="M9 17l3 3 3-3"/></>),
  pack: svg(<><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4"/><path d="M12 11v10"/><path d="M7.5 5l9 4"/></>),
  admin: svg(<><path d="M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0z"/><path d="M4 21v-1a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v1"/><path d="M19 3v4M17 5h4"/></>),
  owner: svg(<><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.5"/></>),
  sales: svg(<><path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/></>),
  appt: svg(<><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z"/></>),
  quotes: svg(<><path d="M12 2v20"/><path d="M17 6.5c0-1.9-2.2-3-5-3s-5 1.1-5 3 2.2 2.5 5 3 5 1.3 5 3.5-2.2 3.5-5 3.5-5-1.3-5-3"/></>),
};
// ShipBay staff (2026-12-18): the portal opens on Home (what clients have sent in and what is waiting to be confirmed) and Clients.
// Opening a client shows that client's own portal pages with the ShipBay-only controls switched on (me.admin), plus Billing.
const STAFF_NAV = [
  { key: 'ahome', label: 'Home', icon: Ico.home, page: AdminHome },
  { key: 'clients', label: 'My Clients', icon: Ico.admin, page: AdminClients },
  // Deals (Derek, 2026-12-21): quotes reps submit land here; the manager builds the advanced quote, VAS, storage plan and proposal.
  // Under a Manager heading (Derek, 2026-12-21).
  { group: 'Manager', ownerOnly: true },
  { key: 'deals', label: 'Deals', icon: Ico.quotes, page: DealsPage, ownerOnly: true },
];
// Under More at the foot of the menu (2026-12-19): ShipHero (replaced the ShipBay WMS) and the owner's Admin settings.
// CRM and Appt. Setting were removed.
const STAFF_MORE = [
  { key: 'shiphero', label: 'ShipHero', icon: Ico.receiving, page: ShipHeroWindow },
  { key: 'owner', label: 'Admin', icon: Ico.owner, page: Owner, ownerOnly: true },
];
// What staff see inside one client: the client's pages as the client has them, with Documents, Billing and Settings in their ShipBay form.
// A deal (Derek, 2026-12-21): opened from the Deals box on My Clients, and while a won brand is onboarding, the brand shows only
// these five, to get it set up as a real client. The deal itself (quote, storage, transfer, VAS, proposal) stays in the Deals tab.
// Contracts comes first (Derek, 2026-12-21): the rest stays grayed out until the signed MSA and Service Order & SLA are uploaded.
const DEAL_CLIENT_NAV = [
  { key: 'contracts', label: 'Contracts', icon: Ico.documents, page: DealContracts, always: true },
  { key: 'onboarding', label: 'Onboarding', icon: Ico.home, page: OrgOnboarding },
  { key: 'setup', label: 'Setup & integrations', icon: Ico.settings, page: SetupIntegrations },
  { key: 'freight', label: 'Freight & Transfers', icon: Ico.receiving, page: ClientFreight },
  { key: 'billing', label: 'Billing', icon: Ico.quotes, page: AdminClientBilling },
  { key: 'csettings', label: 'Settings', icon: Ico.settings, page: AdminClientSettings },
];
const ADMIN_CLIENT_NAV = [
  { key: 'home', label: 'Overview', icon: Ico.home, page: ClientDash },
  { key: 'corders', label: 'Orders', icon: Ico.orders, page: ClientOrdersNew },
  { key: 'products', label: 'Products', icon: Ico.skus, page: ClientProductsNew },
  { key: 'warehouse', label: 'Warehouse', icon: Ico.home, page: ClientWarehouseNew },
  { key: 'freight', label: 'Freight & Transfers', icon: Ico.receiving, page: ClientFreight },
  { key: 'returns', label: 'Returns', icon: Ico.receiving, page: ClientReturns },
  { key: 'accuracy', label: 'Accuracy', icon: Ico.compliance, page: ClientAccuracy },
  { key: 'documents', label: 'Documents', icon: Ico.documents, page: AdminClientDocuments },
  { key: 'billing', label: 'Billing', icon: Ico.quotes, page: AdminClientBilling },
  { key: 'csettings', label: 'Settings', icon: Ico.settings, page: AdminClientSettings },
];
// Setter and sales logins (CRM and Appt. Setting were removed 2026-12-19) have no screens left.
const SETTER_NAV = [];
// Sales (Derek, 2026-12-21): Home and My Clients like the owner's, covering only the rep's own prospects, deals and the brands they won.
const SALES_NAV = [
  { key: 'ahome', label: 'Home', icon: Ico.home, page: AdminHome },
  { key: 'clients', label: 'My Clients', icon: Ico.admin, page: AdminClients },
];
function DealsPage(props) { return <Quotes {...props} mode="deals" />; }
// New client pages (2026-12-16): the dashboard, Orders, Products, Warehouse, Freight, Accuracy and Settings pages show when an admin opens a brand
// with "View as client" (me.viewOnly), and for a client login whose brand has orgs.client_portal_v2 switched on (me.newPortal). Vinyl Moon is on;
// every other brand's client logins keep the earlier pages until Derek says to switch them.
const newPages = (me) => !!(me?.viewOnly || me?.newPortal || me?.admin);
const reviewed = (Old, New) => function Reviewed(props) { return newPages(props.me) ? <New {...props} /> : <Old {...props} />; };
const CLIENT_NAV = [
  { group: 'Your account' },
  { key: 'home', label: 'Overview', icon: Ico.home, page: reviewed(ClientHome, ClientDash) },
  { key: 'corders', label: 'Orders', icon: Ico.orders, page: reviewed(ClientOrders, ClientOrdersNew) },
  { key: 'products', label: 'Products', icon: Ico.skus, page: reviewed(ClientProducts, ClientProductsNew) },
  { key: 'warehouse', label: 'Warehouse', icon: Ico.home, page: reviewed(ClientWarehouse, ClientWarehouseNew) },
  { key: 'freight', label: 'Freight & Transfers', icon: Ico.receiving, page: ClientFreight, viewOnly: true },
  { key: 'returns', label: 'Returns', icon: Ico.receiving, page: ClientReturns },
  { key: 'accuracy', label: 'Accuracy', icon: Ico.compliance, page: ClientAccuracy, viewOnly: true },
  { key: 'documents', label: 'Documents', icon: Ico.documents, page: ClientDocuments },
  { key: 'csettings', label: 'Settings', icon: Ico.settings, page: ClientAlerts, viewOnly: true },
];

// An admin can open any brand's portal as the brand sees it (read-only), from the button under their name while a client is open.
// A bar across the top says whose portal is showing and takes them back.
function ViewAs({ me }) {
  const [as, setAs] = useState(null);   // { id, name }
  const pick = (o) => { setViewAsOrg(o?.id || null); setAs(o || null); };
  useEffect(() => () => setViewAsOrg(null), []);
  const [asSales, setAsSales] = useState(false);
  if (asSales) {
    // View as sales (Derek, 2026-12-21): the menu and pages a sales rep gets. Anything done here is done as yourself.
    const rep = { ...me, role: 'shipbay_sales', isStaff: false, isSetter: false, isSalesOnly: true, is_owner: false, is_sales: true };
    return (
      <>
        <div className="viewasbar"><span>Viewing the dashboard as <b>sales</b>. Anything you do here is saved as you.</span><button onClick={() => setAsSales(false)}>Back to admin</button></div>
        <Shell key="as-sales" me={rep} />
      </>
    );
  }
  if (!as) return <Shell me={me} viewAs={me?.role === 'shipbay_admin' ? pick : null} viewAsSales={me?.role === 'shipbay_admin' ? () => setAsSales(true) : null} />;
  const client = { ...me, role: 'client_admin', isStaff: false, isSetter: false, isSalesOnly: false, is_owner: false, is_sales: false, org_id: as.id, orgName: as.name, viewOnly: true, canAssemble: true };
  return (
    <>
      <div className="viewasbar"><span>Viewing <b>{as.name}</b> as the client. Read-only.</span><button onClick={() => pick(null)}>Back to admin</button></div>
      <Shell key={as.id} me={client} />
    </>
  );
}
function Shell({ me, viewAs, viewAsSales }) {
  const allowed = (n) => (!n.adminOnly || me?.role === 'shipbay_admin') && (!n.ownerOnly || me?.is_owner) && (!n.salesOnly || me?.is_sales) && (!n.viewOnly || newPages(me));
  // staff only: the client that is open, { id, name }. While one is open the menu is that client's pages.
  const [client, setClient] = useState(null);
  const inClient = !!((me?.isStaff || me?.isSalesOnly) && client);
  const clientNav = client?.deal ? DEAL_CLIENT_NAV : ADMIN_CLIENT_NAV;
  const nav = (!me ? [] : inClient ? clientNav : me.isStaff ? STAFF_NAV : me.isSetter ? SETTER_NAV : me.isSalesOnly ? SALES_NAV : CLIENT_NAV).filter(allowed);
  const more = me?.isStaff && !inClient ? STAFF_MORE.filter(allowed) : [];
  const items = [...nav, ...more].filter((n) => n.key);
  const [page, setPage] = useState(null);
  const [params, setParams] = useState({});
  const [moreOpen, setMoreOpen] = useState(false);
  const go = (key, p = {}) => { setParams(p); setPage(key); };
  const openClient = (o, key = 'home') => {
    if (!o?.id) return; const cn = o.deal ? DEAL_CLIENT_NAV : ADMIN_CLIENT_NAV;
    setClient({ id: o.id, name: o.name, deal: !!o.deal, signed: !o.deal || !!o.signed }); setParams({});
    setPage(o.deal && !o.signed ? 'contracts' : cn.some((n) => n.key === key) ? key : cn[0].key);
  };
  const contractsSigned = () => setClient((c) => (c ? { ...c, signed: true } : c));
  const closeClient = () => { setClient(null); setParams({}); setPage('clients'); };
  useEffect(() => { if (!page && items.length) setPage(window.location.hash.startsWith('#owner') && items.some((n) => n.key === 'owner') ? 'owner' : items[0].key); }, [items.length, page]);
  const active = items.find((n) => n.key === page);
  const Page = active?.page || null;
  // inside a client, the pages read and save for that client, with the ShipBay-only controls on
  const pageMe = inClient ? { ...me, org_id: client.id, orgName: client.name, admin: true, canAssemble: true, onContractsSigned: contractsSigned } : me;
  const locked = (n) => inClient && client.deal && !client.signed && !n.always;
  const showMore = moreOpen || more.some((n) => n.key === page);
  const signOut = async () => { await supabase.auth.signOut(); if (splitMode) window.location.replace(authUrl()); };

  return (
    <div className="app">
      <VersionWatch />
      <aside className="sidenav">
        <a className="logo" href="/"><img src="/brand/01-horizontal.svg" alt="shipbay." /></a>
        {inClient && <button className="ad-back" onClick={closeClient}>← All clients</button>}
        {inClient && <div className="ad-clientname">{client.name}</div>}
        {nav.map((n, i) => n.group
          ? <div key={`g${i}`} className="section">{n.group}</div>
          : <button key={n.key} className={`navitem ${page === n.key ? 'active' : ''} ${locked(n) ? 'locked' : ''}`} disabled={locked(n)} title={locked(n) ? 'Opens once the signed contracts are uploaded' : undefined} onClick={() => go(n.key)}>{n.icon}{n.label}</button>)}
        {more.length > 0 && <button className="ad-more" aria-expanded={showMore} onClick={() => setMoreOpen(!showMore)}>More <span aria-hidden="true">{showMore ? '−' : '+'}</span></button>}
        {showMore && more.map((n) => <button key={n.key} className={`navitem ${page === n.key ? 'active' : ''}`} onClick={() => go(n.key)}>{n.icon}{n.label}</button>)}
        <div className="me">
          {me && <><b>{me.full_name || me.email}</b>{me.orgName || me.email}<br /><span className="role">{me.isStaff ? 'ShipBay staff' : me.isSetter ? 'Appointment setter' : me.isSalesOnly ? 'Sales' : 'Client'}</span></>}
          <br /><button onClick={signOut}>Sign out</button>
          {viewAs && inClient && <button style={{ marginLeft: 8 }} onClick={() => viewAs(client)}>View as client</button>}
          {viewAsSales && !inClient && <button style={{ marginLeft: 8 }} onClick={viewAsSales}>View as sales</button>}
        </div>
      </aside>
      <main className="content">
        {Page && <PageHelp page={inClient ? `a_${page}` : page} review={!inClient && newPages(me)} />}
        {Page ? <div className="page-enter" key={`${client?.id || ''}${page}`}>
          <Page me={pageMe} go={go} params={params} openClient={openClient} closeClient={closeClient} />
        </div> : (
          <div className="stage">
            <div className="blank">
              <img className="mark" src="/brand/09-mark.svg" alt="" />
              <h2>Your dashboard is being set up<span className="dot">.</span></h2>
              <p>{me?.isStaff ? 'Ops screens are coming online here.' : 'Your onboarding manager will light this up as your brand goes live with shipbay.'}</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
