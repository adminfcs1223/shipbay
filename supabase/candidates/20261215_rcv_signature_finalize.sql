-- Souled receiving transfer, backend slice 3 (DEV ONLY until verified): signed completion, final shortages, session lists.
-- Souled reference (export 34fd151): guided_sign_completion_trusted, _guided_signature_immutable, guided_finalize_po_trusted,
-- guided_sessions, guided_receiving_sessions, guided_po_closed_sessions, _rcv_unfinished, guided_receiving_session.
-- Adapters: the warehouse owner -> a ShipBay admin login (shipbay_admin); PO "Received" + discrepancy records -> the booking's
-- status (received, or discrepancy when a shortage is declared) with the shortages kept on the booking (rcv_final); positions
-- P-01..P-66 and STG-01/02 exactly as in Souled. Additive only.

alter table public.inbound_shipments add column if not exists rcv_final jsonb;

create table if not exists public.rcv_signatures (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  session_id uuid not null unique references public.rcv_sessions(id),
  client_key text not null,
  signer_id uuid not null, signer_name text,
  method text not null check (method in ('drawn', 'staff_assisted')),
  signature_path text, assisted_note text,
  final_state jsonb not null,
  signed_at timestamptz not null default now()
);
alter table public.rcv_signatures enable row level security;
do $p$ begin
  if not exists (select 1 from pg_policies where tablename = 'rcv_signatures' and policyname = 'rcv_signatures_staff_read') then
    create policy rcv_signatures_staff_read on public.rcv_signatures for select to authenticated using (is_wms_staff()); end if;
end $p$;
revoke insert, update, delete on public.rcv_signatures from anon, authenticated;

create or replace function public._rcv_signature_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'Signed receiving acknowledgements cannot be changed' using errcode = '55000';
end $$;
do $t$ begin
  if not exists (select 1 from pg_trigger where tgname = 'rcv_signatures_immutable') then
    create trigger rcv_signatures_immutable before update or delete on public.rcv_signatures for each row execute function public._rcv_signature_immutable(); end if;
  if not exists (select 1 from pg_trigger where tgname = 'rcv_signatures_fence') then
    create trigger rcv_signatures_fence before insert on public.rcv_signatures for each row execute function public._rcv_lifecycle_fence(); end if;
end $t$;

-- who is calling (the bridge acts as this login in the trusted functions)
create or replace function public.rcv_whoami() returns uuid language sql stable security definer set search_path to 'public' as $$
  select case when is_wms_staff() then auth.uid() end;
$$;

-- guided_sign_completion_trusted: placements come from the bridge's fresh Nexus read, never from the browser
create or replace function public.rcv_sign_completion_trusted(p_actor uuid, p_session uuid, p_key text, p_method text, p_signature text, p_note text,
  p_placements jsonb, p_verified_at timestamptz) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare d rcv_sessions; sig rcv_signatures; sp rcv_session_pallets; state jsonb; v_who text;
