// Client Accuracy: checks what ShipBay reports for each product (shipped + transferred + on hand) against what was
// delivered to us, and shows the packing slip count beside it. The sums are in accuracy.js; this page only draws them.
import { num, useAccuracy } from '../clientKit';
import { pct, ACCURACY_AUDIT } from '../accuracy';

const signed = (v) => (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${num(Math.abs(v))}`);
const tone = (m) => (m == null ? 'muted' : m >= 1 ? 'ok' : m >= 0.98 ? 'warn' : 'bad');
const Cells = ({ r }) => (<><td className="n">{num(r.expected)}</td><td className="n">{num(r.delivered)}</td><td className="n">{num(r.shipped)}</td><td className="n">{num(r.transferred)}</td><td className="n">{num(r.onHand)}</td><td className="n"><b>{num(r.reported)}</b></td></>);

function Audit() {
  return (
    <>
      <div className="cv-head">
        <div><h1>Accuracy<span className="dot">.</span></h1></div>
        <div className="cv-ticker"><div><b>---</b><small>Accuracy</small></div></div>
      </div>
      <div className="card"><div className="cv-audit"><b>We are performing an accuracy audit.</b><span>You’ll be made aware when it is ready.</span></div></div>
    </>
  );
}

export default function ClientAccuracy(props) { return ACCURACY_AUDIT ? <Audit /> : <Worked {...props} />; }

function Worked({ me }) {
  const org = me?.org_id;
  const { a, err } = useAccuracy(org);
  if (!org) return <div className="card"><div className="empty">This login is not attached to a brand.</div></div>;
  const pool = a?.pool; const none = a && a.single.length === 0 && !pool;
  return (
    <>
      <div className="cv-head">
        <div><h1>Accuracy<span className="dot">.</span></h1></div>
        <div className="cv-ticker">
          <div><b className={a ? `cv-acc ${tone(a.accuracy)}` : ''}>{a ? pct(a.accuracy) : '—'}</b><small>Accuracy</small></div>
          <div><b>{a ? num(a.expected) : '—'}</b><small>Units expected</small></div>
          <div><b>{a ? num(a.delivered) : '—'}</b><small>Units delivered</small></div>
          <div><b>{a ? num(a.reported) : '—'}</b><small>Units reported</small></div>
        </div>
      </div>
      {err && <div className="msg err">{err}</div>}
      {a?.capped && <div className="msg warn">This account has more orders than the page reads at once, so the figure covers the first 20,000.</div>}

      {!a ? (!err && <div className="card"><div className="empty">Loading…</div></div>) : none ? (
        <div className="card"><div className="empty">No delivery has a product count yet, so there is nothing to check against.</div></div>
      ) : (
        <div className="cv-stack">
          <div className="card">
            <div className="cardhead"><h3>How it adds up</h3></div>
            <div className="cv-sum">
              <div><b>{num(a.delivered)}</b><small>Units delivered</small></div>
              <i>less</i>
              <div className={a.off ? 'hot' : ''}><b>{num(a.off)}</b><small>Units off</small></div>
              <i>gives</i>
              <div><b className={`cv-acc ${tone(a.accuracy)}`}>{pct(a.accuracy)}</b><small>Accuracy</small></div>
            </div>
            <div className="cv-meter" aria-hidden="true"><span className={tone(a.accuracy)} style={{ width: `${Math.round((a.accuracy || 0) * 1000) / 10}%` }} /></div>
          </div>

          <div className="card">
            <div className="cardhead"><h3>By product</h3></div>
            <div className="tablewrap"><table className="ordertable cv-table cv-acctable">
              <thead><tr><th>Product</th><th className="n">Expected</th><th className="n">Delivered</th><th className="n">Shipped</th><th className="n">Transferred</th><th className="n">On hand</th><th className="n">Reported</th><th className="n">Difference</th><th className="n">Match</th></tr></thead>
              <tbody>
                {pool && (<>
                  {pool.rows.map((r) => <tr key={r.sku_id} className="grouped"><td><b>{r.name}</b><small>{r.sku}</small></td><Cells r={r} /><td className="n cv-zero">—</td><td className="n cv-zero">—</td></tr>)}
                  {pool.unsplit.map((u, i) => (
                    <tr key={`u${i}`} className="grouped"><td><b>{u.name}</b><small>{u.order && u.order !== u.name ? `${u.order} · ` : ''}not split by product</small></td>
                      <td className="n cv-zero">—</td><td className="n cv-zero">—</td><td className="n">{u.transfer ? '0' : num(u.qty)}</td><td className="n">{u.transfer ? num(u.qty) : '0'}</td><td className="n cv-zero">—</td><td className="n"><b>{num(u.qty)}</b></td><td className="n cv-zero">—</td><td className="n cv-zero">—</td></tr>))}
                  <tr className="total"><td><b>Checked together</b></td><td className="n cv-zero">—</td><td className="n"><b>{num(pool.delivered)}</b></td><td className="n cv-zero">—</td><td className="n cv-zero">—</td><td className="n cv-zero">—</td><td className="n"><b>{num(pool.reported)}</b></td>
                    <td className={`n ${pool.diff ? 'cv-down' : ''}`}>{signed(pool.diff)}</td><td className="n"><span className={`statuspill ${tone(pool.match)}`}>{pct(pool.match)}</span></td></tr>
                </>)}
                {a.single.map((r) => (
                  <tr key={r.sku_id}><td><b>{r.name}</b><small>{r.sku}</small></td><Cells r={r} />
                    <td className={`n ${r.diff ? 'cv-down' : ''}`}>{signed(r.diff)}</td><td className="n"><span className={`statuspill ${tone(r.match)}`}>{pct(r.match)}</span></td></tr>))}
              </tbody>
            </table></div>
            {pool && <p className="cv-note pad">{pool.rows.length ? 'Units shipped without a product named are checked together with the products that fall short of what was delivered.' : 'Units shipped without a product named have no delivery to be checked against.'}</p>}
          </div>

          {a.left.length > 0 && (
            <div className="card">
              <div className="cardhead"><h3>Not in the figure</h3><span className="cv-sub">No packing slip count on file</span></div>
              <div className="tablewrap"><table className="ordertable cv-table">
                <thead><tr><th>Product</th><th className="n">Shipped</th><th className="n">Transferred</th><th className="n">On hand</th></tr></thead>
                <tbody>{a.left.map((r) => <tr key={r.sku_id}><td><b>{r.name}</b><small>{r.sku}</small></td><td className="n">{num(r.shipped)}</td><td className="n">{num(r.transferred)}</td><td className="n">{num(r.onHand)}</td></tr>)}</tbody>
              </table></div>
            </div>)}
        </div>
      )}
    </>
  );
}
