-- (dev_055) C9-26 found that a client login may write receiving facts on its own booking: the client policies on inbound_lines
-- allow UPDATE/INSERT/DELETE while a booking is expected / in transit, so a client could set qty_received (tested: 999 accepted).
-- Receiving facts belong to ShipBay. For a client login (database role authenticated/anon and not ShipBay staff):
--   * inbound_lines.qty_received, qty_damaged and inbound_shipments.rcv_final cannot be set or changed;
--   * once guided receiving has started on a booking, its lines cannot be deleted and a line's product cannot be changed.
-- Booking edits that clients make today (expected quantities, dates, notes, new lines before arrival) are unchanged.
-- ShipBay staff, floor employees and the service role are not affected.
create or replace function public._rcv_client_booking_guard() returns trigger language plpgsql security definer set search_path = public as $f$
declare started boolean;
begin
  -- the request's database role (PostgREST sets it; a security definer function does not change it): only client sign-ins are limited
  if coalesce(current_setting('role', true), '') not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if is_wms_staff() then return coalesce(new, old); end if;
  if tg_table_name = 'inbound_shipments' then
    if new.rcv_final is distinct from old.rcv_final then raise exception 'Receiving results are recorded by ShipBay only.' using errcode = '42501'; end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.qty_received, 0) <> 0 or coalesce(new.qty_damaged, 0) <> 0 then raise exception 'Receiving results are recorded by ShipBay only.' using errcode = '42501'; end if;
    return new;
  end if;
  started := exists (select 1 from rcv_sessions s where s.inbound_id = old.inbound_id);
  if tg_op = 'DELETE' then
    if started or coalesce(old.qty_received, 0) <> 0 or coalesce(old.qty_damaged, 0) <> 0 then raise exception 'This booking is being received. Ask ShipBay to change it.' using errcode = '42501'; end if;
    return old;
  end if;
  if new.qty_received is distinct from old.qty_received or new.qty_damaged is distinct from old.qty_damaged then
    raise exception 'Receiving results are recorded by ShipBay only.' using errcode = '42501';
  end if;
  if started and (new.sku_id is distinct from old.sku_id or new.inbound_id is distinct from old.inbound_id) then
    raise exception 'This booking is being received. Ask ShipBay to change it.' using errcode = '42501';
  end if;
  return new;
end $f$;
revoke all on function public._rcv_client_booking_guard() from public, anon, authenticated;
do $g$ begin
  if not exists (select 1 from pg_trigger where tgname = 'rcv_client_booking_guard' and tgrelid = 'public.inbound_lines'::regclass) then
    create trigger rcv_client_booking_guard before insert or update or delete on public.inbound_lines for each row execute function public._rcv_client_booking_guard();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'rcv_client_booking_guard' and tgrelid = 'public.inbound_shipments'::regclass) then
    create trigger rcv_client_booking_guard before update on public.inbound_shipments for each row execute function public._rcv_client_booking_guard();
  end if;
end $g$;
