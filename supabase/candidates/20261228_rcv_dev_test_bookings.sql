-- (dev_056) DEVELOPMENT DATABASE ONLY — never for production. Fictional bookings for the owner's functional audit, repeatable:
-- every call creates a fresh, approved set with new references (TEST-RCV-nnnn-A/B/C), so a round can be repeated without deleting
-- the history of the previous one. Synthetic clients and products only.
--   A  Synthetic Records   SYN-LP-001 × 300 (no case size on file → the counter must confirm one), SYN-LP-002 × 200 (25 per case on file)
--   B  Synthetic Records   SYN-LP-002 × 100 (the "right" booking for Move receipt to another booking)
--   C  Synthetic Mailers   SYN-MLR-S × 500 (another client: isolation and cross-client refusals)
create sequence if not exists public.rcv_dev_test_seq start 2001;
create or replace function public.rcv_dev_new_test_bookings() returns jsonb language plpgsql security definer set search_path = public as $f$
declare n int := nextval('rcv_dev_test_seq'); rec uuid := '5a000000-0000-4000-8000-0000000000a1'; mail uuid := '5a000000-0000-4000-8000-0000000000a2';
  a uuid; b uuid; c uuid; o uuid := auth.uid();
begin
  if current_setting('role', true) in ('authenticated', 'anon') and not is_shipbay() then raise exception 'ShipBay admin only' using errcode = '42501'; end if;
  if not exists (select 1 from orgs where id = rec and name like 'Synthetic%') or not exists (select 1 from orgs where id = mail and name like 'Synthetic%') then
    raise exception 'Synthetic clients not found: this is not the development database' using errcode = '55000'; end if;
  update skus set units_per_case = 25 where org_id = rec and sku = 'SYN-LP-002' and units_per_case is distinct from 25;
  insert into inbound_shipments (org_id, reference, status, carrier, expected_at, pallets, cartons, notes, approved_at, approved_by_name)
    values (rec, format('TEST-RCV-%s-A', n), 'expected', 'Fictional Freight', current_date, 2, 0, 'FICTIONAL — owner audit, guided receiving', now(), 'Test setup')
    returning id into a;
  insert into inbound_lines (inbound_id, sku_id, qty_expected) select a, id, 300 from skus where org_id = rec and sku = 'SYN-LP-001';
  insert into inbound_lines (inbound_id, sku_id, qty_expected) select a, id, 200 from skus where org_id = rec and sku = 'SYN-LP-002';
  insert into inbound_shipments (org_id, reference, status, carrier, expected_at, pallets, cartons, notes, approved_at, approved_by_name)
    values (rec, format('TEST-RCV-%s-B', n), 'expected', 'Fictional Freight', current_date, 1, 0, 'FICTIONAL — owner audit, move-to-another-booking target', now(), 'Test setup')
    returning id into b;
  insert into inbound_lines (inbound_id, sku_id, qty_expected) select b, id, 100 from skus where org_id = rec and sku = 'SYN-LP-002';
  insert into inbound_shipments (org_id, reference, status, carrier, expected_at, pallets, cartons, notes, approved_at, approved_by_name)
    values (mail, format('TEST-RCV-%s-C', n), 'expected', 'Fictional Freight', current_date, 1, 0, 'FICTIONAL — owner audit, second client', now(), 'Test setup')
    returning id into c;
  insert into inbound_lines (inbound_id, sku_id, qty_expected) select c, id, 500 from skus where org_id = mail and sku = 'SYN-MLR-S';
  return jsonb_build_object('A', format('TEST-RCV-%s-A', n), 'B', format('TEST-RCV-%s-B', n), 'C', format('TEST-RCV-%s-C', n));
end $f$;
revoke all on function public.rcv_dev_new_test_bookings() from public, anon;
grant execute on function public.rcv_dev_new_test_bookings() to authenticated;
