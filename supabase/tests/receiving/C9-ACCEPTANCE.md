# C9 acceptance checklist — guided receiving transfer

Source: Derek's directive "SHIPBAY — RECEIVING TRANSFER: OWNER DECISIONS & STRICT FUNCTIONAL PARITY", 2026-11-29 17:17 ET,
"REQUIRED CORRECTION 9 — TEST THE COMPLETE SOURCE WORKFLOW" (items copied verbatim).

**Updated 2026-11-30 01:15 UTC (2026-11-29 20:15 ET)** after the hosted run on https://astounding-sprite-4d784b.netlify.app
(dev database shipbay-nexus-dev, dev bridge `nexus-bridge` v16 = commit 1f16d00, real Nexus test environment nexus-test,
floor HILLSBOROUGH-TEST, map v5 checksum 91d76cde…b191). All data fictional. No record was changed by hand to advance any step.

Evidence keys: **HOSTED** = done in the hosted test site against real Nexus test (cloud browser, signed in as the synthetic test
users), cross-checked in the dev database; **DB** = rolled-back SQL scenarios on the dev database (`slice1.README.md`); **BR** =
bridge tests with a fake Nexus (`supabase/tests/bridge/`, 37/37); **UI-G** / **UI-R** = local browser tests of the guided flow
(`wms/test/guided-e2e`, 24/24) and Reconciliation (`wms/test/reconcile-e2e`, 37/37).

