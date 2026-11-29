-- Souled receiving transfer (DEV ONLY until verified): the pallet list the bridge checks against one fresh Nexus read
-- (Souled guided.server.ts guidedFloor: every guided pallet of the warehouse, optionally for some POs). Read-only. Additive.
create or replace function public.rcv_floor_pallets(p_inbound uuid[] default null) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  if p_inbound is not null and cardinality(p_inbound) > 200 then raise exception 'Invalid PO list' using errcode = '22023'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('spId', sp.id, 'deliveryId', d.id, 'poId', d.inbound_id, 'code', p.psku,
      'counted', sp.counted_at is not null, 'labelled', sp.label_ack_at is not null,
      'held', coalesce(jsonb_array_length(sp.quarantine), 0) > 0) order by d.delivered_at desc, sp.position), '[]')
    from rcv_sessions d join rcv_session_pallets sp on sp.session_id = d.id join wms_pallets p on p.id = sp.pallet_id
    where p_inbound is null or d.inbound_id = any(p_inbound));
end $$;
revoke all on function public.rcv_floor_pallets(uuid[]) from public, anon;
grant execute on function public.rcv_floor_pallets(uuid[]) to authenticated;
