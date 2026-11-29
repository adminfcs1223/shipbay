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
