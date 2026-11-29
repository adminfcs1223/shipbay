-- (dev_050) Souled guidedMoveRefusal (lib/receiving/guided-rules.ts), enforced where every ShipBay Nexus request starts: the journal.
-- A pallet of an open guided receiving session may only be registered INBOUND in RECEIVING / OUTBOUND before it is counted and
-- labelled; afterwards it may leave RCV-OUT only for a numbered or staging position; once placed it follows ordinary rules after its
-- label is acknowledged. Applies to every path (guided Place step and the general Warehouse Map). Not applied to: pallets of no
-- guided session (legacy and ordinary pallets), deleted (void) pallets whose position is being released, cancelled or reversed
-- sessions, and an admin's corrective request (fixes).
create or replace function public._rcv_move_gate() returns trigger language plpgsql security definer set search_path = public as $f$
declare sp rcv_session_pallets; s rcv_sessions; p wms_pallets; cur text; zs text; why text;
begin
  if new.fixes is not null then return new; end if;
  select * into sp from rcv_session_pallets where pallet_id = new.pallet_id order by created_at desc limit 1;
  if sp.id is null then return new; end if;
  select * into s from rcv_sessions where id = sp.session_id;
  select * into p from wms_pallets where id = new.pallet_id;
  if p.status = 'void' or s.cancelled_at is not null or s.reversed_at is not null then return new; end if;
  select code into cur from locations where id = p.location_id;
  select o.zone_status into zs from wms_nexus_ops o where o.pallet_id = p.id and o.state = 'done' and o.to_code = 'RCV-OUT' order by o.created_at desc limit 1;
  if cur is null then
    if not (new.kind = 'assign' and new.to_code = 'RCV-OUT' and new.zone_status = 'inbound') then
      why := 'This pallet is in guided receiving. It can only be registered as INBOUND in RECEIVING / OUTBOUND.'; end if;
  elsif cur = 'RCV-OUT' then
    if sp.inspected_at is null or sp.counted_at is null or sp.label_ack_at is null then
      why := 'Finish inspection, counting and the label for this pallet in guided receiving before it leaves RECEIVING / OUTBOUND.';
    elsif zs is distinct from 'inbound' then why := 'Nexus does not show this pallet as INBOUND in RECEIVING / OUTBOUND.';
    elsif not (new.kind = 'move' and new.from_code = 'RCV-OUT' and coalesce(new.to_code, '') ~ '^(P-(0[1-9]|[1-5][0-9]|6[0-6])|STG-0[12])$') then
      why := 'Move this pallet from RECEIVING / OUTBOUND to an open numbered position or staging spot.'; end if;
  elsif sp.label_ack_at is null then why := 'This pallet''s guided receiving is not finished. Continue it in guided receiving.';
  end if;
  if why is not null then raise exception '%', why using errcode = 'P0001'; end if;
  return new;
end $f$;
revoke all on function public._rcv_move_gate() from public, anon, authenticated;
do $g$ begin
  if not exists (select 1 from pg_trigger where tgname = 'rcv_move_gate' and tgrelid = 'public.wms_nexus_ops'::regclass) then
    create trigger rcv_move_gate before insert on public.wms_nexus_ops for each row execute function public._rcv_move_gate();
  end if;
end $g$;
