// Staff: add or change a product's picture. Pictures go in the private product-photos bucket under the brand's id and the
// path is kept on skus.image_url; the brand's Products, Overview and Warehouse pages show them.
import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './lib';
import { num, Pic, usePics, PHOTO_BUCKET } from './clientKit';

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const norm = (s) => String(s || '').toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '');
// Shrink to 1,200 px on the long side and save as JPEG so a phone photo loads fast in the grid.
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.86));
    if (blob) return { body: blob, type: 'image/jpeg', ext: 'jpg' };
  } catch { /* fall through to the file as it is */ }
  return { body: file, type: file.type, ext: file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg' };
}

export default function ProductPhotos({ orgId }) {
  const [rows, setRows] = useState(null); const [q, setQ] = useState(''); const [only, setOnly] = useState('all'); const [busy, setBusy] = useState(null); const [msg, setMsg] = useState(null); const [over, setOver] = useState(false);
  const one = useRef(null); const many = useRef(null); const target = useRef(null);
  const load = async () => {
    if (!orgId) return;
    const [sk, lv] = await Promise.all([
      supabase.from('skus').select('id, sku, name, image_url, active').eq('org_id', orgId).eq('active', true).order('sku'),
      supabase.from('inventory_levels').select('sku_id, on_hand').eq('org_id', orgId),
    ]);
    if (sk.error) return setMsg({ kind: 'err', text: sk.error.message });
    const on = new Map((lv.data || []).map((l) => [l.sku_id, Number(l.on_hand || 0)]));
    setRows((sk.data || []).map((s) => ({ ...s, on_hand: on.get(s.id) || 0 })).sort((a, b) => (b.on_hand > 0) - (a.on_hand > 0)));
  };
  useEffect(() => { setRows(null); setMsg(null); load(); }, [orgId]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pics = usePics(rows);
  const withPic = (rows || []).filter((r) => r.image_url).length;
  const list = useMemo(() => (rows || []).filter((r) => (only === 'all' || !r.image_url) && (!q || `${r.sku} ${r.name}`.toLowerCase().includes(q.toLowerCase()))), [rows, q, only]);

  const put = async (sku, file) => {
    if (!TYPES.includes(file.type)) return `${file.name}: use a JPG, PNG or WebP picture.`;
    if (file.size > 15 * 1024 * 1024) return `${file.name}: that file is over 15 MB.`;
    const img = await shrink(file);
    if (img.body.size > 5 * 1024 * 1024) return `${file.name}: still over 5 MB after shrinking.`;
    const path = `${orgId}/${sku.id}-${Date.now()}.${img.ext}`;
    const up = await supabase.storage.from(PHOTO_BUCKET).upload(path, img.body, { contentType: img.type, upsert: false });
    if (up.error) return `${file.name}: ${up.error.message}`;
    const { data, error } = await supabase.from('skus').update({ image_url: path }).eq('id', sku.id).eq('org_id', orgId).select('id');
    if (error || !data?.length) return `${file.name}: ${error?.message || 'the product could not be updated.'}`;
    setRows((all) => all.map((r) => (r.id === sku.id ? { ...r, image_url: path } : r)));
    return null;
  };
  const pickOne = (sku) => { target.current = sku; one.current?.click(); };
  const onOne = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; const sku = target.current; if (!file || !sku) return;
    setBusy(sku.id); setMsg(null); const bad = await put(sku, file); setBusy(null);
    setMsg(bad ? { kind: 'err', text: bad } : { kind: 'ok', text: `Picture saved for ${sku.name}.` });
  };
  // Several at once: a file is matched to the product whose SKU code is its file name (vm135-std.jpg), or starts it.
  const onMany = async (files) => {
    const all = [...(files || [])]; if (!all.length || !rows) return;
    setBusy('many'); setMsg(null); const done = []; const missed = []; const bad = [];
    const bySku = [...rows].sort((a, b) => norm(b.sku).length - norm(a.sku).length);
    for (const file of all) {
      const n = norm(file.name); const sku = bySku.find((r) => norm(r.sku) && n === norm(r.sku)) || bySku.find((r) => norm(r.sku).length >= 4 && n.startsWith(norm(r.sku)));
      if (!sku) { missed.push(file.name); continue; }
      const err = await put(sku, file); if (err) bad.push(err); else done.push(sku.sku);
    }
    setBusy(null);
    const parts = [`${done.length} ${done.length === 1 ? 'picture' : 'pictures'} saved.`];
    if (missed.length) parts.push(`No product matched: ${missed.join(', ')}. Name the file with the SKU code, or add it on the product below.`);
    if (bad.length) parts.push(bad.join(' '));
    setMsg({ kind: missed.length || bad.length ? 'err' : 'ok', text: parts.join(' ') });
  };

  if (!orgId) return null;
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="cardhead">
        <h3>Product pictures</h3><span className="tag">{rows ? `${num(withPic)} of ${num(rows.length)} have one` : ''}</span>
        <div className="spacer" />
        <input className="cv-search" placeholder="Search SKU or name…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="cv-seg" role="group" aria-label="Which products"><button aria-pressed={only === 'all'} onClick={() => setOnly('all')}>All</button><button aria-pressed={only === 'none'} onClick={() => setOnly('none')}>No picture yet</button></div>
      </div>
      {msg && <div className={`msg ${msg.kind}`} style={{ margin: '12px 20px 0' }}>{msg.text}</div>}
      <div className={`cv-drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onMany(e.dataTransfer.files); }}>
        <b>{busy === 'many' ? 'Saving pictures…' : 'Drop pictures here'}</b>
        <span>Name each file with its SKU code and it goes on that product.</span>
        <button className="btn-sm" disabled={!!busy} onClick={() => many.current?.click()}>Choose files</button>
      </div>
      <input ref={many} type="file" accept={TYPES.join(',')} multiple hidden onChange={(e) => { const f = [...e.target.files]; e.target.value = ''; onMany(f); }} />
      <input ref={one} type="file" accept={TYPES.join(',')} hidden onChange={onOne} />
      {rows === null ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">{q ? 'No products match.' : 'Every product has a picture.'}</div> : (
        <div className="cv-photos">{list.map((r) => (
          <div key={r.id} className="cv-ptile">
            <Pic src={pics[r.id]} />
            <b>{r.name}</b><small>{r.sku} · {num(r.on_hand)} on hand</small>
            <button className="btn-xs" disabled={!!busy} onClick={() => pickOne(r)}>{busy === r.id ? 'Saving…' : r.image_url ? 'Change picture' : 'Add picture'}</button>
          </div>))}
        </div>)}
    </div>
  );
}