begin
  perform _rcv_assert_open(p_session);
  if p_actor is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  if not is_wms_staff() then raise exception 'Warehouse access denied' using errcode = '42501'; end if;
  select * into d from rcv_sessions where id = p_session for update;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  select * into sig from rcv_signatures where session_id = d.id;
  if found then
    if sig.client_key = p_key then return jsonb_build_object('signedAt', sig.signed_at, 'method', sig.method, 'duplicate', true); end if;
    raise exception 'This shipment is already signed' using errcode = '23505';
  end if;
  if p_key is null or length(p_key) not between 8 and 120 then raise exception 'Malformed request' using errcode = '22023'; end if;
  if d.paused_at is not null then raise exception 'Resume receiving first' using errcode = '55000'; end if;
  if d.zone_confirmed_at is null or not exists (select 1 from rcv_session_pallets where session_id = d.id) then
    raise exception 'Finish every pallet first' using errcode = '55000';
  end if;
  if p_verified_at is null or p_verified_at < now() - interval '30 seconds' or p_verified_at > now() + interval '5 seconds' then
    raise exception 'Pallet locations could not be verified just now' using errcode = '55000';
  end if;
  for sp in select * from rcv_session_pallets where session_id = d.id loop
    if sp.inspected_at is null or sp.counted_at is null or sp.label_ack_at is null then raise exception 'Finish every pallet first' using errcode = '55000'; end if;
    if not exists (select 1 from jsonb_array_elements(coalesce(p_placements, '[]')) x
        where x ->> 'spId' = sp.id::text and coalesce(x ->> 'location', '') ~ '^(P-(0[1-9]|[1-5][0-9]|6[0-6])|STG-0[12])$') then
      raise exception 'Every pallet must be placed first' using errcode = '55000';
    end if;
  end loop;
  if p_method = 'drawn' then
    if p_signature is null or length(p_signature) not between 20 and 200000 or p_signature !~ '^[ML0-9 .,-]+$' or p_signature !~ 'L' then
      raise exception 'Sign with your finger first' using errcode = '22023';
    end if;
  elsif p_method = 'staff_assisted' then
    if length(btrim(coalesce(p_note, ''))) = 0 or length(p_note) > 500 then raise exception 'Name who assisted' using errcode = '22023'; end if;
  else
    raise exception 'Malformed request' using errcode = '22023';
  end if;
  select coalesce(full_name, email) into v_who from profiles where id = p_actor;
  select jsonb_build_object('poId', d.inbound_id, 'palletCount', d.pallet_count, 'pallets', coalesce(jsonb_agg(jsonb_build_object(
      'code', p.psku, 'counts', s.counts, 'quarantine', s.quarantine, 'receiptId', s.receipt_id,
      'location', (select x ->> 'location' from jsonb_array_elements(coalesce(p_placements, '[]')) x where x ->> 'spId' = s.id::text limit 1))
      order by s.position), '[]'))
    into state from rcv_session_pallets s join wms_pallets p on p.id = s.pallet_id where s.session_id = d.id;
  insert into rcv_signatures (org_id, session_id, client_key, signer_id, signer_name, method, signature_path, assisted_note, final_state)
  values (d.org_id, d.id, p_key, p_actor, v_who, p_method,
    case when p_method = 'drawn' then p_signature end, case when p_method = 'staff_assisted' then left(btrim(p_note), 500) end, state)
  returning * into sig;
  return jsonb_build_object('signedAt', sig.signed_at, 'method', sig.method, 'duplicate', false);
end $$;

