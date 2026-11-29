-- Souled receiving transfer, backend slice 1 (DEV ONLY until verified; Derek, 2026-11-29 "COMPLETE SOULED RECEIVING SYSTEM TRANSFER").
-- Ports Souled's guided-receiving session model onto ShipBay's own records. Souled reference: guided_start_arrival,
-- guided_confirm_zone, guided_pause, guided_save_delivery_inspection, guided_ack_label, guided_session, _guided_assert_open,
-- _guided_sp, _guided_lifecycle_fence (export 34fd151, effective schema 2026-11-29 20:47 UTC).
-- Adapters (the only differences): Souled owner -> ShipBay client brand (org); purchase order -> inbound booking
-- (inbound_shipments / inbound_lines); pallets PAL-nnnn -> ShipBay pallets SB-PAL-nnnnnn (wms_pallets, same id sequence as every
-- other ShipBay pallet); Demo/Live mode dropped (the dev database is the test environment); parcel = the booking itself.
-- Additive: new rcv_* tables and functions only. No existing table, function, pallet, stock or Nexus record is changed.
-- Arrival creates pallet records only: no stock, no Nexus request (exactly as in Souled).

create table if not exists public.rcv_sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  inbound_id uuid not null references public.inbound_shipments(id),
  client_key text not null unique,
  parcel_id text,
  delivered_at timestamptz not null default now(),
  recorded_by uuid not null references public.profiles(id),
  recorded_by_name text,
  note text not null default '',
  pallet_count integer not null check (pallet_count between 1 and 50),
  zone_confirmed_at timestamptz, zone_confirmed_by uuid,
  paused_at timestamptz, paused_note text,
  shipment_identity jsonb,
  reversed_at timestamptz, reversal_id uuid,
  cancelled_at timestamptz, cancel_correction_id uuid, cancel_reason text,
  created_at timestamptz not null default now()
);
create index if not exists rcv_sessions_inbound_idx on public.rcv_sessions (inbound_id);

create table if not exists public.rcv_session_pallets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  session_id uuid not null references public.rcv_sessions(id),
  pallet_id uuid not null unique references public.wms_pallets(id),
  position integer not null,
  register_request_id uuid not null default gen_random_uuid(),
  inspection jsonb, inspected_at timestamptz, inspected_by uuid,
  counts jsonb, quarantine jsonb, count_note text, counted_at timestamptz, counted_by uuid,
  receipt_id uuid,
  label_ack_at timestamptz, label_ack_by uuid,
  book_verified_location text, book_verified_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (session_id, position)
);

create table if not exists public.rcv_photos (
  id uuid primary key,
  org_id uuid not null references public.orgs(id),
  session_id uuid not null references public.rcv_sessions(id),
  session_pallet_id uuid references public.rcv_session_pallets(id),
  line_id text,
  evidence_kind text check (evidence_kind is null or evidence_kind in ('inspection', 'damaged', 'wrong', 'extra', 'missing')),
  storage_path text not null, content_type text not null, byte_size integer not null,
  uploaded_by uuid not null, created_at timestamptz not null default now()
);

alter table public.rcv_sessions enable row level security;
alter table public.rcv_session_pallets enable row level security;
alter table public.rcv_photos enable row level security;
do $p$ begin
  if not exists (select 1 from pg_policies where tablename = 'rcv_sessions' and policyname = 'rcv_sessions_staff_read') then
    create policy rcv_sessions_staff_read on public.rcv_sessions for select to authenticated using (is_wms_staff()); end if;
  if not exists (select 1 from pg_policies where tablename = 'rcv_session_pallets' and policyname = 'rcv_session_pallets_staff_read') then
    create policy rcv_session_pallets_staff_read on public.rcv_session_pallets for select to authenticated using (is_wms_staff()); end if;
  if not exists (select 1 from pg_policies where tablename = 'rcv_photos' and policyname = 'rcv_photos_staff_read') then
    create policy rcv_photos_staff_read on public.rcv_photos for select to authenticated using (is_wms_staff()); end if;
