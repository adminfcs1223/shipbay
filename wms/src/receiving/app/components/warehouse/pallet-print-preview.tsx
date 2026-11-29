import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Printer, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PalletLabel, type LabelData } from "./pallet-label";
import { palletLabelsPdf } from "@/lib/warehouse/pallet-label-pdf";

/** Preview stays in the app; Safari's document/share-print path is a normal user-clicked link. */
/**
 * Guided mode (onOpened given): "Open printable PDF" opens a window synchronously in the tap (Safari user activation),
 * detaches its opener, navigates it to the PDF and reports onOpened only once that window is still open and showing
 * the PDF. Blocked/closed/failed windows show a retry. Save PDF is a plain download and never reports onOpened.
 * If the window stays blank (a browser with no inline PDF viewer downloads the PDF instead), the same window gets a
 * printable page built only from DOM clones of the labels rendered below (same renderer, IDs and barcodes, no HTML
 * strings), 4×6 print CSS and an explicit Print button; onOpened fires only once that page is verified in the window.
 * Without onOpened (ordinary label flows) the links behave exactly as before.
 */
const PRINT_CSS = "@page{size:4in 6in;margin:0}html,body{margin:0;background:#fff}.print-bar{display:flex;gap:12px;padding:12px;font:600 18px system-ui}"
  + ".print-bar button,.print-bar a{padding:10px 18px;border-radius:12px;border:1px solid #888;background:#fff;color:#000;text-decoration:none}"
  + ".pallet-label{margin:12px auto}@media print{.print-bar{display:none}.pallet-label{margin:0;break-after:page}}";
/** Fills a same-origin blank window with a printable copy of the rendered labels; true only when verified. */
function writePrintableFallback(win: Window, source: HTMLElement | null, count: number, pdfUrl: string): boolean {
  if (!source) return false;
  const doc = win.document;
  doc.open(); doc.write("<!doctype html><html><head><meta charset=\"utf-8\"><title>Pallet labels</title></head><body></body></html>"); doc.close();
  for (const n of Array.from(document.querySelectorAll("style, link[rel=stylesheet]"))) doc.head.appendChild(doc.importNode(n, true));
  const css = doc.createElement("style"); css.textContent = PRINT_CSS; doc.head.appendChild(css);
  const bar = doc.createElement("div"); bar.className = "print-bar";
  const print = doc.createElement("button"); print.type = "button"; print.textContent = "Print"; print.addEventListener("click", () => win.print());
  const save = doc.createElement("a"); save.href = pdfUrl; save.download = "shipbay-pallet-labels.pdf"; save.textContent = "Save PDF";
  bar.append(print, save); doc.body.appendChild(bar);
  for (const a of Array.from(source.querySelectorAll("article.pallet-label"))) doc.body.appendChild(doc.importNode(a, true));
  const got = Array.from(doc.querySelectorAll("article.pallet-label"));
  return !win.closed && got.length === count && got.every((a) => a.querySelector("svg[role=img]")) && !!doc.querySelector(".print-bar button");
}
/**
 * Guided "Save Pallet Label": a real file download of the server-built PDF (named PAL-xxxx.pdf) via a detached
 * download link — never window.open or a navigation of this tab — plus Share / Save to Files where the browser
 * supports sharing files (iPad). Saving never reports onOpened: a saved file is not a printed label.
 */
