# Receiving transfer — slice 1 tests (dev only)
Run against shipbay-nexus-dev as one DO block that ends with RAISE EXCEPTION, so every test write is rolled back
(only the pallet-number sequence advances). Users: test-floor@example.test (wms_employee). Booking SYN-PO-1001.
Result 2026-11-29: T1–T14 all as expected:
T1 arrival → 3 SB-PAL pallets, status open, 0 stock moves, 0 Nexus requests · T2 same key = duplicate, no new pallets ·
T3 same key, different request refused · T4 second arrival while one is open refused · T5 pallet count 0 refused ·
T6 damage without photo refused · T7 incomplete inspection refused · T8 paused refuses inspection, empty note continues ·
T9 clean inspection covers all 3 pallets and is written once · T10 label before count refused ·
T11 registration needs zone confirmation, then returns the pallet · T12 session shape · T13 cancelled shipment refused
by functions and by the table fence · T14 non-staff login refused.

# Slice 2 — count and booking (dev, 2026-11-29): B1–B16 all as expected, rolled back
B1 count refused before Nexus verification and before registration · REG three pallets INBOUND in RCV-OUT through the existing
zone path (Nexus's yes simulated by committing the journal), stock still 0 · B2 damaged without photo refused · B5 missing >
counted, damaged > physical, fractions, 0 per case refused · B7 bad date · B8 wrong product identity refused ·
B9 L1 10×50+5, 5 missing, 10 damaged (photo) on 1,000 open → 490 good / 10 damaged / 5 missing, notes defaulted; L2 6×100 on 500
open → 500 good, 100 extra quarantined; booking lines 490/10 and 500/0; stock 490 + 500 at RCV-OUT; receipt 990 ·
B10 repeat = duplicate, stock unchanged · B11 next pallet before labelling refused · B12 held extra / wrong product without note
or photo refused · B13 1×100 with 20 held → 80 good, 20 deliberate extra + 3 wrong product quarantined, stock 80 · B14 empty pallet
refused · B15 saved pallet photos kept, no attach after save, attach needs the uploaded file · B16 only the service login may call
the trusted booking; RCV-OUT is not pickable.

# Slice 3 — signature and finalize (dev, 2026-11-29): all as expected, rolled back
S1 sign before every pallet is counted and labelled refused · S2 pallet still in RCV-OUT refused ("placed" = P-01..P-66 / STG-01/02)
· PLACE RCV-OUT → P-07 through the existing move path: the 1,490 booked units moved with the pallet (ledger transfer, no new stock)
· S3 stale location read (>30 s), a signature that is not a drawn path, and an empty assisted name refused · S4 signed; same key =
duplicate; signature keeps the verified position · S5 second signature refused · S6 signature row cannot be changed ·
F1 floor login cannot finalize · F2 note required · F3 admin finalizes: 10 units short on line 1 → booking "discrepancy", shortages
kept on the booking, booking leaves the open list, session shows the final declaration and the signature · L session list.

# Slice 5 — receipt corrections (dev, 2026-11-29): all as expected, rolled back
C1 floor login refused (ShipBay admin only) · C2 +20 sellable needs "physically here" confirmation; preview changes nothing ·
C3 reason required, stale version refused, duplicate line refused, cases ≠ sellable+damaged+missing refused · C4 300 → 280 good
+ 20 damaged: ledger "adjust −20 SB-PAL-… corrected" at the pallet's position, booking line 280/20, receipt version +1 ·
C5 same request key = the recorded correction, nothing twice · C6/C7 after 60 were picked, at most 40 can be taken away ·
C8 +10 confirmed: stock 50 (100 + 10 − 60 picked), booking line 110 · H history and pallet list.

# Slice 6 — owner decisions (dev, 2026-11-29): all as expected, rolled back
D1a a booking line with 205 + 400 units already on earlier-receiving pallets shows 605 received; guided receiving only books the
remaining 395 (D1c: 7×100 counted, 10 damaged → 385 good + 10 damaged booked, 300 over the booking quarantined as extra — nothing
received twice) · D1b a booking whose earlier pallet has no recorded quantity is refused until an admin reviews it ·
D1d review: partially_received / received / uncertain from evidence only · D2a case size from the product (25), none on file shows
none; a confirmed 100 per case is kept on the booking line · C4 discrepancy records damaged 10, extra 300, held 5, wrong 3, tied
to pallet / line / receipt; a correction 10→4 damaged and +5 missing reduces and opens records like Souled; open list 5 ·
D3 Pallets & Reconciliation lists all 15 ShipBay pallets (guided, booking, none).
Fix found by this test: dev_047 (alias clash in the case-size query).

## Slice 7/8 — Pallets & Reconciliation, release journal, Place step (dev `gdoaonsasbsperqjuurm`, 2026-11-29, every test rolled back)

Reconciliation (dev_046, dev_048, dev_049 release check):
- R0/R1 reverse receipt: scope shows 1 receipt, no blockers; unreceive → `pending_physical` ("Still physically placed … Locations kept until a confirmed removal"), pallet stock 0, booking line received back to 0.
- P1–P7 two-click Delete Pallet: preview 50 units / 50 reversed / release needed; confirm refused when Nexus shows another position or cannot be read; confirm → `release_pending`, pallet void and still holding RCV-OUT, stock 0, session closed; same key → duplicate; confirm-release refused until Nexus released it; after the journaled release → `resolved`, status `deleted`, nothing pending.
- S1–S3 Delete Shipment: preview 40 accepted / 40 reversed / closes the active session; confirm → `release_pending`, session cancelled; the floor sees "Receiving Cancelled — This shipment was closed by an administrator."
- L1–L3 legacy pallet (booking-linked, no receipt): delete refused ("100 units … not linked to a receipt on record"); attribution shows the booking, links nothing; the admin's check is recorded in History.
- T1 transfer between two clients refused. History kinds: attribution, cancel_session, delete_pallet, delete_shipment, release_confirmed, unreceive.
- Fix found and applied (dev_049): the release confirmation looked at the newest journal row, which can tie on a timestamp; it now looks for a release Nexus accepted after the deletion.

Guided move gate (dev_050, Souled `guidedMoveRefusal` on the journal):
- G1 unregistered → P-12 refused; G2 registered, uncounted → refused; G3 counted, label not acknowledged → refused; G4 counted + labelled → P-12 placed; G5 placed pallet moves normally; G6 legacy pallet (PSKU-000104) not gated.

Bridge: 28/28 (`node --test supabase/tests/bridge/*.mjs`), incl. 9 new: destinations, /rcv/map, /rcv/place status/submit/retry, delete preview/confirm/release, blockers, Nexus down.
Browser (`wms/test/guided-e2e`): 24/24 incl. the focused Place step (other company shown, Place off until a spot, Confirm off until "Spot clear · Pallet placed", no answer → "Not confirmed yet" → Confirm Placement re-sends the same request, location_full → "That spot is taken", success animation). Warehouse Map regression 41/41. Unit 56/56.

## Slice 9 — Move receipt to another PO, attribution record, Reconciliation screen (dev, 2026-11-29, rolled back)

Reassign (dev_051, Souled `_rc_reassign` / `rcv_preview_reassign` / `rcv_reassign_receipt`, bookings for POs):
- A1 shipment not signed → "This pallet is part of a guided shipment that is not signed yet…"; A2 another client's booking refused;
  A3 booking received before guided receiving refused; A4 paperwork not confirmed refused; A5 clean preview maps SYN-LP-002 to the new line.
- A6 stale sequence refused; A7 moved: 28 received leave SYN-PO-1001 and land on the new booking, the open "missing" record follows,
  the receipt keeps its original booking, pallet stock unchanged (28); A8 same key → duplicate; A9 still found from the original booking,
  History kind `reassign`; A10 a quantity correction after the move works on the new booking (27, stock 27).
- Not ported: unit-cost restatement (no cost basis in ShipBay's client-owned stock).

Attribution record (dev_052): adds voided, items, session, receipt line original/active and Nexus movements (the browser test caught
the dialog failing on the missing items list).

Browser (`wms/test/reconcile-e2e`, responses recorded from dev): 35/35 — tabs, legacy pallets listed, legacy Delete refused with the
attribution blocker and no Confirm button, attribution shows booking evidence and proposes nothing, two-click Delete Pallet with the
preview's version, PO reversal with the signature kept and the position kept, History with reason, two-click Delete Shipment, discrepancy
resolve, earlier-receiving classification, theme border colour. Styling fix: portalled dialogs/sheets/menus now carry the receiving scope,
and the scoped reset is imported before the utilities (card borders and space-y were wrong in every dialog).

## Slice 10 — earlier pallets protected (dev_053, rolled back)
Delete Pallet previews: PSKU-000001 (stored, 100 unlinked) refused; PSKU-000002 / -000016 / -000020 (open, received before guided
receiving, cartons carry 100 / 200 / 1000 units) refused — "count as received on booking …"; PSKU-000105 (stored, no receipt) refused.
Void of PSKU-000002 refused ("still holds received units"). Production check (read only): PSKU-000039 (Vinyl Moon) is the same shape as
PSKU-000002 — open, booking-linked, one carton, nothing on the books — so the same protection applies to it.

## Slice 11 — C9-06, C9-26, test bookings (dev, 2026-11-29)
- C9-06 (rolled back): see C9-ACCEPTANCE.md row 6.
- C9-26 (rolled back, `set local role authenticated` + client claims, so row security applies): see row 26. Fix dev_055 (`20261227_rcv_client_booking_guard.sql`).
- dev_056 `rcv_dev_new_test_bookings()` (dev only): fresh fictional bookings per call; first set TEST-RCV-2001-A/B/C created and kept.
- dev_054 (pg_net for calling the bridge from SQL) was refused by the session's permission guard and is not applied.