Hosted run records: booking TEST-RCV-2001-A, session b49d0388…, pallets SB-PAL-000145 / 000146; booking TEST-RCV-2001-B,
session a7169ace…, pallet SB-PAL-000147. Nexus journal `wms_nexus_ops` rows 2026-11-30 00:32–00:55 UTC.

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 1 | New shipment arrival | PASS | HOSTED: TEST-RCV-2001-A, 2 pallets recorded, session created |
| 2 | Multiple-pallet receiving | PASS | HOSTED: 2 pallets counted, labelled, placed in turn ("pallet 1/2", "2/2") |
| 3 | Delivery inspection | PASS | HOSTED: Inspect step, No Damage; DB T6–T9 for each damage type |
| 4 | Damage photo validation | PARTIAL | DB T6, B2, B9 (photo required, refused without one). Not run with a real camera upload in the hosted browser (the cloud browser has no camera/file to attach) |
| 5 | Case and individual-unit counting | PASS | HOSTED: 4 × 25 = 100 (SYN-LP-002, case size on file 25); DB B9 cases + loose |
| 6 | Mixed case sizes | PASS | HOSTED: SYN-LP-001 with no case size on file → 10 × 11 + 2 × 5 = 120; signature record keeps both groups `[{cases:10,perCase:11},{cases:2,perCase:5}]`; DB 3×24 + 2×12 + 5 loose − 1 missing |
| 7 | Missing units | PASS (DB) | DB B9, slice 7 R0. Not exercised in the hosted run |
| 8 | Damaged units | PASS | HOSTED: correction 100 → 98 sellable + 2 damaged opened a Damaged discrepancy automatically; DB B9, C4 |
| 9 | Extra and unidentified products | PASS (DB) | DB B9 extra, B12–B13 wrong product. Not exercised in the hosted run |
| 10 | Held/quarantined inventory | PASS (DB) | DB B13, C4 held record. Not exercised in the hosted run |
| 11 | Accurate inventory booking | PASS | HOSTED: ledger +120 / +100 receive at RCV-OUT, then transfer rows to P-01 / P-02 (−/+), correction −2; lines received 120 / 100 (98 after correction) |
| 12 | No duplicate stock posting | PASS | HOSTED: registration retried with the same request key, journal `attempts 1`, one receive row per pallet; DB B10 repeat = duplicate |
| 13 | Pallet labeling | PASS | HOSTED: 4 × 6 label PDF opened for each pallet before "Label Attached" enabled; booking, units, SKU on the label |
| 14 | Nexus registration and placement with controlled test responses | PASS | HOSTED against real Nexus: register INBOUND in RCV-OUT (200), place P-01 / P-02 (200), move P-02→P-03 (200), occupied P-01 refused 409 `location_full` (journal `refused`), P-99 refused against the real map, P-31 outside the movement authorization refused before the journal; BR register / place / retry |
| 15 | Focused guided placement interface | PASS | HOSTED: Place step draws the real v5 map; occupied P-01 shown as ShipBay and Place Pallet stays disabled on it; spot-clear confirmation required |
| 16 | Final signature | PASS | HOSTED: drawn signature saved with the final state (both pallets, counts, locations P-01 / P-02) |
| 17 | Pause and resume | PASS | HOSTED: full page reload mid-session (pallet 2, Label step) → "Continue Receiving · Pallet 2 of 2 · Label" → Resume returned to the same pallet and step; DB T8 explicit pause |
| 18 | Cancelled-session protection | PASS | HOSTED: TEST-RCV-2001-B pallet registered in RCV-OUT in Nexus, then deleted in Reconciliation → Nexus release 200, session cancelled (`cancel_session`), booking back to Not received, pallet void; a second release of the same pallet refused before Nexus ("voided", "Nexus has it nowhere on the floor"); DB T13 |
| 19 | Stale-client protection | PARTIAL | HOSTED: Nexus unavailable → request held as waiting, "Not registered", no false confirmation, Retry completed it once; refused move recorded as refused. Version-conflict (stale screen) refusals proven in DB S3, C3, A6 only — not reproduced in the hosted browser |
| 20 | Receipt corrections | PASS | HOSTED: SB-PAL-000146 corrected with reason, stock −2, "Pallet location unchanged", History kept; DB C1–C8, A1–A10; UI-R reversal |
| 21 | Pallet deletion | PASS | HOSTED: SB-PAL-000147 two-click delete, "Location released: RCV-OUT" confirmed by the real Nexus map; DB P1–P7 |
| 22 | Shipment deletion | PASS (local) | DB S1–S3; UI-R two-click. Not run as a whole-shipment delete in the hosted run |
| 23 | Stock-attribution review | PASS (local) | DB L2–L3; UI-R attribution |
| 24 | Historical audit access | PASS | HOSTED: Earlier receiving lists every booking with earlier / guided / damaged quantities; DB History kinds; UI-R History |
| 25 | Legacy pallet compatibility | PASS | HOSTED: legacy PSKU pallets listed beside SB-PAL pallets in Active Pallets; DB L1; UI-R legacy delete refused |
| 26 | Customer inventory isolation | PASS | HOSTED: test-client@example.test signed in → "This login isn't set up for the WMS"; deep link #reconcile → same refusal. Client session (authenticated role, real RLS): 4 own bookings, 0 of the other client's; Nexus journal, signatures, corrections, other-org sessions denied; writing received quantities blocked ("recorded by ShipBay only"), updating the other client's booking 0 rows, voiding a pallet 0 rows, `rcv_session` and `wms_move_begin` refused. No session: REST refused (`permission denied`), bridge refused (no authorization header) |

Totals (26): PASS 24 — of which 19 shown on the hosted site against real Nexus and 5 on DB/local evidence only (7, 9, 10, 22,
23; the owner audit package's scenarios repeat them on the hosted site) · PARTIAL 2 (4 photo upload, 19 stale-screen in browser) · FAIL 0 ·
BLOCKED 0.

Defects found in the hosted run:
- D-H1 (fixed, 1f16d00, deployed v16): the staging movement authorization could not name RCV-OUT, so guided registration was
  refused before Nexus. It failed safe (no write, request held). RCV-OUT is now covered only when listed by name.
- D-H2 (fixed in code, needs the next test-site upload): Correct Quantity dialog ran off the side at ~1040 px; Confirm clipped.
  Footer now wraps; regression check added to UI-R (37/37).
- Note (by design, not changed): the Warehouse Map's Move offers a position ShipBay already holds and lets Nexus refuse it; the
  refusal is recorded and shown. The guided Place step blocks it in the interface.
