import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ItemPhoto } from "@/components/item-photo";
import { blankProduct, ProductForm, seedFromTyped } from "@/components/product-form";
import { nexusPalletsAt, nexusPlace } from "@/lib/nexus/nexus.functions";
import type { MovementInput } from "@/lib/nexus/read.server";
import { PRODUCTION_ZONE, isZoneStatus, type ZoneStatus } from "@/lib/nexus/production-map";
import type { Product, PurchaseOrder } from "@/lib/domain/types";
import { validatePalletItems } from "@/lib/domain/warehouse";
import { useStore } from "@/lib/store";
import { createPallet } from "@/lib/warehouse/api";
import { useWarehouse } from "@/lib/warehouse/use-warehouse";
import { ScanField } from "@/components/fbm/scan-field";
import { ProductionWarehouseMap } from "@/components/nexus/production-warehouse-map";
import type { Catalog } from "@/lib/domain/item-photo";
import { isPlacedSpot } from "@/lib/receiving/guided-rules";
import { AwaitingPutAway } from "./awaiting-putaway";
import { cn } from "@/lib/utils";

interface LivePalletListProps {
  pallets: {
    id: string;
    pallet_code: string;
    po_number?: string | null;
    created_at?: string | null;
    items: { item_ref: string; quantity: number }[];
  }[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  staff?: boolean;
  staffProducts?: Catalog;
  initialPallet?: string;
  /** Guided receiving: only this pallet, only RCV-OUT (inbound) → numbered/staging spot, no release or zone changes. */
  guided?: { onApplied: (to?: string) => void };
}

interface ItemRow {
  id: number;
  search: string;
  productId: string;
  quantity: string;
}
const blankRow = (id: number): ItemRow => ({ id, search: "", productId: "", quantity: "" });

const normalize = (value: string | null | undefined) => (value ?? "").trim().toUpperCase();
const referenceFor = (product: Product) => normalize(product.asin || product.sku || product.upc);
const nameFor = (product: Product) => product.displayName || product.title || product.amazonTitle;
const keysFor = (product: Product) =>
  [product.asin, product.sku, ...(product.skus ?? []), product.upc].map(normalize).filter(Boolean);

export function LivePallets(props: LivePalletListProps) {
  return props.staff ? <PalletList {...props} /> : <OwnerLivePallets {...props} />;
}

function OwnerLivePallets(props: LivePalletListProps) {
  const { data, dataMode, role } = useStore();
  const warehouse = useWarehouse();
  const [creating, setCreating] = useState(false);
  const [createdCode, setCreatedCode] = useState("");
  const liveOwner = role === "owner" && dataMode === false && !data.settings.demoMode;
  return (
    <PalletList
      {...props}
      products={liveOwner ? data.products : undefined}
      purchaseOrders={data.purchaseOrders}
      purchaseOrdersByPallet={
        new Map(
          [...warehouse.receiptsByPallet].map(([id, receipts]) => [
            id,
            receipts.flatMap((receipt) => (receipt.po_number ? [receipt.po_number] : [])),
          ]),
        )
      }
      actions={
        liveOwner ? (
          <>
            <Button
              type="button"
              size="sm"
              disabled={props.loading || props.error}
              onClick={() => {
                setCreatedCode("");
                setCreating(true);
              }}
            >
              <Plus className="mr-1 size-4" /> Add pallet
            </Button>
            {createdCode ? (
              <p role="status" className="text-sm">
                {createdCode} created and awaiting placement.
              </p>
            ) : null}
            {creating ? (
              <CreateLivePallet
                products={data.products}
                onClose={() => setCreating(false)}
                onCreated={(code) => {
                  setCreating(false);
                  setCreatedCode(code);
                  props.onRetry();
                }}
                onCheckList={props.onRetry}
              />
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

function PalletList({
  pallets,
  loading,
  error,
  onRetry,
  staff,
  staffProducts,
  initialPallet,
  guided,
  products,
  purchaseOrders,
  purchaseOrdersByPallet,
  actions,
}: LivePalletListProps & {
  products?: Product[] | undefined;
  purchaseOrders?: PurchaseOrder[];
  purchaseOrdersByPallet?: Map<string, string[]>;
  actions?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [selectedCode, setSelectedCode] = useState(initialPallet ?? "");
  useEffect(() => {
    if (initialPallet) setSelectedCode(initialPallet);
  }, [initialPallet]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const scanId = useId();
  const [release, setRelease] = useState(false);
  const [zoneStatus, setZoneStatus] = useState<ZoneStatus | "">("");
  const [target, setTarget] = useState<string>();
  const [confirmedFor, setConfirmedFor] = useState("");
  const confirmationId = useId();
  const confirmationInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const guidedAccepted = useRef(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const outstandingTo = useRef<string | null>(null);
  const client = useQueryClient();
  const sorted = [...pallets].sort(
    (a, b) =>
      (b.created_at ?? "").localeCompare(a.created_at ?? "") ||
      b.pallet_code.localeCompare(a.pallet_code, undefined, { numeric: true }),
  );
  const selected = sorted.find((pallet) => normalize(pallet.pallet_code) === normalize(selectedCode));
  const shown = sorted.filter(
    (pallet) => normalize(pallet.pallet_code).includes(normalize(query)) || pallet.id === selected?.id,
  );
  const call = useServerFn(nexusPlace);
  const lookup = useQuery({
    queryKey: ["nexus", "production-pallet", selected?.id],
    queryFn: () => call({ data: { mode: "status", palletId: selected!.id } }),
    enabled: !!selected,
    retry: false,
    staleTime: 0,
  });
  const location = !lookup.isError && lookup.data?.ok && lookup.data.state === "status" ? lookup.data : null;
  const operation = location?.operation;
  const outstanding =
    operation && ["prepared", "sending", "uncertain", "review"].includes(operation.state) ? operation : null;
  const movement = useMutation({
    mutationFn: (data: MovementInput) => call({ data }),
    onSuccess: (result, request) => {
      if (result.ok && result.state === "operation") {
        const outcome = result.operation;
        if (!outcome) return;
        if (outcome.state === "applied") {
          if (guided) {
            setTarget(undefined);
            setConfirmedFor("");
            setConfirmOpen(false);
            setNotice(undefined);
            // The parent advances after its green confirmation; refreshing it now would unmount that confirmation.
            guidedAccepted.current = true;
            guided.onApplied(request.mode === "submit" ? (request.to ?? undefined) : (outstandingTo.current ?? undefined));
            return;
          }
          setSelectedCode("");
          setTarget(undefined);
          setRelease(false);
          setZoneStatus("");
          setConfirmedFor("");
          setNotice({ text: "Movement confirmed by Nexus." });
          return;
        }
        if (guided) {
          // Floor language for employees; the journal keeps the exact request, so Confirm Placement re-checks it safely.
          setConfirmOpen(false);
          setNotice({
            error: true,
            text:
              outcome.state === "refused" || outcome.state === "not_applied"
                ? outcome.code === "location_full"
                  ? "That spot is taken. Choose another spot."
                  : "Not placed. Check the pallet and the spot, then try again."
                : outcome.state === "review"
                  ? "Needs a manager. Leave the pallet where it is."
                  : "Not confirmed yet. Leave the pallet there and tap Confirm Placement.",
          });
          return;
        }
        if (outcome.state === "refused" || outcome.state === "not_applied") {
          setNotice({
            error: true,
            text:
              outcome.code === "location_full"
                ? "Nexus reports this position is occupied. Choose another destination."
                : "Nexus declined the movement. Check the pallet and verify the destination again.",
          });
          return;
        }
        setNotice({ text: "Nexus has not confirmed this movement. Check the pending request below." });
      } else if (!result.ok) {
        if (guided) setConfirmOpen(false);
        setNotice({ error: true, text: guided ? "Couldn't place the pallet. Check the spot and try again." : result.message });
      }
    },
    onError: () => {
      if (guided) setConfirmOpen(false);
      setNotice({ error: true, text: guided ? "No answer yet. Leave the pallet there and tap Confirm Placement." : "Movement could not be confirmed. Check Nexus before retrying." });
    },
    onSettled: async (_result, _error, request) => {
      try {
        await Promise.all([
          client.invalidateQueries({ queryKey: ["nexus", "production-pallet", request.palletId] }),
          client.invalidateQueries({ queryKey: ["nexus", "production-warehouse-map"] }),
          client.invalidateQueries({ queryKey: ["nexus", "production-position-pallets"] }),
          guidedAccepted.current ? undefined : onRetry(),
        ]);
      } finally {
        guidedAccepted.current = false;
        submitting.current = false;
      }
    },
  });
  const changeTarget = (code: string) => {
    if (submitting.current) return;
    if (guided && !isPlacedSpot(code)) {
      setNotice({ error: true, text: "Choose an open numbered position (P-01 to P-66) or staging spot." });
      return;
    }
    setTarget(code);
    setRelease(false);
    setZoneStatus("");
    setConfirmedFor("");
    setNotice(undefined);
  };
  const poNumbers = selected
    ? [
        ...new Set([
          ...(purchaseOrdersByPallet?.get(selected.id) ?? []),
          ...(selected.po_number ? [selected.po_number] : []),
        ]),
      ]
    : [];
  const choose = (code: string) => {
    if (submitting.current) return;
    if (guided && normalize(code) !== normalize(initialPallet)) return;
    setSelectedCode(code);
    setRelease(false);
    setZoneStatus("");
    setConfirmedFor("");
    setNotice(undefined);
    setQuery("");
    setScanError("");
  };
  const scan = (code: string) => {
    const match = sorted.find((pallet) => normalize(pallet.pallet_code) === normalize(code));
    if (!match) {
      setScanError("No matching Souled pallet.");
      return;
    }
    choose(match.pallet_code);
    setScanning(false);
  };
  return (
    <section className="space-y-3" aria-label="Warehouse pallets and locations">
      <ProductionWarehouseMap
        compact={!!guided}
        onSelectPosition={changeTarget}
        selectionLocked={movement.isPending}
        palletPanel={({ code, zonePallets, zoneOpen, openForMovement, occupiedBySouled }) => {
          const destination = target === code ? code : undefined;
          const enteringZone = !release && destination === PRODUCTION_ZONE;
          const action = release ? "release" : location?.current ? "move" : "assign";
          const valid =
            !!selected &&
            !!location &&
            !location.legacy &&
            (!guided ||
              !!outstanding ||
              (location.current === PRODUCTION_ZONE &&
                location.currentZoneStatus === "inbound" &&
                !release &&
                isPlacedSpot(destination))) &&
            !lookup.isFetching &&
            !movement.isPending &&
            (outstanding
              ? outstanding.state !== "review"
              : release
                ? !!location.current
                : !!destination &&
                  !!location.destinations.includes(destination) &&
                  (enteringZone
                    ? zoneOpen && isZoneStatus(zoneStatus) && location.currentZoneStatus !== zoneStatus
                    : openForMovement && location.current !== destination));
          const confirmKey = JSON.stringify([
            selected?.id,
            location?.current,
            destination,
            zoneStatus,
            release,
            outstanding?.id,
          ]);
          const confirmed = confirmedFor === confirmKey;
          const verifyText = outstanding
            ? "I verified the physical pallet and the pending movement."
            : release
              ? "I verified that the pallet was physically removed."
              : enteringZone
                ? "I verified the pallet is in Receiving / Outbound and selected its status."
                : "I verified the destination was clear and placed the pallet there.";
          const submit = () => {
            if (!valid || !selected || !location || submitting.current) return;
            if (!confirmed) {
              confirmationInput.current?.focus();
              setNotice({ error: true, text: "Confirm the physical location using the checkbox below." });
              return;
            }
            submitting.current = true;
            setConfirmedFor("");
            setNotice(undefined);
            if (outstanding) {
              movement.mutate({ mode: "retry", palletId: selected.id, requestId: outstanding.id, confirmed: true });
            } else {
              movement.mutate({
                mode: "submit",
                palletId: selected.id,
                requestId: crypto.randomUUID(),
                action,
                from: location.current,
                to: release ? null : destination!,
                confirmation: release ? "removed" : enteringZone ? "zone_handled" : "destination_clear",
                ...(enteringZone && isZoneStatus(zoneStatus) ? { zoneStatus } : {}),
              });
            }
          };
          if (guided) {
            outstandingTo.current = outstanding?.to ?? null;
            const dest = outstanding?.to ?? destination;
            return (
              <section aria-label="Place pallet" className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-4">
                <div className="flex items-center gap-3">
                  <span className="rounded-full bg-muted px-3 py-1 font-mono text-lg font-semibold">{selected?.pallet_code ?? initialPallet}</span>
                  <span aria-hidden className="text-2xl text-muted-foreground">→</span>
                  <span className={cn("rounded-full px-3 py-1 font-mono text-lg font-semibold transition", dest ? "bg-primary text-primary-foreground rcv-pop" : "bg-muted text-muted-foreground")}>{dest ?? "?"}</span>
                </div>
                {selected?.items.length ? (
                  <p className="text-muted-foreground">{selected.items.reduce((n, i) => n + i.quantity, 0)} units</p>
                ) : null}
                {notice?.error && !confirmOpen ? <p role="alert" className="text-destructive">{notice.text}</p> : null}
                {outstanding && !notice ? (
                  <p role="status">{outstanding.state === "review" ? "Needs a manager. Leave the pallet where it is." : `Placement to ${outstanding.to ?? "the spot"} not confirmed yet. Tap Confirm Placement.`}</p>
                ) : null}
                {lookup.isFetching ? <p role="status" className="text-muted-foreground">Checking…</p> : null}
                {!location && !lookup.isFetching ? (
                  <Button variant="outline" onClick={() => void lookup.refetch()}>Retry</Button>
                ) : null}
                <Button type="button" className="h-16 rounded-2xl text-xl font-semibold" disabled={!valid} onClick={() => { setConfirmedFor(""); setNotice(undefined); setConfirmOpen(true); }}>
                  {outstanding ? "Confirm Placement" : "Place Pallet"}
                </Button>
                <Dialog open={confirmOpen} onOpenChange={(v) => { if (!movement.isPending) setConfirmOpen(v); }}>
                  <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                      <DialogTitle className="sr-only">Confirm pallet placement</DialogTitle>
                      <DialogDescription className="sr-only">Confirm the destination is clear and the pallet is placed there.</DialogDescription>
                    </DialogHeader>
                    <div className="flex items-center justify-center gap-4 py-2">
                      <span className="rounded-2xl bg-muted px-4 py-3 font-mono text-2xl font-semibold">{selected?.pallet_code}</span>
                      <span aria-hidden className="text-3xl text-muted-foreground">→</span>
                      <span className="rounded-2xl bg-primary px-4 py-3 font-mono text-2xl font-semibold text-primary-foreground ring-4 ring-primary/25">{dest}</span>
                    </div>
                    <label htmlFor={confirmationId} className={cn("flex min-h-16 cursor-pointer items-center gap-3 rounded-2xl border-2 p-4 text-lg font-medium", confirmed && valid ? "border-ok bg-ok/10" : "border-border")}>
                      <input ref={confirmationInput} id={confirmationId} type="checkbox" className="size-7 shrink-0 accent-[var(--ok)]" disabled={!valid}
                        checked={confirmed && valid} onChange={(event) => { setConfirmedFor(event.target.checked ? confirmKey : ""); setNotice(undefined); }} />
                      <span>Spot clear · Pallet placed</span>
                    </label>
                    {notice ? <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-destructive" : ""}>{notice.text}</p> : null}
                    <Button type="button" className="h-16 rounded-2xl text-xl font-semibold" disabled={!valid || !confirmed} onClick={submit}>
                      {movement.isPending ? "Placing…" : "Confirm"}
                    </Button>
                    <Button type="button" variant="ghost" disabled={movement.isPending} onClick={() => setConfirmOpen(false)}>Cancel</Button>
                  </DialogContent>
                </Dialog>
              </section>
            );
          }
          return (
            <section
              className="space-y-3 rounded-md border border-border bg-card p-4 text-sm"
              aria-label="Pallet selection"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold">Select a pallet</h3>
                {actions}
              </div>
              <div className="space-y-2">
                <Button
                  type="button"
                  className="min-h-11 w-full bg-blue-700 text-white hover:bg-blue-800 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                  disabled={!valid}
                  onClick={submit}
                >
                  {movement.isPending ? "Waiting for Nexus…" : "Confirm Pallet Location"}
                </Button>
                <label htmlFor={confirmationId} className="flex min-h-10 items-start gap-2">
                  <input
                    ref={confirmationInput}
                    id={confirmationId}
                    className="mt-0.5 size-5 shrink-0"
                    type="checkbox"
                    disabled={!valid}
                    checked={confirmed && valid}
                    onChange={(event) => {
                      setConfirmedFor(event.target.checked ? confirmKey : "");
                      setNotice(undefined);
                    }}
                  />
                  <span>{verifyText}</span>
                </label>
                {notice ? <p role={notice.error ? "alert" : "status"}>{notice.text}</p> : null}
                {outstanding ? (
                  <p role="status">
                    Pending {outstanding.action}
                    {outstanding.from ? " from " + outstanding.from : ""}
                    {outstanding.to ? " to " + outstanding.to : ""}.{" "}
                    {outstanding.state === "review"
                      ? "Warehouse review is required."
                      : "Confirmation retries the same Nexus request."}
                  </p>
                ) : null}
                {location?.legacy ? (
                  <p role="status">
                    This pallet has a legacy position. Verify its physical label through warehouse reconciliation.
                  </p>
                ) : null}
                {selected && !outstanding && (release || destination) ? (
                  <p>
                    From <strong>{location?.current ?? "No registered position"}</strong> ·{" "}
                    {release ? (
                      "Release position"
                    ) : (
                      <>
                        To <strong>{destination}</strong>
                      </>
                    )}
                  </p>
                ) : null}
                {selected && !release && !outstanding && destination && !openForMovement && !enteringZone ? (
                  <p className="text-muted-foreground">Choose an open position to move this pallet.</p>
                ) : null}
                {selected && !outstanding && enteringZone && zoneOpen ? (
                  <label className="block">
                    Zone status
                    <select
                      className="mt-1 block min-h-11 w-full rounded-md border border-input bg-background px-2"
                      value={zoneStatus}
                      disabled={movement.isPending}
                      onChange={(event) => {
                        const value = event.target.value;
                        setZoneStatus(isZoneStatus(value) ? value : "");
                        setConfirmedFor("");
                      }}
                    >
                      <option value="">Choose inbound or outbound</option>
                      <option
                        value="inbound"
                        disabled={location?.current === PRODUCTION_ZONE && location.currentZoneStatus === "inbound"}
                      >
                        Inbound
                      </option>
                      <option
                        value="outbound"
                        disabled={location?.current === PRODUCTION_ZONE && location.currentZoneStatus === "outbound"}
                      >
                        Outbound
                      </option>
                    </select>
                  </label>
                ) : null}
              </div>
              <AwaitingPutAway />
              <Input
                className="min-h-11"
                type="search"
                aria-label="Search by pallet ID"
                placeholder="Search by pallet ID"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && query.trim()) {
                    const matches = sorted.filter((pallet) => normalize(pallet.pallet_code).includes(normalize(query)));
                    const match =
                      matches.find((pallet) => normalize(pallet.pallet_code) === normalize(query)) ??
                      (matches.length === 1 ? matches[0] : undefined);
                    if (match) choose(match.pallet_code);
                  }
                }}
              />
              <div className="flex flex-wrap gap-2">
                <select
                  aria-label="Choose a pallet"
                  className="min-h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-2"
                  value={selected?.pallet_code ?? ""}
                  onChange={(e) => choose(e.target.value)}
                  disabled={loading || error}
                >
                  <option value="">
                    {loading ? "Loading pallets…" : query && !shown.length ? "No matching pallets" : "Choose a pallet"}
                  </option>
                  {shown.map((pallet) => (
                    <option key={pallet.id} value={pallet.pallet_code}>
                      {pallet.pallet_code}
                    </option>
                  ))}
                </select>
                <Button
                  className="min-h-11"
                  variant="outline"
                  disabled={loading || error}
                  onClick={() => setScanning(!scanning)}
                >
                  {scanning ? "Close scanner" : "Scan pallet"}
                </Button>
              </div>
              {scanning ? (
                <ScanField
                  id={scanId}
                  label="Scan pallet label"
                  onScan={scan}
                  isComplete={(value) => sorted.some((pallet) => normalize(pallet.pallet_code) === normalize(value))}
                />
              ) : null}
              {scanError ? <p role="alert">{scanError}</p> : null}
              {error ? (
                <p role="alert">
                  Couldn't load pallets.{" "}
                  <Button variant="outline" onClick={onRetry}>
                    Try again
                  </Button>
                </p>
              ) : null}
              {code === PRODUCTION_ZONE ? (
                <div className="space-y-2">
                  <h4 className="font-medium">Souled pallets in Receiving / Outbound</h4>
                  {zonePallets.length ? (
                    <ul className="max-h-48 space-y-1 overflow-y-auto">
                      {zonePallets.map((entry) => {
                        const pallet = sorted.find(
                          (candidate) => normalize(candidate.pallet_code) === normalize(entry.pallet),
                        );
                        return (
                          <li key={entry.pallet}>
                            <Button
                              variant="outline"
                              className="min-h-11 w-full justify-between"
                              disabled={!pallet}
                              aria-pressed={selected?.id === pallet?.id && !!pallet}
                              onClick={() => {
                                if (pallet) choose(pallet.pallet_code);
                              }}
                            >
                              <span>{entry.pallet}</span>
                              <span>{entry.status}</span>
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">
                      {zoneOpen ? "No Souled pallets in this zone." : "Zone occupancy is unavailable."}
                    </p>
                  )}
                </div>
              ) : null}
              {occupiedBySouled && code ? (
                <OccupiedPallets
                  position={code}
                  pallets={sorted}
                  selectedId={selected?.id}
                  busy={movement.isPending}
                  onChoose={choose}
                />
              ) : null}
              {selected ? (
                <div className="space-y-2 border-t border-border pt-3" aria-label="Selected pallet">
                  <strong className="font-mono text-base">{selected.pallet_code}</strong>
                  <p role="status">
                    Nexus location{" "}
                    <strong>
                      {lookup.isFetching
                        ? "Checking…"
                        : location
                          ? (location.current ?? "No registered position")
                          : "Unavailable"}
                    </strong>
                    {location?.currentZoneStatus ? " · " + location.currentZoneStatus : ""}
                  </p>
                  {!location && !lookup.isFetching ? (
                    <Button variant="outline" onClick={() => void lookup.refetch()}>
                      Refresh location
                    </Button>
                  ) : null}
                  {poNumbers.length ? <p>PO {poNumbers.join(", ")}</p> : null}
                  <ul className="space-y-2">
                    {selected.items.map((item) => {
                      const product = products?.find((entry) => keysFor(entry).includes(normalize(item.item_ref)));
                      const staffProduct = staffProducts?.get(normalize(item.item_ref));
                      const poName = product
                        ? purchaseOrders
                            ?.filter((po) => poNumbers.includes(po.poNumber))
                            .flatMap((po) => po.lines)
                            .find((line) => line.productId === product.id && line.nameOverride?.trim())?.nameOverride
                        : undefined;
                      const name =
                        poName ||
                        product?.poName ||
                        product?.amazonTitle ||
                        staffProduct?.name ||
                        (product ? nameFor(product) : "") ||
                        item.item_ref;
                      const asin = product?.asin || staffProduct?.asin;
                      const sku =
                        product?.sku ||
                        staffProduct?.sku ||
                        (normalize(item.item_ref) !== normalize(asin) ? item.item_ref : undefined);
                      return (
                        <li key={item.item_ref} className="flex items-center gap-2">
                          <ItemPhoto
                            size="sm"
                            asin={asin}
                            imageUrl={product?.imageUrl ?? staffProduct?.imageUrl}
                            name={name}
                            sku={sku}
                          />
                          <div className="min-w-0 flex-1 break-words">
                            <p>{name}</p>
                            <p className="font-mono text-xs text-muted-foreground">
                              {[asin, sku].filter(Boolean).join(" · ") || item.item_ref}
                            </p>
                          </div>
                          <span className="shrink-0">{item.quantity} units</span>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap gap-2">
                    {!guided && !outstanding && location?.current ? (
                      <Button
                        variant="outline"
                        disabled={movement.isPending}
                        aria-pressed={release}
                        onClick={() => {
                          setRelease(!release);
                          setConfirmedFor("");
                          setNotice(undefined);
                        }}
                      >
                        {release ? "Cancel release" : "Release position"}
                      </Button>
                    ) : null}
                    <Button variant="outline" asChild>
                      {staff ? (
                        <Link to="/floor" search={{ tab: "labels", codes: selected.pallet_code }}>
                          Print label
                        </Link>
                      ) : (
                        <Link to="/pallet-labels" search={{ codes: selected.pallet_code }} target="_blank">
                          Print label
                        </Link>
                      )}
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>
          );
        }}
      />
    </section>
  );
}

function OccupiedPallets({
  position,
  pallets,
  selectedId,
  busy,
  onChoose,
}: {
  position: string;
  pallets: LivePalletListProps["pallets"];
  selectedId: string | undefined;
  busy: boolean;
  onChoose: (palletCode: string) => void;
}) {
  const read = useServerFn(nexusPalletsAt);
  const query = useQuery({
    queryKey: ["nexus", "production-position-pallets", position],
    queryFn: () => read({ data: { position } }),
    staleTime: 0,
    retry: false,
  });
  if (query.isFetching) return <p role="status">Checking Souled pallets at {position}…</p>;
  if (query.isError || !query.data?.ok) return <p role="status">Nexus pallet details are unavailable.</p>;
  const ids = query.data.palletIds;
  const matches = pallets.filter((pallet) => ids.includes(pallet.id));
  if (!matches.length) return <p>No registered Souled pallet details are available for {position}.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {matches.map((pallet) => (
        <Button
          key={pallet.id}
          type="button"
          variant="outline"
          disabled={busy}
          aria-pressed={selectedId === pallet.id}
          onClick={() => onChoose(pallet.pallet_code)}
        >
          {pallet.pallet_code} · View pallet
        </Button>
      ))}
    </div>
  );
}

function CreateLivePallet({
  products,
  onClose,
  onCreated,
  onCheckList,
}: {
  products: Product[];
  onClose: () => void;
  onCreated: (code: string) => void;
  onCheckList: () => void;
}) {
  const { dataMode, role, data } = useStore();
  const formId = useId();
  const nextRow = useRef(1);
  const pending = useRef(false);
  const [rows, setRows] = useState<ItemRow[]>([blankRow(0)]);
  const [activeRow, setActiveRow] = useState<number | null>(0);
  const [addingProduct, setAddingProduct] = useState<{ row: number; initial: Product } | null>(null);
  const [contents, setContents] = useState("");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const byId = new Map(products.map((product) => [product.id, product]));
  const patchRow = (id: number, patch: Partial<ItemRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const selectProduct = (id: number, product: Product) => {
    patchRow(id, { productId: product.id, search: referenceFor(product) });
    setActiveRow(null);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || unconfirmed || role !== "owner" || dataMode !== false || data.settings.demoMode) return;
    const entered = rows.filter((row) => row.search.trim() || row.quantity.trim() || row.productId);
    const items = entered.map((row) => {
      const product = byId.get(row.productId);
      return { item_ref: product ? referenceFor(product) : "", quantity: Number(row.quantity) };
    });
    const problems = validatePalletItems(items);
    if (items.length === 0) problems.push("Add a catalog item before saving the pallet.");
    if (entered.some((row) => !byId.has(row.productId)))
      problems.push("Select a product from the catalog for each item.");
    setErrors(problems);
    if (problems.length) return;
    pending.current = true;
    setSaving(true);
    try {
      const pallet = await createPallet(false, { code: null, location: null, contents: contents.trim(), items });
      onCreated(pallet.pallet_code);
    } catch (error) {
      setErrors([error instanceof Error ? error.message : "The pallet could not be saved."]);
      setUnconfirmed(true);
      onCheckList();
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{addingProduct ? "Add product to the catalog" : "Add pallet"}</DialogTitle>
          <DialogDescription>
            {addingProduct
              ? "Save the product to use it on this pallet."
              : "Souled assigns the pallet ID. Record its warehouse position separately after saving."}
          </DialogDescription>
        </DialogHeader>
        {addingProduct ? (
          <ProductForm
            initial={addingProduct.initial}
            amazonManagedChannel={false}
            onSaved={(product) => {
              selectProduct(addingProduct.row, product);
              setAddingProduct(null);
            }}
            onCancel={() => setAddingProduct(null)}
          />
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <div>
              <Label htmlFor={formId + "-contents"}>Contents description</Label>
              <Input
                id={formId + "-contents"}
                className="mt-1"
                value={contents}
                onChange={(event) => setContents(event.target.value)}
                disabled={saving || unconfirmed}
              />
            </div>
            <fieldset className="space-y-3" disabled={saving || unconfirmed}>
              <legend className="mb-2 text-sm font-medium">Products on this pallet</legend>
              {rows.map((row, index) => {
                const needle = normalize(row.search);
                const selected = byId.get(row.productId);
                const matches =
                  activeRow === row.id && !selected && needle
                    ? products
                        .filter(
                          (product) =>
                            referenceFor(product) &&
                            [...keysFor(product), normalize(nameFor(product))].some((candidate) =>
                              candidate.includes(needle),
                            ),
                        )
                        .slice(0, 8)
                    : [];
                return (
                  <div key={row.id} className="rounded-md border border-border p-3">
                    <div className="grid grid-cols-[minmax(0,1fr)_6rem_auto] gap-2">
                      <Input
                        aria-label={"Product " + (index + 1) + " ASIN or SKU"}
                        placeholder="Search ASIN, SKU or name"
                        value={row.search}
                        onFocus={() => setActiveRow(row.id)}
                        onChange={(event) => patchRow(row.id, { search: event.target.value, productId: "" })}
                      />
                      <Input
                        aria-label={"Product " + (index + 1) + " units"}
                        placeholder="Units"
                        type="number"
                        min="1"
                        step="1"
                        value={row.quantity}
                        onChange={(event) => patchRow(row.id, { quantity: event.target.value })}
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={"Remove product " + (index + 1)}
                        disabled={rows.length === 1}
                        onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                    {selected ? (
                      <div className="mt-2 flex items-center gap-2 text-sm">
                        <ItemPhoto
                          key={selected.id}
                          size="sm"
                          asin={selected.asin}
                          imageUrl={selected.imageUrl}
                          name={nameFor(selected)}
                          sku={selected.sku}
                        />
                        <span>{nameFor(selected) || referenceFor(selected)}</span>
                      </div>
                    ) : activeRow === row.id && needle ? (
                      <div className="mt-2 space-y-1">
                        {matches.map((product) => (
                          <Button
                            key={product.id}
                            type="button"
                            variant="ghost"
                            className="h-auto w-full justify-start whitespace-normal text-left"
                            onClick={() => selectProduct(row.id, product)}
                          >
                            <span>
                              {nameFor(product)}{" "}
                              <span className="font-mono text-xs text-muted-foreground">
                                {referenceFor(product)} {product.sku}
                              </span>
                            </span>
                          </Button>
                        ))}
                        {matches.length === 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setAddingProduct({
                                row: row.id,
                                initial: { ...blankProduct(), ...seedFromTyped(row.search) },
                              })
                            }
                          >
                            Add new product
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const id = nextRow.current++;
                  setRows((current) => [...current, blankRow(id)]);
                  setActiveRow(id);
                }}
              >
                Add another item
              </Button>
            </fieldset>
            {errors.length ? (
              <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
                {errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            ) : null}
            {unconfirmed ? (
              <p className="text-sm">Check the refreshed pallet list before starting another save.</p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                {unconfirmed ? "Close and check pallets" : "Cancel"}
              </Button>
              <Button type="submit" disabled={saving || unconfirmed}>
                {saving ? "Saving…" : "Create unplaced pallet"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
