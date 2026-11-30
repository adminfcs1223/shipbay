# C9 acceptance checklist — guided receiving transfer

Source: Derek's directive "SHIPBAY — RECEIVING TRANSFER: OWNER DECISIONS & STRICT FUNCTIONAL PARITY", 2026-11-29 17:17 ET,
"REQUIRED CORRECTION 9 — TEST THE COMPLETE SOURCE WORKFLOW" (items copied verbatim). Status as of branch head 6417cb4.

Evidence keys: **DB** = rolled-back SQL scenarios on the isolated dev database (`slice1.README.md`), **BR** = bridge tests with a fake
Nexus (`supabase/tests/bridge/`), **UI-G** = guided-flow browser test (`wms/test/guided-e2e`), **UI-R** = Reconciliation browser test
(`wms/test/reconcile-e2e`). Nothing below has run against a hosted bridge or any Nexus floor.

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 1 | New shipment arrival | Passed (local) | DB T1–T2; UI-G arrival |
| 2 | Multiple-pallet receiving | Passed (local) | DB T1, B11; UI-G two pallets |
| 3 | Delivery inspection | Passed (local) | DB T6–T9; UI-G inspect |
| 4 | Damage photo validation | Passed (DB) | DB T6, B2, B9; not exercised with a real upload in the browser |
| 5 | Case and individual-unit counting | Passed (local) | DB B9 (cases + loose); UI-G 10 × 30 |
| 6 | Mixed case sizes | PASS (DB) · browser pending | 2026-11-29: no case size on file → line shows none; 0 per case refused; 3×24 + 2×12 + 5 loose − 1 missing = 100 good / 1 missing, 100 on the pallet, both groups stored |
| 7 | Missing units | Passed (DB) | DB B9, slice 7 R0 |
| 8 | Damaged units | Passed (DB) | DB B9, C4 records |
| 9 | Extra and unidentified products | Passed (DB) | DB B9 extra, B12–B13 wrong product |
| 10 | Held/quarantined inventory | Passed (DB) | DB B13, C4 held record |
| 11 | Accurate inventory booking | Passed (DB) | DB B9 stock 490 + 500 at RCV-OUT; D1c |
| 12 | No duplicate stock posting | Passed (DB) | DB B10 repeat = duplicate; D1 earlier receiving subtracted |
| 13 | Pallet labeling | Passed (local) | DB T10, B11; UI-G label opened before Label Attached |
| 14 | Nexus registration and placement with controlled test responses | Passed (fake Nexus) | BR register / place / retry; DB G1–G6 |
| 15 | Focused guided placement interface | Passed (local) | UI-G Place step incl. lost answer → Confirm Placement, spot taken |
| 16 | Final signature | Passed (local) | DB S1–S6; UI-G drawn signature |
| 17 | Pause and resume | Partly (DB only) | DB T8; no browser test |
| 18 | Cancelled-session protection | Partly (DB only) | DB T13, slice 7 S3; no browser test |
| 19 | Stale-client protection | Partly (DB only) | DB S3, C3, A6; no browser test |
| 20 | Receipt corrections | Passed (local) | DB C1–C8, A1–A10; UI-R reversal |
| 21 | Pallet deletion | Passed (local) | DB P1–P7; BR delete/release; UI-R two-click |
| 22 | Shipment deletion | Passed (local) | DB S1–S3; UI-R two-click |
| 23 | Stock-attribution review | Passed (local) | DB L2–L3; UI-R attribution |
| 24 | Historical audit access | Passed (local) | DB History kinds; UI-R History |
| 25 | Legacy pallet compatibility | Passed (DB + UI-R) | DB L1, slice 10 (PSKU-000039 shape); UI-R legacy delete refused |
| 26 | Customer inventory isolation | Partly | DB transfer and reassign across clients refused; client-login read isolation of rcv_* not tested |

Open before final acceptance: browser runs of 6, 17, 18, 19 and 26 on the hosted test site, and every integration item against the
deployed bridge and the Nexus test environment (nexus-test) — waiting on hosting and the remaining bridge settings (project doc).
