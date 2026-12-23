// The 2.25 x 1.25 in carton label as a PDF, one page per label (iPad).
import { jsPDF } from 'jspdf';
import JsBarcode from 'jsbarcode';
export function labelPdf(code, title, sub, count) {
  const n = Math.max(1, Math.min(200, count)); const W = 2.25, H = 1.25; const d = new jsPDF({ unit: 'in', format: [W, H], orientation: 'landscape' });
  const enc = {}; JsBarcode(enc, code, { format: 'CODE128' }); const bits = enc.encodings.map((e) => e.data).join(''); const w = 1.95 / bits.length;
  const text = (t, size, y, bold) => { d.setFont('helvetica', bold ? 'bold' : 'normal'); let s = size; d.setFontSize(s); while (s > 4 && d.getTextWidth(t) > W - 0.12) d.setFontSize(s -= 0.25); d.text(t, W / 2, y, { align: 'center' }); };
  for (let i = 0; i < n; i++) {
    if (i) d.addPage([W, H], 'landscape'); text(title, 8, 0.24, true); text(sub, 7, 0.38, false);
    for (let a = 0; a < bits.length;) { if (bits[a] !== '1') { a++; continue; } let b = a; while (bits[b] === '1') b++; d.rect(0.15 + a * w, 0.45, (b - a) * w, 0.5, 'F'); a = b; }
    text(code, 8, 1.1, true);
  }
  return new File([d.output('blob')], `Labels ${code.replace(/[^\w.-]+/g, '-')}.pdf`, { type: 'application/pdf' });
}