function GuidedSave({ load }: { load: () => Promise<File> }) {
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => { let on = true; load().then((f) => { if (on) setFile(f); }).catch((e: unknown) => { if (on) setErr(e instanceof Error ? e.message : "The label file couldn't be prepared."); }); return () => { on = false; }; }, [load]);
  const canShare = !!file && typeof navigator !== "undefined" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  const download = () => {
    if (!file) return;
    const u = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = u; a.download = file.name; a.rel = "noopener"; a.target = "_blank"; a.style.display = "none";
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(u), 60_000);
    setSaved(`${file.name} saved to Downloads.`);
  };
  const share = () => { if (file) void navigator.share({ files: [file], title: file.name }).then(() => setSaved(`${file.name} shared.`)).catch(() => undefined); };
  return (
    <>
      <Button variant="outline" disabled={!file} onClick={download} data-testid="save-pallet-label"><Download className="mr-2 h-4 w-4" />{file ? "Save Pallet Label" : err ? "Label file unavailable" : "Preparing label file…"}</Button>
      {canShare ? <Button variant="outline" onClick={share}><Share className="mr-2 h-4 w-4" />Share / Save to Files</Button> : null}
      {err ? <p role="alert" className="w-full text-destructive">{err}</p> : null}
      {saved ? <p role="status" className="w-full text-muted-foreground">{saved} Saving isn't printing — print and attach the label too.</p> : null}
    </>
  );
}

export function PalletPrintPreview({ labels, onClose, onOpened, saveFile }: { labels: LabelData[]; onClose: () => void; onOpened?: () => void; saveFile?: () => Promise<File> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [openState, setOpenState] = useState<"idle" | "opening" | "opened" | "failed">("idle");
  const labelsRef = useRef<HTMLDivElement>(null);
  const openGuided = () => {
    if (!url) return;
    let w: Window | null = null;
    try { w = window.open("", "_blank"); } catch { w = null; }
    if (!w) { setOpenState("failed"); return; }
    try { w.opener = null; w.location.href = url; } catch { try { w.close(); } catch { /* ignore */ } setOpenState("failed"); return; }
    setOpenState("opening");
    const win = w;
    const started = Date.now();
    const check = () => {
      let shown = false;
      try { if (win.closed) { setOpenState("failed"); return; } shown = win.location.href === url; } catch { shown = false; }
      if (shown) { setOpenState("opened"); onOpened?.(); return; }
      if (Date.now() - started > 3000) {
        let ok = false;
        try { ok = win.location.href === "about:blank" && writePrintableFallback(win, labelsRef.current, labels.length, url); } catch { ok = false; }
        if (ok) { setOpenState("opened"); onOpened?.(); } else { try { win.close(); } catch { /* ignore */ } setOpenState("failed"); }
        return;
      }
      window.setTimeout(check, 150);
    };
    window.setTimeout(check, 150);
  };
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    void palletLabelsPdf(labels).then((bytes) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
      setUrl(objectUrl);
    }).catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : "Label document could not be prepared."); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [labels]);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle><Printer className="mr-2 inline h-5 w-5" />Pallet label preview</DialogTitle>
          <DialogDescription>{labels.length} saved label{labels.length === 1 ? "" : "s"} · 4 × 6 in</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        {url ? (
          <div className="flex flex-wrap gap-2">
            {onOpened ? (
              <Button onClick={openGuided} disabled={openState === "opening"}><ExternalLink className="mr-2 h-4 w-4" />{openState === "failed" ? "Try opening again" : "Open printable PDF"}</Button>
            ) : (
              <Button asChild><a href={url} target="_blank" rel="noopener"><ExternalLink className="mr-2 h-4 w-4" />Open printable PDF</a></Button>
            )}
            {saveFile ? <GuidedSave load={saveFile} /> : <Button variant="outline" asChild><a href={url} download="shipbay-pallet-labels.pdf"><Download className="mr-2 h-4 w-4" />Save PDF</a></Button>}
          </div>
        ) : !error ? <p role="status">Preparing printable document…</p> : null}
        {onOpened && openState === "failed" ? <p role="alert" className="text-destructive">The label didn't open. Allow pop-ups for this site, then tap Try opening again.</p> : null}
        {onOpened && openState === "opened" ? <p role="status" className="text-ok">Label opened. Print it, then close this window.</p> : null}
        <div ref={labelsRef} className="space-y-4 overflow-x-auto bg-muted p-2">
          {labels.map((d) => <PalletLabel key={d.code} d={d} />)}
        </div>
      </DialogContent>
    </Dialog>
  );
}