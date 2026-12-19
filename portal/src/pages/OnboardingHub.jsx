// Onboarding (2026-12-19): one staff screen, under Clients, for getting a brand from quote to live. Three tabs: the onboarding
// checklist per brand, Quotes, and Document review (what brands have sent in). These used to live in Admin → Sales and
// Admin → Documents review.
import { useEffect, useState } from 'react';
import Onboarding from './Onboarding';
import Quotes from './Quotes';
import Compliance from './Compliance';

const TABS = [['onboarding', 'Onboarding'], ['quotes', 'Quotes'], ['docs', 'Document review']];

export default function OnboardingHub({ me, params }) {
  const [tab, setTab] = useState(params?.tab || 'onboarding');
  useEffect(() => { if (params?.tab) setTab(params.tab); }, [params?.tab]);
  return (
    <>
      <div className="card ownertabs"><div className="tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div></div>
      {tab === 'onboarding' && <Onboarding me={me} params={params} />}
      {tab === 'quotes' && <Quotes me={me} params={params} />}
      {tab === 'docs' && <Compliance me={me} />}
    </>
  );
}