end $p$;
revoke insert, update, delete on public.rcv_sessions, public.rcv_session_pallets, public.rcv_photos from anon, authenticated;

-- _guided_assert_open: a cancelled or reversed shipment refuses all further floor work
create or replace function public._rcv_assert_open(p_session uuid) returns void
language plpgsql stable security definer set search_path to 'public' as $$
declare w rcv_sessions;
begin
  if coalesce(current_setting('shipbay.rcv_lifecycle', true), '') = 'on' or p_session is null then return; end if;
  select * into w from rcv_sessions where id = p_session;
  if w.id is not null and (w.cancelled_at is not null or w.reversed_at is not null) then
    raise exception 'Receiving Cancelled — This shipment was closed by an administrator.' using errcode = '55000';
  end if;
end $$;

-- _guided_lifecycle_fence: the same refusal enforced on the tables, whatever path writes to them
create or replace function public._rcv_lifecycle_fence() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if coalesce(current_setting('shipbay.rcv_lifecycle', true), '') = 'on' then return new; end if;
  if tg_table_name = 'rcv_sessions' then
    if (old.cancelled_at is not null or old.reversed_at is not null) then
      raise exception 'Receiving Cancelled — This shipment was closed by an administrator.' using errcode = '55000';
    end if;
  else
    perform _rcv_assert_open(new.session_id);
  end if;
  return new;
end $$;
do $t$ begin
  if not exists (select 1 from pg_trigger where tgname = 'rcv_sessions_fence') then
    create trigger rcv_sessions_fence before update on public.rcv_sessions for each row execute function public._rcv_lifecycle_fence(); end if;
  if not exists (select 1 from pg_trigger where tgname = 'rcv_session_pallets_fence') then
    create trigger rcv_session_pallets_fence before insert or update on public.rcv_session_pallets for each row execute function public._rcv_lifecycle_fence(); end if;
  if not exists (select 1 from pg_trigger where tgname = 'rcv_photos_fence') then
    create trigger rcv_photos_fence before insert on public.rcv_photos for each row execute function public._rcv_lifecycle_fence(); end if;
end $t$;

-- guided_session: the session as the receiving screens read it (same keys as Souled; 3PL fields in place of Amazon ones)
create or replace function public.rcv_session(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare d rcv_sessions; b inbound_shipments; o orgs;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  select * into d from rcv_sessions where id = p_session;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  select * into b from inbound_shipments where id = d.inbound_id;
  select * into o from orgs where id = d.org_id;
  return jsonb_build_object(
    'id', d.id, 'orgId', d.org_id, 'client', o.name, 'poId', d.inbound_id, 'poNumber', b.reference, 'supplier', coalesce(nullif(b.origin, ''), o.name),
    'poStatus', b.status, 'parcelId', d.parcel_id, 'deliveredAt', d.delivered_at, 'palletCount', d.pallet_count, 'note', d.note,
    'zoneConfirmedAt', d.zone_confirmed_at, 'pausedAt', d.paused_at, 'pausedNote', d.paused_note,
    'cancelled', case when d.cancelled_at is not null or d.reversed_at is not null then
       jsonb_build_object('at', coalesce(d.cancelled_at, d.reversed_at), 'reason', d.cancel_reason) end,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('lineId', il.id, 'sku', s.sku, 'name', s.name, 'variant', s.variant,
        'itemRef', upper(coalesce(nullif(s.barcode, ''), s.sku)), 'barcode', s.barcode, 'imageUrl', s.image_url, 'casePack', null,
        'qtyOrdered', il.qty_expected, 'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', 0) order by il.created_at, s.sku)
      from inbound_lines il join skus s on s.id = il.sku_id where il.inbound_id = d.inbound_id), '[]'),
    'pallets', coalesce((select jsonb_agg(jsonb_build_object(
        'id', sp.id, 'palletId', p.id, 'code', p.psku, 'position', sp.position, 'createdAt', p.created_at, 'status', p.status, 'held', p.held,
        'registerRequestId', sp.register_request_id, 'nexusLocation', loc.code, 'nexusUpdatedAt', p.stored_at,
        'movement', (select jsonb_build_object('id', n.id, 'state', n.state, 'to', n.to_code, 'action', n.kind, 'zoneStatus', n.zone_status)
                       from wms_nexus_ops n where n.pallet_id = p.id order by n.created_at desc limit 1),
        'inspection', sp.inspection, 'inspectedAt', sp.inspected_at, 'counts', sp.counts, 'quarantine', sp.quarantine,
        'countNote', sp.count_note, 'countedAt', sp.counted_at, 'receiptId', sp.receipt_id, 'labelAckAt', sp.label_ack_at,
        'photoCount', (select count(*) from rcv_photos ph where ph.session_pallet_id = sp.id),
        'items', coalesce((select jsonb_agg(jsonb_build_object('item_ref', x.item_ref, 'quantity', x.q) order by x.item_ref)
                    from (select coalesce(c.item_no, c.item_name) item_ref, sum(coalesce(c.units_per_carton, 0)) q from wms_cartons c
                          where c.pallet_id = p.id group by 1) x), '[]')) order by sp.position)
      from rcv_session_pallets sp join wms_pallets p on p.id = sp.pallet_id left join locations loc on loc.id = p.location_id
      where sp.session_id = d.id), '[]'),
    'evidence', coalesce((select jsonb_agg(jsonb_build_object('spId', x.session_pallet_id, 'lineId', x.line_id, 'kind', x.evidence_kind, 'count', x.n))
      from (select ph.session_pallet_id, ph.line_id, ph.evidence_kind, count(*) n from rcv_photos ph
            where ph.session_id = d.id and ph.evidence_kind is not null group by 1, 2, 3) x), '[]'),
    'uploadFolder', d.org_id || '/receiving/' || d.id);
