// Cameras — live feeds as tiles on Admin settings. A camera is a name and the https page that plays its feed.
import { useEffect, useState } from 'react';
import { supabase } from '../lib';

export default function Cameras({ say }) {
  const [cams, setCams] = useState(null); const [adding, setAdding] = useState(false);
  const [name, setName] = useState(''); const [url, setUrl] = useState(''); const [busy, setBusy] = useState(false);
  const load = async () => { const { data, error } = await supabase.from('cameras').select('*').eq('active', true).order('sort').order('created_at'); if (error) say({ kind: 'err', text: error.message }); setCams(data || []); };
  useEffect(() => { load(); }, []);
  const add = async (e) => {
    e.preventDefault(); if (busy) return;
    if (!/^https:\/\//i.test(url.trim())) return say({ kind: 'err', text: 'The feed address has to start with https://' });
    setBusy(true); const { error } = await supabase.from('cameras').insert({ name: name.trim(), embed_url: url.trim(), sort: (cams || []).length }); setBusy(false);
    if (error) return say({ kind: 'err', text: error.message }); setName(''); setUrl(''); setAdding(false); load();
  };
  const remove = async (c) => {
    if (!window.confirm(`Take ${c.name} off this page?`)) return;
    const { error } = await supabase.from('cameras').update({ active: false }).eq('id', c.id); if (error) return say({ kind: 'err', text: error.message }); load();
  };
  return (
    <>
      <div className="opsbar" style={{ marginTop: 28 }}>
        <h2 style={{ margin: 0 }}>Cameras<span className="dot">.</span></h2><div className="spacer" />
        <button className="btn-sm primary" onClick={() => setAdding((v) => !v)}>{adding ? 'Cancel' : '+ Add camera'}</button>
      </div>
      {adding && (
        <form className="card" onSubmit={add} style={{ padding: 20, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr) auto', gap: 14, alignItems: 'end', marginBottom: 14 }}>
          <div className="field" style={{ margin: 0 }}><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></div>
          <div className="field" style={{ margin: 0 }}><label>Feed address (https)</label><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required /></div>
          <button className="btn-sm primary" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
        </form>
      )}
      {cams === null ? <div className="card"><div className="empty">Loading…</div></div> : cams.length === 0 ? <div className="card"><div className="empty">No cameras yet. Once a camera is installed, add its name and feed address here and it plays on this page.</div></div> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 420px), 1fr))', gap: 14 }}>
          {cams.map((c) => (
            <div className="card" key={c.id} style={{ overflow: 'hidden' }}>
              <div style={{ aspectRatio: '16 / 9', background: '#0F1B2A' }}><iframe title={c.name} src={c.embed_url} allow="autoplay; fullscreen" allowFullScreen referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', border: 0, display: 'block' }} /></div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px' }}><b>{c.name}</b><div className="spacer" /><a className="btn-xs" href={c.embed_url} target="_blank" rel="noreferrer">Open</a><button className="btn-xs" onClick={() => remove(c)}>Remove</button></div>
            </div>))}
        </div>
      )}
    </>
  );
}
