// White background, worked out on the iPad itself: nothing is sent anywhere until Save. The model is U2-Net "p" (Apache-2.0, 4.6 MB,
// /models/u2netp.onnx). It gives a rough outline at 320 px; the edge is then fitted to the picture itself (guided filter).
import * as ort from 'onnxruntime-web/wasm';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
const MODEL = '/models/u2netp.onnx';
/** Downloads the two big files ahead of time, so the first photo does not wait for them. */
export const fetchAhead = () => Promise.all([fetch(wasm), fetch(MODEL)].map((p) => p.then((r) => r.arrayBuffer())));
ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { wasm }; ort.env.logLevel = 'error';
let session; export const warm = () => (session ||= ort.InferenceSession.create(MODEL, { executionProviders: ['wasm'] }).catch((e) => { session = null; throw e; }));
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const ctx = (c) => c.getContext('2d', { willReadFrequently: true });
const N = 320, OUT = 1400;

function box(a, w, h, r) { // mean over a (2r+1) square, by running sums
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) { let s = 0, n = 0; const i = y * w; for (let x = -r; x < w; x++) { if (x + r < w) { s += a[i + x + r]; n++; } if (x - r - 1 >= 0) { s -= a[i + x - r - 1]; n--; } if (x >= 0) t[i + x] = s / n; } }
  for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let y = -r; y < h; y++) { if (y + r < h) { s += t[(y + r) * w + x]; n++; } if (y - r - 1 >= 0) { s -= t[(y - r - 1) * w + x]; n--; } if (y >= 0) o[y * w + x] = s / n; } }
  return o;
}
function guided(I, p, w, h, r, eps) {
  const n = I.length, mul = (a, b) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = a[i] * b[i]; return o; };
  const mI = box(I, w, h, r), mp = box(p, w, h, r), cII = box(mul(I, I), w, h, r), cIp = box(mul(I, p), w, h, r); const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) { a[i] = (cIp[i] - mI[i] * mp[i]) / (cII[i] - mI[i] * mI[i] + eps); b[i] = mp[i] - a[i] * mI[i]; }
  const ma = box(a, w, h, r), mb = box(b, w, h, r), o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = ma[i] * I[i] + mb[i]; return o;
}
function keepBig(m) { // drops specks: only the largest piece and any at least a fifth of its size stay
  const lab = new Int32Array(N * N), size = [0], st = [];
  for (let i = 0; i < N * N; i++) { if (m[i] < 0.4 || lab[i]) continue; const id = size.length; size.push(0); st.push(i); lab[i] = id;
    while (st.length) { const j = st.pop(); size[id]++; const x = j % N; for (const k of [x ? j - 1 : -1, x < N - 1 ? j + 1 : -1, j - N, j + N]) if (k >= 0 && k < N * N && !lab[k] && m[k] >= 0.4) { lab[k] = id; st.push(k); } } }
  const top = Math.max(...size); if (!top) return 0; const ok = size.map((s) => s >= top / 5); const near = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) if (lab[i] && ok[lab[i]]) { const x = i % N, y = (i / N) | 0; for (let b = Math.max(0, y - 4); b <= Math.min(N - 1, y + 4); b++) for (let a = Math.max(0, x - 4); a <= Math.min(N - 1, x + 4); a++) near[b * N + a] = 1; }
  let area = 0; for (let i = 0; i < N * N; i++) { if (!near[i]) m[i] = 0; else if (m[i] > 0.5) area++; } return area / (N * N);
}
const square = (draw) => { const c = canvas(OUT, OUT), g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, OUT, OUT); g.imageSmoothingQuality = 'high'; draw(g); return c; };
/** The picture as it is, on a white square. */
export const plain = (src) => square((g) => { const k = Math.min(OUT / src.width, OUT / src.height), w = src.width * k, h = src.height * k; g.drawImage(src, (OUT - w) / 2, (OUT - h) / 2, w, h); });
/** The product cut out and centred on white, or null when no clear product was found. */
export async function whiteBackground(src) {
  const s = await warm(); const c = canvas(N, N), g = ctx(c); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, N, N); const px = g.getImageData(0, 0, N, N).data; let top = 1; for (let i = 0; i < px.length; i += 4) top = Math.max(top, px[i], px[i + 1], px[i + 2]);
  const t = new Float32Array(3 * N * N), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225]; for (let i = 0; i < N * N; i++) for (let k = 0; k < 3; k++) t[k * N * N + i] = (px[i * 4 + k] / top - mean[k]) / std[k];
  await new Promise((r) => setTimeout(r, 30)); // let "Working" show first
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, N, N]) }); const m = Float32Array.from(out[s.outputNames[0]].data.subarray(0, N * N)); let lo = Infinity, hi = -Infinity; for (const v of m) { if (v < lo) lo = v; if (v > hi) hi = v; } for (let i = 0; i < m.length; i++) m[i] = (m[i] - lo) / (hi - lo || 1);
  const area = keepBig(m); if (area < 0.012 || area > 0.96) return null;
  const k = Math.min(1, 900 / Math.max(src.width, src.height)), w = Math.round(src.width * k), h = Math.round(src.height * k);
  const mc = canvas(N, N), mg = ctx(mc), md = mg.createImageData(N, N); for (let i = 0; i < N * N; i++) { md.data[i * 4] = m[i] * 255; md.data[i * 4 + 3] = 255; } mg.putImageData(md, 0, 0);
  const wc = canvas(w, h), wg = ctx(wc); wg.imageSmoothingQuality = 'high'; wg.drawImage(mc, 0, 0, w, h); const up = wg.getImageData(0, 0, w, h).data; wg.drawImage(src, 0, 0, w, h); const im = wg.getImageData(0, 0, w, h); const I = new Float32Array(w * h), p = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { I[i] = (0.299 * im.data[i * 4] + 0.587 * im.data[i * 4 + 1] + 0.114 * im.data[i * 4 + 2]) / 255; p[i] = up[i * 4] / 255; }
  const q = guided(I, p, w, h, Math.max(3, Math.round(w / 110)), 1e-4); let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let i = 0; i < w * h; i++) { const v = Math.min(1, Math.max(0, (Math.min(q[i], p[i] + 0.35) - 0.38) / 0.34)); im.data[i * 4 + 3] = v * 255; if (v > 0.3) { const x = i % w, y = (i / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (x1 <= x0 || y1 <= y0) return null; wg.putImageData(im, 0, 0);
  const full = canvas(src.width, src.height), fg = full.getContext('2d'); fg.drawImage(src, 0, 0); fg.globalCompositeOperation = 'destination-in'; fg.imageSmoothingQuality = 'high'; fg.drawImage(wc, 0, 0, src.width, src.height);
  const bx = x0 / k, by = y0 / k, bw = (x1 - x0 + 1) / k, bh = (y1 - y0 + 1) / k, room = OUT * 0.86, z = Math.min(room / bw, room / bh);
  return square((o) => o.drawImage(full, bx, by, bw, bh, (OUT - bw * z) / 2, (OUT - bh * z) / 2, bw * z, bh * z));
}