-- guided_finalize_po_trusted: a ShipBay admin declares that nothing more is coming; what is still open becomes the final shortage
create or replace function public.rcv_finalize_booking_trusted(p_actor uuid, p_session uuid, p_expected jsonb, p_placements jsonb, p_verified_at timestamptz, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d rcv_sessions; b inbound_shipments; il record; e jsonb; shortages jsonb := '[]'; remaining int; reported int; delta int; n text := btrim(coalesce(p_note, ''));
  expected_sp uuid[]; placed_sp uuid[]; any_short boolean := false; v_lines int;
begin
  perform _rcv_assert_open(p_session);
  if p_actor is null or not exists (select 1 from profiles where id = p_actor and active is not false and role = 'shipbay_admin') then
    raise exception 'Only a ShipBay admin can declare final booking shortages.' using errcode = '42501';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  select * into d from rcv_sessions where id = p_session;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  perform 1 from rcv_sessions w where w.inbound_id = d.inbound_id order by w.id for update;
  select * into b from inbound_shipments where id = d.inbound_id for update;
  if not found then raise exception 'PO was removed. Receiving history is preserved; contact the owner.' using errcode = 'P0002'; end if;
  if b.rcv_final is not null then
    if b.rcv_final ->> 'note' is distinct from n then raise exception 'Finalization was already recorded with a different note.' using errcode = '23505'; end if;
    return jsonb_build_object('duplicate', true, 'session', rcv_session(d.id));
  end if;
  if n = '' or length(n) > 2000 then raise exception 'Explain why no further deliveries are expected.' using errcode = '22023'; end if;
  if jsonb_typeof(p_expected) is distinct from 'array' or jsonb_typeof(p_placements) is distinct from 'array' then raise exception 'Malformed finalization' using errcode = '22023'; end if;
  if p_verified_at is null or p_verified_at < clock_timestamp() - interval '30 seconds' or p_verified_at > clock_timestamp() + interval '5 seconds' then
    raise exception 'Placement verification expired. Refresh and try again.' using errcode = '55000';
  end if;
  select array_agg(sp.id order by sp.id) into expected_sp from rcv_session_pallets sp join rcv_sessions w on w.id = sp.session_id
   join wms_pallets p on p.id = sp.pallet_id
   where w.inbound_id = d.inbound_id and w.cancelled_at is null and w.reversed_at is null and p.status <> 'void';
  select array_agg((o ->> 'spId')::uuid order by (o ->> 'spId')::uuid) into placed_sp from jsonb_array_elements(p_placements) o
   where o ->> 'location' ~ '^(P-(0[1-9]|[1-5][0-9]|6[0-6])|STG-0[12])$';
  if expected_sp is null or expected_sp is distinct from placed_sp
     or exists (select 1 from rcv_session_pallets sp where sp.id = any(expected_sp) and (sp.counted_at is null or sp.label_ack_at is null))
     or exists (select 1 from rcv_sessions w where w.inbound_id = d.inbound_id and w.cancelled_at is null and w.reversed_at is null and w.paused_at is not null) then
    raise exception 'Every pallet must be counted, labelled and placed before finalizing.' using errcode = '55000';
  end if;
  select count(*) into v_lines from inbound_lines where inbound_id = b.id;
  if jsonb_array_length(p_expected) <> v_lines then raise exception 'PO lines changed. Refresh before finalizing.' using errcode = '40001'; end if;
  for il in select * from inbound_lines where inbound_id = b.id order by created_at, id loop
    select x into e from jsonb_array_elements(p_expected) x where x ->> 'lineId' = il.id::text;
    if e is null or coalesce((e ->> 'qtyOrdered')::int, 0) <> coalesce(il.qty_expected, 0) or coalesce((e ->> 'qtyReceived')::int, 0) <> coalesce(il.qty_received, 0)
       or coalesce((e ->> 'qtyDamaged')::int, 0) <> il.qty_damaged then
      raise exception 'PO counts changed. Refresh before finalizing.' using errcode = '40001';
    end if;
    remaining := greatest(0, coalesce(il.qty_expected, 0) - coalesce(il.qty_received, 0) - il.qty_damaged);
    select coalesce(sum(coalesce((r ->> 'missing')::int, 0)), 0) into reported from rcv_receipts rc cross join lateral jsonb_array_elements(rc.lines) r
     where rc.inbound_id = b.id and rc.reversed_at is null and r ->> 'lineId' = il.id::text;
    delta := greatest(0, remaining - reported);
    if delta > 0 then any_short := true; end if;
    shortages := shortages || jsonb_build_array(jsonb_build_object('lineId', il.id, 'skuId', il.sku_id, 'finalMissing', remaining, 'previouslyReported', reported, 'newShortage', delta));
  end loop;
  update inbound_shipments set status = case when any_short or exists (select 1 from jsonb_array_elements(shortages) s where (s ->> 'finalMissing')::int > 0) then 'discrepancy' else 'received' end,
    received_at = coalesce(received_at, now()),
    rcv_final = jsonb_build_object('at', now(), 'actor', p_actor, 'sessionId', d.id, 'note', n, 'shortages', shortages)
   where id = b.id;
  insert into wms_activity (org_id, kind, qty, ref, actor, actor_name, detail)
  values (b.org_id, 'booking_finalized', 1, b.reference, p_actor, (select coalesce(full_name, email) from profiles where id = p_actor), jsonb_build_object('booking', b.id, 'shortages', shortages, 'note', n));
  return jsonb_build_object('duplicate', false, 'session', rcv_session(d.id));
end $$;

-- guided_sessions + guided_receiving_sessions: the open (not cancelled) guided shipments, newest first, 50
create or replace function public.rcv_sessions_list() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(x order by x ->> 'deliveredAt' desc), '[]') from (
    select jsonb_build_object('id', d.id, 'orgId', d.org_id, 'client', o.name, 'poId', d.inbound_id, 'poNumber', b.reference,
      'supplier', coalesce(nullif(b.origin, ''), o.name), 'parcelId', d.parcel_id,
      'deliveredAt', d.delivered_at, 'palletCount', d.pallet_count, 'paused', d.paused_at is not null,
      'counted', (select count(*) from rcv_session_pallets sp where sp.session_id = d.id and sp.counted_at is not null),
      'placed', (select count(*) from rcv_session_pallets sp join wms_pallets p on p.id = sp.pallet_id join locations l on l.id = p.location_id
                  where sp.session_id = d.id and sp.label_ack_at is not null and l.code <> 'RCV-OUT'),
      'signed', exists (select 1 from rcv_signatures g where g.session_id = d.id), 'poExists', b.id is not null) x
    from rcv_sessions d join orgs o on o.id = d.org_id left join inbound_shipments b on b.id = d.inbound_id
    where d.cancelled_at is null and d.reversed_at is null
    order by d.delivered_at desc limit 50) q);
