-- Souled receiving transfer, backend slice 2 (DEV ONLY until verified): evidence photos, pallet-by-pallet count and booking.
-- Souled reference (export 34fd151, effective schema 2026-11-29 20:47 UTC): attach_delivery_photo, guided_attach_photo,
-- guided_attach_evidence, guided_remove_unsaved_photo, guided_book_pallet_trusted, _guided_book_pallet_core, guided_book_pallet,
-- staff_book_delivery (quantity part).
-- Same rules as Souled, line for line: nominal = cases x per case + loose; physical = nominal - missing; damaged <= physical;
-- held extra <= good; damaged photo per line; damaged/missing need a note (Souled's default notes kept); booking takes damaged
-- against the open quantity first, then good, then missing; anything over the open quantity and every held extra or wrong
-- product goes to quarantine (never stock); a pallet must be Nexus-verified INBOUND in RCV-OUT before its first count; the
-- previous counted pallet must be labelled before the next is counted; a counted pallet is never counted twice.
-- Adapters: Souled's PO line quantities -> inbound_lines.qty_received (+ new qty_damaged); Souled's inventory lots + pallet_items ->
-- ShipBay's own stock ledger: the booked GOOD units go on the pallet as counted cartons and _wms_post_stock writes them to
-- inventory_moves at the pallet's position (RCV-OUT, not pickable) — one ledger, nothing duplicated. Lot cost (landed cost) is an
-- Amazon-seller feature and is not carried over. Photos: private bucket receiving-photos, path <org>/receiving/<session>/<photo>.
-- Additive only.

alter table public.inbound_lines add column if not exists qty_damaged integer not null default 0;

create table if not exists public.rcv_receipts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  session_id uuid not null references public.rcv_sessions(id),
  session_pallet_id uuid not null unique references public.rcv_session_pallets(id),
  inbound_id uuid not null references public.inbound_shipments(id),
  pallet_id uuid not null references public.wms_pallets(id),
  receipt_date date not null,
  recorded_by uuid not null, recorded_by_name text,
  note text not null default '',
  lines jsonb not null default '[]',
  good_units integer not null default 0,
  corrected_lines jsonb, correction_seq integer not null default 0,
  reversed_at timestamptz, reversal_id uuid,
  created_at timestamptz not null default now()
);
create table if not exists public.rcv_photo_removals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null, photo_id uuid not null, session_id uuid not null, session_pallet_id uuid,
  storage_path text not null, line_id text, evidence_kind text, uploaded_by uuid, uploaded_at timestamptz,
  removed_by uuid, removed_at timestamptz not null default now()
);
alter table public.rcv_receipts enable row level security;
alter table public.rcv_photo_removals enable row level security;
do $p$ begin
  if not exists (select 1 from pg_policies where tablename = 'rcv_receipts' and policyname = 'rcv_receipts_staff_read') then
    create policy rcv_receipts_staff_read on public.rcv_receipts for select to authenticated using (is_wms_staff()); end if;
  if not exists (select 1 from pg_policies where tablename = 'rcv_photo_removals' and policyname = 'rcv_photo_removals_staff_read') then
    create policy rcv_photo_removals_staff_read on public.rcv_photo_removals for select to authenticated using (is_wms_staff()); end if;
end $p$;
revoke insert, update, delete on public.rcv_receipts, public.rcv_photo_removals from anon, authenticated;
do $t$ begin
  if not exists (select 1 from pg_trigger where tgname = 'rcv_receipts_fence') then
    create trigger rcv_receipts_fence before insert on public.rcv_receipts for each row execute function public._rcv_lifecycle_fence(); end if;
end $t$;

