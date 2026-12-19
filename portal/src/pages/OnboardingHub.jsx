// Onboarding (2026-12-19): one staff screen, under My Clients, for getting a signed brand live. Two tabs: the onboarding
// checklist per brand and Document review (what brands have sent in). Quotes live with the prospects on My Clients.
import { useEffect, useState } from 'react';
import Onboarding from './Onboarding';
import Compliance from './Compliance';

const TABS = [['onboarding', 'Onboarding'], ['docs', 'Document review']];

export default function OnboardingHub({ me, params }) {
  const [tab, setTab] = useState(params?.tab || 'onboarding');
  useEffect(() => { if (params?.tab) setTab(params.tab); }, [params?.tab]);
  return (
    <>
      <div className="card ownertabs"><div className="tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div></div>
      {tab === 'onboarding' && <Onboarding me={me} params={params} />}
      {tab === 'docs' && <Compliance me={me} />}
    </>
  );
}
