// Client Freight: where a brand will quote, book and track pallet freight through ShipBay's Unishippers account.
// Not connected yet: nothing here quotes, books or charges. It says so plainly and points to the brand's ShipBay team.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';
import { Glyph } from '../clientKit';

const STEPS = [['Quote', 'Enter where the pallets are going, how many and how heavy, and see carrier prices side by side.'],
  ['Book', 'Pick a carrier, get the bill of lading and schedule the pickup from our dock.'],
  ['Track', 'Follow each freight shipment here until it is delivered.']];

export default function ClientFreight({ me }) {
  const org = me?.org_id; const [team, setTeam] = useState(null);
  useEffect(() => { if (org) supabase.from('orgs').select('id, sales_rep, ops_manager').eq('id', org).maybeSingle().then(({ data }) => setTeam(data || {})); }, [org]);
  return (
    <>
      <div className="cv-head">
        <div><h1>Freight<span className="dot">.</span></h1></div>
        <div className="cv-ticker"><div><b>0</b><small>Freight shipments</small></div></div>
      </div>
      <div className="card cv-freight">
        <div className="top"><div className="cv-badge quiet">{Glyph.truck}</div><div><div className="cv-kicker quiet">Not connected yet</div><h2>Freight booking is being set up</h2></div></div>
        <ol className="cv-fsteps">{STEPS.map(([h, p], i) => <li key={h}><i>{i + 1}</i><b>{h}</b><span>{p}</span></li>)}</ol>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <div className="cardhead"><h3>Need freight moved now</h3></div>
        <div className="cv-people">
          <div><b>Ask your ShipBay team for a freight quote</b><small>{[team?.ops_manager, team?.sales_rep].filter(Boolean).join(' or ') || 'Your account manager'} will quote and book it for you.</small></div>
        </div>
      </div>
    </>
  );
}