end $$;

-- guided_po_closed_sessions
create or replace function public.rcv_po_closed_sessions(p_inbound uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  return (select jsonb_build_object('closed', count(*), 'lastClosedAt', max(coalesce(d.cancelled_at, d.reversed_at)))
    from rcv_sessions d where d.inbound_id = p_inbound and (d.cancelled_at is not null or d.reversed_at is not null));
end $$;

-- the receive screen's booking list (Souled's staff PO list): approved bookings still open for receiving, with their lines
create or replace function public.rcv_open_bookings() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(x order by x ->> 'expectedAt' nulls last, x ->> 'poNumber'), '[]') from (
    select jsonb_build_object('poId', b.id, 'poNumber', b.reference, 'orgId', b.org_id, 'client', o.name, 'supplier', coalesce(nullif(b.origin, ''), o.name),
      'status', b.status, 'expectedAt', b.expected_at, 'pallets', b.pallets, 'cartons', b.cartons, 'carrier', b.carrier, 'tracking', b.tracking,
      'lines', coalesce((select jsonb_agg(jsonb_build_object('lineId', il.id, 'sku', s.sku, 'name', s.name, 'variant', s.variant,
          'itemRef', upper(coalesce(nullif(s.barcode, ''), s.sku)), 'barcode', s.barcode, 'imageUrl', s.image_url,
          'qtyOrdered', il.qty_expected, 'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', il.qty_damaged) order by il.created_at, s.sku)
        from inbound_lines il join skus s on s.id = il.sku_id where il.inbound_id = b.id), '[]')) x
    from inbound_shipments b join orgs o on o.id = b.org_id
    where b.approved_at is not null and b.status in ('expected', 'in_transit') and b.rcv_final is null
      and not exists (select 1 from wms_receipt_links k where k.inbound_id = b.id and k.mode = 'final')) q);
end $$;

-- the session read: signature, final declaration and whether the booking still exists (guided_receiving_session)
do $r$ declare v_def text; v_old text := $q$'uploadFolder', d.org_id || '/receiving/' || d.id);$q$; begin
  v_def := pg_get_functiondef('public.rcv_session(uuid)'::regprocedure);
  if position(v_old in v_def) = 0 then raise exception 'The expected line was not found in rcv_session. Nothing was changed.'; end if;
  execute replace(v_def, v_old, $q$'uploadFolder', d.org_id || '/receiving/' || d.id,
    'poExists', b.id is not null,
    'signature', (select jsonb_build_object('signedAt', g.signed_at, 'method', g.method) from rcv_signatures g where g.session_id = d.id),
    'finalReceiving', case when b.rcv_final is not null then jsonb_build_object('at', b.rcv_final ->> 'at', 'note', b.rcv_final ->> 'note') end);$q$);
end $r$;

do $g$ declare f text; begin
  foreach f in array array['public.rcv_whoami()', 'public.rcv_sessions_list()', 'public.rcv_po_closed_sessions(uuid)', 'public.rcv_open_bookings()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public.rcv_sign_completion_trusted(uuid,uuid,text,text,text,text,jsonb,timestamptz)',
    'public.rcv_finalize_booking_trusted(uuid,uuid,jsonb,jsonb,timestamptz,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $g$;
