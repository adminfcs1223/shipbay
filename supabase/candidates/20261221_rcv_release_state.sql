-- Souled receiving transfer (DEV ONLY until verified): what the bridge reads before finishing a deleted pallet's release
-- (Souled: placeOnNexus mode "status" — the pallet's latest movement and its recorded position). Read-only, admin only.
create or replace function public.rcv_release_state(p_pallet uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return jsonb_build_object('location', (select l.code from wms_pallets p join locations l on l.id = p.location_id where p.id = p_pallet),
    'op', (select jsonb_build_object('id', o.id, 'kind', o.kind, 'state', o.state, 'to', o.to_code, 'from', o.from_code) from wms_nexus_ops o where o.pallet_id = p_pallet order by o.created_at desc limit 1));
end $$;
revoke all on function public.rcv_release_state(uuid) from public, anon;
grant execute on function public.rcv_release_state(uuid) to authenticated;

-- Souled rcv_needs_resolution_page + rcv_close_delivery: guided shipments whose booking no longer exists for receiving (ShipBay:
-- the booking was cancelled) are kept and listed for the owner; each can be closed once its receipts are reversed.
create or replace function public._rcv_recovery_version(p_session uuid) returns text language sql stable security definer set search_path to 'public' as $$
  select md5(coalesce((select jsonb_build_array(d.cancelled_at, d.reversed_at, d.paused_at)::text from rcv_sessions d where d.id = p_session), '')
    || coalesce((select jsonb_agg(jsonb_build_array(r.id, r.correction_seq, r.reversed_at) order by r.id)::text from rcv_receipts r where r.session_id = p_session), ''));
$$;
create or replace function public.rcv_needs_resolution_page(p_offset integer, p_limit integer) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(g order by g ->> 'label'), '[]') from (
    select jsonb_build_object('poId', b.id, 'label', b.reference || ' · ' || o.name, 'archived', true,
      'resolved', not exists (select 1 from rcv_sessions d where d.inbound_id = b.id and d.cancelled_at is null and d.reversed_at is null),
      'blockers', '[]'::jsonb,
      'deliveries', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'po_id', d.inbound_id, 'reversed_at', d.reversed_at, 'session_pallet_id', null, 'created_at', d.created_at,
                       'recoveryVersion', _rcv_recovery_version(d.id), 'signed', exists (select 1 from rcv_signatures s where s.session_id = d.id), 'paused_at', d.paused_at, 'guided', true,
                       'signature', (select jsonb_build_object('signed_at', s.signed_at, 'signer_email', s.signer_name, 'method', s.method, 'signature_path', s.signature_path,
                                       'assisted_note', s.assisted_note, 'final_state', s.final_state) from rcv_signatures s where s.session_id = d.id)) order by d.created_at), '[]')
                     from rcv_sessions d where d.inbound_id = b.id and d.cancelled_at is null)) g
    from inbound_shipments b join orgs o on o.id = b.org_id
    where b.status = 'cancelled' and exists (select 1 from rcv_sessions d where d.inbound_id = b.id)
    order by b.reference offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 50), 1), 50)) q);
end $$;
create or replace function public.rcv_close_delivery(p_delivery uuid, p_version text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); c rcv_corrections; d rcv_sessions; cid uuid := gen_random_uuid(); req jsonb := jsonb_build_object('delivery', p_delivery, 'action', 'close_delivery');
begin
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('state', 'already_resolved', 'message', 'This shipment was already closed.'); end if;
  select * into d from rcv_sessions where id = p_delivery for update;
  if not found then raise exception 'Receiving shipment not found' using errcode = 'P0002'; end if;
  if _rcv_recovery_version(d.id) is distinct from p_version then return jsonb_build_object('state', 'changed', 'message', 'This shipment changed since you opened it. Review it again.'); end if;
  if d.cancelled_at is not null or d.reversed_at is not null then return jsonb_build_object('state', 'already_resolved', 'message', 'This shipment was already closed.'); end if;
  if exists (select 1 from rcv_receipts r where r.session_id = d.id and r.reversed_at is null) then
    raise exception 'This shipment still has received units. Reverse its receipts first.' using errcode = '55000';
  end if;
  perform _rcv_cancel_session(d.id, cid, 'Closed after the booking was cancelled');
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, session_ids, before, after, location_note, outcome, actor_id, actor_name)
  values (cid, d.org_id, p_key, 'close_delivery', req, 'Closed after the booking was cancelled', d.inbound_id, array[d.id], jsonb_build_object('paused', d.paused_at is not null),
    jsonb_build_object('cancelled', true), 'Pallets and evidence kept for the record.', 'applied', o, (select coalesce(full_name, email) from profiles where id = o));
  perform set_config('shipbay.rcv_lifecycle', 'off', true);
  return jsonb_build_object('state', 'resolved', 'message', 'Shipment closed. Its pallets and evidence stay on record.');
end $$;
do $g$ declare f text; begin
  foreach f in array array['public.rcv_needs_resolution_page(integer,integer)', 'public.rcv_close_delivery(uuid,text,text)'] loop
    execute format('revoke all on function %s from public, anon', f); execute format('grant execute on function %s to authenticated', f);
  end loop;
  execute 'revoke all on function public._rcv_recovery_version(uuid) from public, anon, authenticated';
end $g$;