-- private evidence bucket: staff upload only into an open session's own folder, staff read
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
select 'receiving-photos', 'receiving-photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp']
where not exists (select 1 from storage.buckets where id = 'receiving-photos');
create or replace function public._rcv_can_upload(p_org text, p_session text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select is_wms_staff() and exists (select 1 from rcv_sessions s where s.id::text = p_session and s.org_id::text = p_org
                                    and s.cancelled_at is null and s.reversed_at is null);
$$;
do $s$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'shipbay receiving photos upload') then
    create policy "shipbay receiving photos upload" on storage.objects for insert to authenticated with check (
      bucket_id = 'receiving-photos' and (storage.foldername(name))[2] = 'receiving'
      and lower(storage.extension(name)) = any (array['jpg', 'png', 'webp'])
      and public._rcv_can_upload((storage.foldername(name))[1], (storage.foldername(name))[3]));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'shipbay receiving photos read') then
    create policy "shipbay receiving photos read" on storage.objects for select to authenticated using (bucket_id = 'receiving-photos' and public.is_wms_staff());
  end if;
end $s$;

-- attach_delivery_photo + guided_attach_photo + guided_attach_evidence (one call in ShipBay)
create or replace function public.rcv_attach_photo(p_sp uuid, p_photo uuid, p_content_type text, p_byte_size integer, p_line text, p_kind text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sp rcv_session_pallets; d rcv_sessions; v_path text; v_ext text;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('inspection', 'damaged', 'missing', 'extra', 'wrong') then raise exception 'Unknown photo type' using errcode = '22023'; end if;
  select * into sp from rcv_session_pallets where id = p_sp;
  if sp.id is null then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where id = sp.session_id;
  perform _rcv_assert_open(d.id);
  if sp.counted_at is not null and p_kind <> 'inspection' then raise exception 'This pallet is already saved' using errcode = '55000'; end if;
  if p_line is not null and not exists (select 1 from inbound_lines il where il.inbound_id = d.inbound_id and il.id::text = p_line) then
    raise exception 'This product is not on the PO' using errcode = '22023';
  end if;
  v_ext := case p_content_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp' end;
  if v_ext is null then raise exception 'Photos must be JPEG, PNG or WebP' using errcode = '22023'; end if;
  if p_byte_size is null or p_byte_size < 1 or p_byte_size > 10485760 then raise exception 'Photos must be under 10 MB' using errcode = '22023'; end if;
  v_path := d.org_id || '/receiving/' || d.id || '/' || p_photo || '.' || v_ext;
  if not exists (select 1 from storage.objects where bucket_id = 'receiving-photos' and name = v_path) then
    raise exception 'Upload the photo first' using errcode = '22023';
  end if;
  insert into rcv_photos (id, org_id, session_id, session_pallet_id, line_id, evidence_kind, storage_path, content_type, byte_size, uploaded_by)
  values (p_photo, d.org_id, d.id, p_sp, p_line, p_kind, v_path, p_content_type, p_byte_size, auth.uid()) on conflict (id) do nothing;
  return jsonb_build_object('id', p_photo, 'lineId', p_line, 'kind', p_kind, 'palletSession', p_sp);
end $$;

-- guided_remove_unsaved_photo: only before the pallet (or, for inspection photos, the inspection) is saved; the removal is kept
create or replace function public.rcv_remove_unsaved_photo(p_sp uuid, p_line text, p_kind text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare sp rcv_session_pallets; d rcv_sessions; ph rcv_photos; left_n int;
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('inspection', 'damaged', 'missing', 'extra', 'wrong') then raise exception 'Unknown photo type' using errcode = '22023'; end if;
  select * into sp from rcv_session_pallets where id = p_sp for update;
  if sp.id is null then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where id = sp.session_id;
  perform _rcv_assert_open(d.id);
  if sp.counted_at is not null then raise exception 'This pallet is saved; its photos are kept' using errcode = '55000'; end if;
  if d.reversed_at is not null then raise exception 'This shipment was reversed' using errcode = '55000'; end if;
  if p_kind = 'inspection' and exists (select 1 from rcv_session_pallets o where o.session_id = d.id and o.inspected_at is not null) then
    raise exception 'The inspection is saved; its photos are kept' using errcode = '55000';
  end if;
  select * into ph from rcv_photos where session_pallet_id = p_sp and evidence_kind = p_kind and line_id is not distinct from p_line
   order by created_at desc, id desc limit 1 for update;
  if ph.id is null then raise exception 'No photo to remove' using errcode = 'P0002'; end if;
  insert into rcv_photo_removals (org_id, photo_id, session_id, session_pallet_id, storage_path, line_id, evidence_kind, uploaded_by, uploaded_at, removed_by)
  values (d.org_id, ph.id, d.id, p_sp, ph.storage_path, ph.line_id, ph.evidence_kind, ph.uploaded_by, ph.created_at, auth.uid());
  delete from rcv_photos where id = ph.id;
  select count(*) into left_n from rcv_photos where session_pallet_id = p_sp and evidence_kind = p_kind and line_id is not distinct from p_line;
  return jsonb_build_object('removed', ph.id, 'left', left_n);
end $$;

-- guided_book_pallet (+ the quantity part of staff_book_delivery)
create or replace function public._rcv_book_pallet(p_sp uuid, p_lines jsonb, p_wrong jsonb, p_note text, p_receipt_date text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  sp rcv_session_pallets; d rcv_sessions; p wms_pallets; b inbound_shipments; l jsonb; g jsonb; ol record;
  facts jsonb := '[]'; qz jsonb := '[]'; cnt jsonb := '[]'; rlines jsonb := '[]';
  counted int; dmg int; ms int; good int; outstanding int; book_dmg int; book_good int; cases int; per int; loose int;
  rid uuid; v_note text := btrim(coalesce(p_note, '')); w jsonb; wq int; total_book int := 0; total_good int := 0; seen text[] := '{}';
  v_who text; v_digits text; v_seq int; v_skus int;
begin
  select * into sp from rcv_session_pallets where id = p_sp for update;
  if sp.id is null then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where id = sp.session_id for update;
  perform _rcv_assert_open(d.id);
  if sp.counted_at is not null then return rcv_session(d.id) || jsonb_build_object('duplicate', true); end if;
  if d.paused_at is not null then raise exception 'This receiving session is paused. Resume it first.' using errcode = '55000'; end if;
  if sp.inspected_at is null then raise exception 'Inspect this pallet first' using errcode = '55000'; end if;
  select * into p from wms_pallets where id = sp.pallet_id for update;
  -- registered = Nexus has confirmed it and ShipBay recorded it: stored at its position (RCV-OUT)
  if p.status <> 'stored' or p.location_id is null then
    raise exception 'This pallet is not registered in RECEIVING / OUTBOUND yet' using errcode = '55000';
  end if;
  if exists (select 1 from rcv_session_pallets o where o.session_id = d.id and o.id <> sp.id and o.counted_at is not null and o.label_ack_at is null) then
    raise exception 'Label the pallet you just counted before rebuilding another' using errcode = '55000';
  end if;
  if length(v_note) > 2000 then raise exception 'Note is too long' using errcode = '22023'; end if;
  if coalesce(p_receipt_date, '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Enter a valid received date' using errcode = '22023'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_typeof(coalesce(p_wrong, '[]')) is distinct from 'array' then
    raise exception 'Malformed request' using errcode = '22023';
  end if;
  -- lock the booking: every booking path for it serialises here
  select * into b from inbound_shipments where id = d.inbound_id for update;
  if not found then raise exception 'PO not found' using errcode = 'P0002'; end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    if left(coalesce(l ->> 'lineId', ''), 80) = any(seen) then raise exception 'A PO line was entered twice' using errcode = '22023'; end if;
    seen := seen || left(coalesce(l ->> 'lineId', ''), 80);
    select il.id, il.sku_id, il.qty_expected, coalesce(il.qty_received, 0) qty_received, il.qty_damaged, s.sku, s.name, s.barcode into ol
      from inbound_lines il join skus s on s.id = il.sku_id where il.inbound_id = d.inbound_id and il.id::text = l ->> 'lineId' for update of il;
    if ol.id is null then raise exception 'A counted line is no longer on this PO. Reload and count again.' using errcode = '40001'; end if;
    if (l ? 'itemRef') and upper(coalesce(l ->> 'itemRef', '')) <> all (array[upper(coalesce(nullif(ol.barcode, ''), ol.sku)), upper(coalesce(ol.sku, ''))]) then
      raise exception 'Product identity changed on this PO line. Reload.' using errcode = '40001';
    end if;
    counted := 0;
    if jsonb_typeof(coalesce(l -> 'groups', '[]')) <> 'array' or jsonb_array_length(coalesce(l -> 'groups', '[]')) > 20 then
      raise exception 'Malformed case groups' using errcode = '22023';
    end if;
    for g in select * from jsonb_array_elements(coalesce(l -> 'groups', '[]')) loop
      if jsonb_typeof(g -> 'cases') <> 'number' or jsonb_typeof(g -> 'perCase') <> 'number'
         or (g ->> 'cases')::numeric < 0 or (g ->> 'perCase')::numeric < 1 or (g ->> 'cases')::numeric <> trunc((g ->> 'cases')::numeric)
         or (g ->> 'perCase')::numeric <> trunc((g ->> 'perCase')::numeric) or (g ->> 'cases')::numeric > 100000 or (g ->> 'perCase')::numeric > 100000 then
        raise exception 'Cases and units per case must be whole numbers' using errcode = '22023';
      end if;
      cases := (g ->> 'cases')::int; per := (g ->> 'perCase')::int;
      counted := counted + cases * per;
    end loop;
    if exists (select 1 from unnest(array['loose', 'damaged', 'missing']) k
               where l ? k and (jsonb_typeof(l -> k) <> 'number' or (l ->> k)::numeric < 0 or (l ->> k)::numeric <> trunc((l ->> k)::numeric) or (l ->> k)::numeric > 1000000)) then
      raise exception 'Counts must be whole numbers, 0 or more' using errcode = '22023';
    end if;
    loose := coalesce((l ->> 'loose')::int, 0); dmg := coalesce((l ->> 'damaged')::int, 0); ms := coalesce((l ->> 'missing')::int, 0);
    counted := counted + loose;
    if dmg > counted then raise exception 'Damaged units cannot exceed units counted on the pallet' using errcode = '22023'; end if;
    if (dmg > 0 or ms > 0) and btrim(coalesce(l ->> 'note', '')) = '' and v_note = '' then
      raise exception 'Add a note for damaged or missing units' using errcode = '22023';
    end if;
    good := counted - dmg;
    outstanding := greatest(0, coalesce(ol.qty_expected, 0) - ol.qty_received - ol.qty_damaged);
    book_dmg := least(dmg, outstanding);
    book_good := least(good, outstanding - book_dmg);
    ms := least(ms, greatest(0, outstanding - book_dmg - book_good));
    facts := facts || jsonb_build_array(jsonb_build_object('lineId', ol.id, 'groups', coalesce(l -> 'groups', '[]'), 'loose', loose,
      'counted', counted, 'good', book_good, 'damaged', book_dmg, 'missing', ms, 'extra', (good - book_good) + (dmg - book_dmg),
      'outstandingBefore', outstanding, 'note', left(btrim(coalesce(l ->> 'note', '')), 500)));
    if (good - book_good) + (dmg - book_dmg) > 0 then
      qz := qz || jsonb_build_array(jsonb_build_object('kind', 'extra', 'lineId', ol.id, 'good', good - book_good, 'damaged', dmg - book_dmg));
    end if;
    if book_good + book_dmg + ms > 0 then
      cnt := cnt || jsonb_build_array(jsonb_build_object('lineId', ol.id, 'skuId', ol.sku_id, 'sku', ol.sku, 'name', ol.name,
        'good', book_good, 'damaged', book_dmg, 'missing', ms));
      rlines := rlines || jsonb_build_array(jsonb_build_object('lineId', ol.id, 'skuId', ol.sku_id, 'sku', ol.sku, 'expected', outstanding,
        'good', book_good, 'damaged', book_dmg, 'missing', ms));
      total_book := total_book + book_good + book_dmg + ms;
      total_good := total_good + book_good;
    end if;
  end loop;
  for w in select * from jsonb_array_elements(coalesce(p_wrong, '[]')) loop
    wq := case when jsonb_typeof(w -> 'qty') = 'number' and (w ->> 'qty')::numeric = trunc((w ->> 'qty')::numeric) then (w ->> 'qty')::int end;
    if wq is null or wq < 1 or btrim(coalesce(w ->> 'description', '')) = '' then
      raise exception 'Wrong products need a description and a quantity' using errcode = '22023';
    end if;
    qz := qz || jsonb_build_array(jsonb_build_object('kind', 'wrong_product', 'description', left(btrim(w ->> 'description'), 200), 'qty', wq,
      'note', left(btrim(coalesce(w ->> 'note', '')), 500)));
  end loop;
  if total_book = 0 and jsonb_array_length(qz) = 0 then raise exception 'Enter what is on this pallet' using errcode = '22023'; end if;

  select coalesce(full_name, email) into v_who from profiles where id = auth.uid();
  if total_book > 0 then
    insert into rcv_receipts (org_id, session_id, session_pallet_id, inbound_id, pallet_id, receipt_date, recorded_by, recorded_by_name, note, lines, good_units)
    values (d.org_id, d.id, sp.id, d.inbound_id, p.id, p_receipt_date::date, auth.uid(), v_who, left(v_note, 2000), rlines, total_good)
    returning id into rid;
    update inbound_lines il set qty_received = coalesce(il.qty_received, 0) + (c ->> 'good')::int, qty_damaged = il.qty_damaged + (c ->> 'damaged')::int
      from jsonb_array_elements(cnt) c where il.id = (c ->> 'lineId')::uuid;
    -- the same physical pallet holds exactly the booked good units: they go on it as counted cartons, and ShipBay's ledger posts them
    v_digits := regexp_replace(p.psku, '\D', '', 'g');
    select coalesce(max(seq), 0) into v_seq from wms_cartons where pallet_id = p.id;
    for l in select * from jsonb_array_elements(cnt) loop
      continue when (l ->> 'good')::int = 0;
      v_seq := v_seq + 1;
      insert into wms_cartons (pallet_id, org_id, seq, code, sku_id, item_no, item_name, units_per_carton, fba, cle, scanned_at, scanned_by_name)
      values (p.id, d.org_id, v_seq, 'C' || v_digits || lpad(v_seq::text, 2, '0'), (l ->> 'skuId')::uuid, l ->> 'sku', l ->> 'name', (l ->> 'good')::int,
              false, true, now(), coalesce(v_who, 'receiving'));
    end loop;
    select count(distinct sku_id) into v_skus from wms_cartons where pallet_id = p.id;
    update wms_pallets set mixed = v_skus > 1,
      sku_id = case when v_skus = 1 then (select min(sku_id::text)::uuid from wms_cartons where pallet_id = p.id) end,
      item_no = case when v_skus = 1 then (select min(item_no) from wms_cartons where pallet_id = p.id) end,
      item_name = case when v_skus = 1 then (select min(item_name) from wms_cartons where pallet_id = p.id) else 'Mixed pallet · ' || v_skus || ' products' end,
      cle = true, counted_at = now(), counted_by_name = v_who
    where id = p.id and v_skus > 0;
    perform _wms_post_stock(p.id);
    insert into wms_activity (org_id, kind, qty, ref, actor, actor_name, detail)
    values (d.org_id, 'pallet_received', total_good, p.psku, auth.uid(), v_who, jsonb_build_object('booking', d.inbound_id, 'receipt', rid, 'session', d.id, 'guided', true));
  end if;
  update rcv_session_pallets set counts = facts, quarantine = qz, count_note = nullif(v_note, ''),
    counted_at = now(), counted_by = auth.uid(), receipt_id = rid, updated_at = now() where id = sp.id;
  return rcv_session(d.id) || jsonb_build_object('duplicate', false);
end $$;

-- _guided_book_pallet_core: Nexus verification, wrong-product and held-extra rules
create or replace function public._rcv_book_pallet_core(p_verified_zone text, p_sp uuid, p_lines jsonb, p_wrong jsonb, p_note text, p_receipt_date text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sp rcv_session_pallets; d rcv_sessions; res jsonb; l jsonb; g jsonb; lines_in jsonb := '[]'; held jsonb := '[]'; h int; cnt int; dmg int;
  has_photo boolean; v_note text; w jsonb; f jsonb; facts jsonb; qz jsonb;
begin
  select * into sp from rcv_session_pallets where id = p_sp;
  if not found then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where id = sp.session_id for update;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  select * into sp from rcv_session_pallets where id = p_sp for update;
  if sp.counted_at is null and p_verified_zone is distinct from 'RCV-OUT:inbound' then
    raise exception 'Nexus has not verified this pallet as INBOUND in RECEIVING / OUTBOUND' using errcode = '55000';
  end if;
  if sp.counted_at is not null then return _rcv_book_pallet(p_sp, p_lines, p_wrong, p_note, p_receipt_date); end if;
  v_note := btrim(coalesce(p_note, ''));
  has_photo := exists (select 1 from rcv_photos where session_pallet_id = p_sp);
  if jsonb_typeof(coalesce(p_lines, '[]')) <> 'array' then raise exception 'Malformed count' using errcode = '22023'; end if;
  for w in select * from jsonb_array_elements(coalesce(p_wrong, '[]')) loop
    if btrim(coalesce(w ->> 'note', '')) = '' and v_note = '' and not has_photo then
      raise exception 'Wrong products need a note or a photo' using errcode = '22023';
    end if;
  end loop;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    if not (l ? 'heldExtra') or coalesce(l ->> 'heldExtra', '0') = '0' then lines_in := lines_in || jsonb_build_array(l - 'heldExtra'); continue; end if;
    if jsonb_typeof(l -> 'heldExtra') <> 'number' or (l ->> 'heldExtra')::numeric < 0 or (l ->> 'heldExtra')::numeric <> trunc((l ->> 'heldExtra')::numeric)
       or (l ->> 'heldExtra')::numeric > 1000000 then
      raise exception 'Held extra units must be a whole number' using errcode = '22023';
    end if;
    h := (l ->> 'heldExtra')::int;
    cnt := coalesce((l ->> 'loose')::int, 0);
    for g in select * from jsonb_array_elements(case when jsonb_typeof(l -> 'groups') = 'array' then l -> 'groups' else '[]' end) loop
      cnt := cnt + coalesce((g ->> 'cases')::int, 0) * coalesce((g ->> 'perCase')::int, 0);
    end loop;
    dmg := coalesce((l ->> 'damaged')::int, 0);
    if h > cnt - dmg then raise exception 'Held extra units cannot exceed the good units counted' using errcode = '22023'; end if;
    if btrim(coalesce(l ->> 'note', '')) = '' and v_note = '' and not has_photo then
      raise exception 'Held extra units need a note or a photo' using errcode = '22023';
    end if;
    held := held || jsonb_build_array(jsonb_build_object('lineId', l ->> 'lineId', 'qty', h, 'groups', coalesce(l -> 'groups', '[]'),
      'loose', coalesce((l ->> 'loose')::int, 0), 'counted', cnt, 'note', left(btrim(coalesce(l ->> 'note', '')), 500)));
    lines_in := lines_in || jsonb_build_array((l - 'heldExtra') || jsonb_build_object('groups', '[]'::jsonb, 'loose', cnt - h));
  end loop;
  res := _rcv_book_pallet(p_sp, lines_in,
    coalesce(p_wrong, '[]') || coalesce((select jsonb_agg(jsonb_build_object('description', '__held_extra__:' || (x ->> 'lineId'), 'qty', (x ->> 'qty')::int, 'note', x ->> 'note'))
                                         from jsonb_array_elements(held) x), '[]'),
    p_note, p_receipt_date);
  if jsonb_array_length(held) > 0 then
    select counts, quarantine into facts, qz from rcv_session_pallets where id = p_sp;
    select coalesce(jsonb_agg(case when q ->> 'kind' = 'wrong_product' and q ->> 'description' like '\_\_held\_extra\_\_:%'
             then jsonb_build_object('kind', 'extra', 'deliberate', true, 'lineId', substring(q ->> 'description' from 16), 'good', (q ->> 'qty')::int, 'damaged', 0, 'note', q ->> 'note')
             else q end), '[]') into qz from jsonb_array_elements(coalesce(qz, '[]')) q;
    for f in select * from jsonb_array_elements(held) loop
      if exists (select 1 from jsonb_array_elements(coalesce(facts, '[]')) x where x ->> 'lineId' = f ->> 'lineId') then
        select jsonb_agg(case when x ->> 'lineId' = f ->> 'lineId'
                 then x || jsonb_build_object('groups', f -> 'groups', 'loose', f -> 'loose', 'counted', f -> 'counted',
                        'extra', coalesce((x ->> 'extra')::int, 0) + (f ->> 'qty')::int, 'heldExtra', (f ->> 'qty')::int)
                 else x end) into facts from jsonb_array_elements(facts) x;
      else
        facts := coalesce(facts, '[]') || jsonb_build_array(jsonb_build_object('lineId', f ->> 'lineId', 'groups', f -> 'groups', 'loose', f -> 'loose',
          'counted', f -> 'counted', 'good', 0, 'damaged', 0, 'missing', 0, 'extra', (f ->> 'qty')::int, 'heldExtra', (f ->> 'qty')::int, 'note', f ->> 'note'));
      end if;
    end loop;
    update rcv_session_pallets set counts = facts, quarantine = qz where id = p_sp;
    res := rcv_session(d.id) || jsonb_build_object('duplicate', false);
  end if;
  update rcv_session_pallets set book_verified_location = p_verified_zone, book_verified_at = now() where id = p_sp and book_verified_at is null;
  return res;
end $$;

-- guided_book_pallet_trusted: called only by the bridge (service login) right after a fresh Nexus read; acts as the employee
create or replace function public.rcv_book_pallet_trusted(p_actor uuid, p_verified_zone text, p_sp uuid, p_lines jsonb, p_wrong jsonb, p_note text, p_receipt_date text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sp rcv_session_pallets; l jsonb; g jsonb; k text; nominal int; ms int; dmg int; h int; lines_out jsonb := '[]'; orig jsonb := '[]';
  res jsonb; facts jsonb; was_counted boolean; n text;
begin
  if p_actor is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  select * into sp from rcv_session_pallets where id = p_sp;
  if not found then raise exception 'Pallet not found in this receiving session' using errcode = 'P0002'; end if;
  perform _rcv_assert_open(sp.session_id);
  was_counted := sp.counted_at is not null;
  if jsonb_typeof(coalesce(p_lines, '[]')) <> 'array' or jsonb_array_length(coalesce(p_lines, '[]')) > 200 then
    raise exception 'Malformed count' using errcode = '22023';
  end if;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    if jsonb_typeof(coalesce(l -> 'groups', '[]')) <> 'array' or jsonb_array_length(coalesce(l -> 'groups', '[]')) > 20 then
      raise exception 'Malformed case groups' using errcode = '22023';
    end if;
    foreach k in array array['loose', 'damaged', 'missing', 'heldExtra'] loop
      if l ? k and (jsonb_typeof(l -> k) <> 'number' or (l ->> k)::numeric < 0 or (l ->> k)::numeric <> trunc((l ->> k)::numeric) or (l ->> k)::numeric > 1000000) then
        raise exception 'Counts must be whole numbers, 0 or more' using errcode = '22023';
      end if;
    end loop;
    nominal := coalesce((l ->> 'loose')::int, 0);
    for g in select * from jsonb_array_elements(coalesce(l -> 'groups', '[]')) loop
      if jsonb_typeof(g -> 'cases') <> 'number' or jsonb_typeof(g -> 'perCase') <> 'number'
         or (g ->> 'cases')::numeric < 0 or (g ->> 'perCase')::numeric < 1 or (g ->> 'cases')::numeric <> trunc((g ->> 'cases')::numeric)
         or (g ->> 'perCase')::numeric <> trunc((g ->> 'perCase')::numeric) or (g ->> 'cases')::numeric > 100000 or (g ->> 'perCase')::numeric > 100000 then
        raise exception 'Cases and units per case must be whole numbers' using errcode = '22023';
      end if;
      nominal := nominal + (g ->> 'cases')::int * (g ->> 'perCase')::int;
    end loop;
    ms := coalesce((l ->> 'missing')::int, 0); dmg := coalesce((l ->> 'damaged')::int, 0); h := coalesce((l ->> 'heldExtra')::int, 0);
    if ms > nominal then raise exception 'Missing units cannot exceed the units in the counted cases' using errcode = '22023'; end if;
    if dmg > nominal - ms then raise exception 'Damaged units cannot exceed the units physically received' using errcode = '22023'; end if;
    if h > nominal - ms - dmg then raise exception 'Held extra units cannot exceed the good units received' using errcode = '22023'; end if;
    if not was_counted then
      if dmg > 0 and not exists (select 1 from rcv_photos where session_pallet_id = p_sp and line_id = l ->> 'lineId' and evidence_kind = 'damaged') then
        raise exception 'Take a photo of the damaged units' using errcode = '22023';
      end if;
    end if;
    n := btrim(coalesce(l ->> 'note', ''));
    if n = '' and dmg > 0 then n := 'Photo evidence attached';
    elsif n = '' and ms > 0 then n := 'Missing units recorded'; end if;
    lines_out := lines_out || jsonb_build_array((l - 'groups' - 'loose' - 'note') || jsonb_build_object('groups', '[]'::jsonb, 'loose', nominal - ms, 'note', n));
    orig := orig || jsonb_build_array(jsonb_build_object('lineId', l ->> 'lineId', 'groups', coalesce(l -> 'groups', '[]'), 'loose', coalesce((l ->> 'loose')::int, 0), 'nominal', nominal));
  end loop;
  res := _rcv_book_pallet_core(p_verified_zone, p_sp, lines_out, p_wrong, p_note, p_receipt_date);
  -- only an explicit duplicate:false from the core writes the case facts (fail closed)
  if res -> 'duplicate' = 'false'::jsonb then
    select counts into facts from rcv_session_pallets where id = p_sp;
    select coalesce(jsonb_agg(case when j.o is null then x else x || jsonb_build_object('groups', j.o -> 'groups', 'loose', j.o -> 'loose', 'nominal', j.o -> 'nominal') end), '[]')
      into facts
      from jsonb_array_elements(coalesce(facts, '[]')) x
      left join lateral (select y as o from jsonb_array_elements(orig) y where y ->> 'lineId' = x ->> 'lineId' limit 1) j on true;
    update rcv_session_pallets set counts = facts where id = p_sp and counted_at is not null;
    res := rcv_session(sp.session_id) || jsonb_build_object('duplicate', false);
  end if;
  return res;
end $$;

-- the session read now shows each line's damaged quantity
do $r$ declare v_def text; v_old text := $q$'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', 0)$q$; begin
  v_def := pg_get_functiondef('public.rcv_session(uuid)'::regprocedure);
  if position(v_old in v_def) = 0 then raise exception 'The expected line was not found in rcv_session. Nothing was changed.'; end if;
  execute replace(v_def, v_old, $q$'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', coalesce(il.qty_damaged, 0), 'qtyFinalMissing', 0)$q$);
end $r$;

do $g$ declare f text; begin
  foreach f in array array['public.rcv_attach_photo(uuid,uuid,text,integer,text,text)', 'public.rcv_remove_unsaved_photo(uuid,text,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public._rcv_book_pallet(uuid,jsonb,jsonb,text,text)', 'public._rcv_book_pallet_core(text,uuid,jsonb,jsonb,text,text)',
    'public.rcv_book_pallet_trusted(uuid,text,uuid,jsonb,jsonb,text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  execute 'grant execute on function public.rcv_book_pallet_trusted(uuid,text,uuid,jsonb,jsonb,text,text) to service_role';
  execute 'revoke all on function public._rcv_can_upload(text,text) from public, anon';
  execute 'grant execute on function public._rcv_can_upload(text,text) to authenticated';
end $g$;
