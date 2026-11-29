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
