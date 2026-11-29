import { PDFDocument, StandardFonts } from "pdf-lib";
import { code128Bars, code128Width } from "@/lib/barcode/code128";
import type { LabelData } from "@/components/warehouse/pallet-label";

/** Standalone 4×6 document: no page styles, login URL, popup timer or receiving mutation. */
export async function palletLabelsPdf(labels: LabelData[]): Promise<Uint8Array> {
  if (!labels.length) throw new Error("No saved pallet labels are available yet.");
  const unique = [...new Map(labels.map((l) => [l.code, l])).values()];
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  const safe = (value: string) => value.replace(/[^\x20-\x7e]/g, "-");
  for (const d of unique) {
    const page = pdf.addPage([288, 432]);
    const text = (value: string, y: number, size = 12, font = regular) => {
      const s = safe(value);
      const clipped = s.length > 42 ? s.slice(0, 39) + "..." : s;
      page.drawText(clipped, { x: 15, y, size, font, maxWidth: 258 });
    };
    text("SOULED WORLDWIDE", 403, 14, bold);
    text(d.code, 356, 34, bold);
    if (d.position) text(`Pallet ${d.position.index} of ${d.position.of}`, 334, 12, bold);
    const scale = 258 / (code128Width(d.code) + 24);
    for (const [x, width] of code128Bars(d.code, 12)) page.drawRectangle({ x: 15 + x * scale, y: 224, width: width * scale, height: 90 });
    text(d.code, 205, 14, mono);
    text(`PO: ${d.poRefs.join(", ") || "-"}`, 175);
    text(`Units: ${d.items.reduce((n, i) => n + i.quantity, 0)}`, 155);
    text(`Created: ${d.createdAt.slice(0, 10)}`, 135);
    d.items.slice(0, 6).forEach((i, n) => text(`${i.item_ref}   ${i.quantity}`, 111 - n * 14, 10, mono));
    if (d.items.length > 6) text(`+ ${d.items.length - 6} more items`, 22, 9);
    text("Scan the permanent ID for the current location.", 8, 8);
  }
  pdf.setTitle(unique.length === 1 ? `ShipBay ${unique[0]?.code} label` : "ShipBay pallet labels");
  return pdf.save();
}