end $$;

-- guided_start_arrival
create or replace function public.rcv_start_arrival(p_inbound uuid, p_client_key text, p_parcel_id text, p_pallet_count integer, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d rcv_sessions; b inbound_shipments; v_parcel text := nullif(btrim(coalesce(p_parcel_id, '')), ''); i int; p wms_pallets; v_who text; v_key text;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  if coalesce(btrim(p_client_key), '') = '' or length(p_client_key) > 100 then raise exception 'Missing request key' using errcode = '22023'; end if;
  select * into b from inbound_shipments where id = p_inbound for update;
  if not found then raise exception 'PO not found' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where client_key = p_client_key;
  if found then
    if d.inbound_id <> p_inbound or d.pallet_count is distinct from p_pallet_count or d.parcel_id is distinct from v_parcel then
      raise exception 'This arrival key was already used for a different delivery' using errcode = '23505';
    end if;
    return jsonb_build_object('deliveryId', d.id, 'duplicate', true);
  end if;
  if p_pallet_count is null or p_pallet_count < 1 or p_pallet_count > 50 then
    raise exception 'Enter how many pallets physically arrived (1–50)' using errcode = '22023';
  end if;
  if b.approved_at is null or b.status not in ('expected', 'in_transit')
     or exists (select 1 from wms_receipt_links where inbound_id = b.id and mode = 'final') then
    raise exception 'This PO is not open for receiving' using errcode = '55000';
  end if;
  -- ShipBay bookings are one shipment each: a parcel id, when given, must be the booking's own reference or tracking
  if v_parcel is not null and v_parcel is distinct from b.reference and v_parcel is distinct from b.tracking then
    raise exception 'That shipment / parcel is not on this PO' using errcode = '22023';
  end if;
  if exists (select 1 from rcv_sessions w join rcv_session_pallets sp on sp.session_id = w.id join wms_pallets pl on pl.id = sp.pallet_id
              left join locations loc on loc.id = pl.location_id
             where w.inbound_id = p_inbound and w.parcel_id is not distinct from v_parcel and w.cancelled_at is null and w.reversed_at is null
               and pl.status <> 'void' and (sp.counted_at is null or sp.label_ack_at is null or coalesce(loc.code, '') !~ '^(P-|STG-)')) then
    raise exception 'An arrival for this PO and shipment is still open — continue it instead of starting another' using errcode = '55000';
  end if;
  if length(coalesce(p_note, '')) > 2000 then raise exception 'Note is too long' using errcode = '22023'; end if;
  select coalesce(full_name, email) into v_who from profiles where id = auth.uid();
  insert into rcv_sessions (org_id, inbound_id, client_key, parcel_id, recorded_by, recorded_by_name, note, pallet_count)
  values (b.org_id, b.id, p_client_key, v_parcel, auth.uid(), v_who, btrim(coalesce(p_note, '')), p_pallet_count)
  on conflict (client_key) do nothing returning * into d;
  if d.id is null then
    select * into d from rcv_sessions where client_key = p_client_key;
    return jsonb_build_object('deliveryId', d.id, 'duplicate', true);
  end if;
  v_key := 'rcv:' || d.id;
  for i in 1..p_pallet_count loop
    insert into wms_pallets (psku, org_id, inbound_id, status, item_name, reference, notes, batch_key, batch_pos, batch_size, client_key,
                             received_by, received_by_name, created_source, created_reason)
    values ('SB-PAL-' || lpad(nextval('wms_psku_seq')::text, 6, '0'), b.org_id, b.id, 'open',
            'Receiving ' || coalesce(nullif(b.reference, ''), 'booking') || ' · pallet ' || i || ' of ' || p_pallet_count, b.reference,
            nullif(btrim(coalesce(p_note, '')), ''), v_key, i, p_pallet_count, v_key || ':' || i, auth.uid(), v_who, 'guided_receiving', null)
    returning * into p;
    insert into rcv_session_pallets (org_id, session_id, pallet_id, position) values (b.org_id, d.id, p.id, i);
  end loop;
  return jsonb_build_object('deliveryId', d.id, 'duplicate', false);
end $$;

-- guided_confirm_zone
create or replace function public.rcv_confirm_zone(p_session uuid) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  perform _rcv_assert_open(p_session);
  update rcv_sessions set zone_confirmed_at = coalesce(zone_confirmed_at, now()), zone_confirmed_by = coalesce(zone_confirmed_by, auth.uid()) where id = p_session;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  return rcv_session(p_session);
end $$;

-- guided_pause: a note pauses, an empty note continues
create or replace function public.rcv_pause(p_session uuid, p_note text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare n text := btrim(coalesce(p_note, ''));
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  perform _rcv_assert_open(p_session);
  if length(n) > 2000 then raise exception 'Note is too long' using errcode = '22023'; end if;
  update rcv_sessions set paused_at = case when n = '' then null else now() end, paused_note = nullif(n, '') where id = p_session;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  return rcv_session(p_session);
end $$;

-- guided_save_delivery_inspection: written once, to every pallet not yet inspected or counted; any issue needs a photo
create or replace function public.rcv_save_delivery_inspection(p_session uuid, p_inspection jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare d rcv_sessions; k text; clean jsonb := '{}'; anyissue boolean := false; note text; marked jsonb := '[]'; codes text[]; n int;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  perform _rcv_assert_open(p_session);
  select * into d from rcv_sessions where id = p_session for update;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  if d.paused_at is not null then raise exception 'This shipment is paused' using errcode = '55000'; end if;
  if jsonb_typeof(p_inspection) is distinct from 'object' then raise exception 'Malformed inspection' using errcode = '22023'; end if;
  foreach k in array array['brokenPallet', 'crushed', 'damagedCases', 'brokenWrap', 'water', 'exposed'] loop
    if jsonb_typeof(p_inspection -> k) is distinct from 'boolean' then raise exception 'Answer every inspection check' using errcode = '22023'; end if;
    clean := clean || jsonb_build_object(k, (p_inspection ->> k)::boolean);
    anyissue := anyissue or (p_inspection ->> k)::boolean;
  end loop;
  note := btrim(coalesce(p_inspection ->> 'note', ''));
  if length(note) > 2000 then raise exception 'Note is too long' using errcode = '22023'; end if;
  if p_inspection ? 'pallets' then
    if jsonb_typeof(p_inspection -> 'pallets') <> 'array' or jsonb_array_length(p_inspection -> 'pallets') > 100 then
      raise exception 'Malformed pallet list' using errcode = '22023';
    end if;
    select array_agg(p.psku order by sp.position) into codes from rcv_session_pallets sp join wms_pallets p on p.id = sp.pallet_id
     where sp.session_id = p_session and p.psku in (select jsonb_array_elements_text(p_inspection -> 'pallets'));
    if coalesce(array_length(codes, 1), 0) <> (select count(distinct x) from jsonb_array_elements_text(p_inspection -> 'pallets') x) then
      raise exception 'That pallet is not part of this shipment' using errcode = '22023';
    end if;
    if anyissue then marked := to_jsonb(coalesce(codes, '{}'::text[])); end if;
  end if;
  if anyissue and not exists (select 1 from rcv_photos ph where ph.session_id = p_session and ph.session_pallet_id is not null and ph.evidence_kind = 'inspection') then
    raise exception 'Take a photo of the damage' using errcode = '22023';
  end if;
  select count(*) into n from rcv_session_pallets where session_id = p_session and inspected_at is null and counted_at is null;
  if n > 0 then
    update rcv_session_pallets
       set inspection = clean || jsonb_build_object('note', note, 'issue', anyissue, 'scope', 'delivery', 'coveredPallets', n, 'pallets', marked),
           inspected_at = now(), inspected_by = auth.uid(), updated_at = now()
     where session_id = p_session and inspected_at is null and counted_at is null;
  end if;
  return rcv_session(p_session);
end $$;

-- guided_ack_label: "Label Attached" only after the pallet is counted; written once
create or replace function public.rcv_ack_label(p_sp uuid) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare sp rcv_session_pallets;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  select * into sp from rcv_session_pallets where id = p_sp for update;
  if sp.id is null then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  perform _rcv_assert_open(sp.session_id);
  if sp.counted_at is null then raise exception 'Count this pallet before labelling it' using errcode = '55000'; end if;
  update rcv_session_pallets set label_ack_at = coalesce(label_ack_at, now()), label_ack_by = coalesce(label_ack_by, auth.uid()), updated_at = now() where id = p_sp;
  return rcv_session(sp.session_id);
end $$;

-- guided_registration_target: what the bridge needs before it registers a pallet INBOUND in RCV-OUT
create or replace function public.rcv_registration_target(p_sp uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare sp rcv_session_pallets; d rcv_sessions; p wms_pallets;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  select * into sp from rcv_session_pallets where id = p_sp;
  if not found then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where id = sp.session_id;
  if d.cancelled_at is not null or d.reversed_at is not null then raise exception 'Receiving Cancelled — This shipment was closed by an administrator.' using errcode = '55000'; end if;
  if d.zone_confirmed_at is null then raise exception 'Confirm the pallets are in RECEIVING / OUTBOUND first' using errcode = '55000'; end if;
  if d.paused_at is not null then raise exception 'This receiving session is paused' using errcode = '55000'; end if;
  select * into p from wms_pallets where id = sp.pallet_id;
  return jsonb_build_object('palletId', p.id, 'pallet', p.psku, 'requestId', sp.register_request_id, 'orgId', d.org_id);
end $$;

do $g$ declare f text; begin
  foreach f in array array['public.rcv_session(uuid)', 'public.rcv_start_arrival(uuid,text,text,integer,text)', 'public.rcv_confirm_zone(uuid)',
    'public.rcv_pause(uuid,text)', 'public.rcv_save_delivery_inspection(uuid,jsonb)', 'public.rcv_ack_label(uuid)', 'public.rcv_registration_target(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  execute 'revoke all on function public._rcv_assert_open(uuid) from public, anon, authenticated';
  execute 'revoke all on function public._rcv_lifecycle_fence() from public, anon, authenticated';
end $g$;
