-- Souled receiving transfer, slice 6 (DEV ONLY until verified): Derek's decisions of 2026-11-29 17:17 ET.
--   D1  Existing bookings: what ShipBay's earlier receiving already received is counted from its own evidence (the booking's
--       non-void pallets and their counted contents) and is never received again. A booking whose earlier pallets have unknown
--       quantities is "uncertain": guided receiving refuses it until a ShipBay admin reviews it. Nothing is written to old records.
--   D2  Units per case: kept on the client's product (skus.units_per_case) and on the booking line (inbound_lines.units_per_case);
--       the count screen starts from the booking line, else the product. A case size the employee confirms on a booking line
--       that had none is kept on that line for its next pallets.
--   C4  Discrepancies: Souled's discrepancy records (damaged, shortage) plus the quarantine facts (extra, held, wrong product),
--       one row each, tied to the pallet, the product line, the receipt and the evidence; reviewable and resolvable; adjusted by
--       corrections exactly like Souled. Not stock: nothing here posts to the ledger.
--   D3  Pallets & Reconciliation covers every ShipBay pallet (guided, earlier, historical); earlier pallets show what is on record
--       and are protected from corrections that would need a receipt they do not have.
-- Additive: new columns, one new table, new functions; existing rcv_* functions re-created with only the lines named changed.

alter table public.skus add column if not exists units_per_case integer;
alter table public.inbound_lines add column if not exists units_per_case integer;
do $c$ begin
  if not exists (select 1 from pg_constraint where conname = 'skus_units_per_case_check') then
    alter table public.skus add constraint skus_units_per_case_check check (units_per_case is null or units_per_case between 1 and 100000); end if;
  if not exists (select 1 from pg_constraint where conname = 'inbound_lines_units_per_case_check') then
    alter table public.inbound_lines add constraint inbound_lines_units_per_case_check check (units_per_case is null or units_per_case between 1 and 100000); end if;
end $c$;

-- D1: what earlier (non-guided) receiving put on this booking's pallets, per product; null-safe and read-only
create or replace function public._rcv_legacy_received(p_inbound uuid, p_sku uuid) returns integer
language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(u.q), 0)::int from (
    select c.units_per_carton q from wms_pallets p join wms_cartons c on c.pallet_id = p.id
     where p.inbound_id = p_inbound and p.status <> 'void' and coalesce(c.sku_id, p.sku_id) = p_sku and c.units_per_carton is not null
       and not exists (select 1 from rcv_session_pallets sp where sp.pallet_id = p.id)
    union all
    select p.units_total from wms_pallets p
     where p.inbound_id = p_inbound and p.status <> 'void' and p.sku_id = p_sku and p.units_total is not null
       and not exists (select 1 from wms_cartons c where c.pallet_id = p.id)
       and not exists (select 1 from rcv_session_pallets sp where sp.pallet_id = p.id)) u;
$$;
-- earlier pallets of this booking whose quantities are not on record
create or replace function public._rcv_legacy_unknown(p_inbound uuid) returns text[]
language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(p.psku order by p.psku), '{}') from wms_pallets p
   where p.inbound_id = p_inbound and p.status <> 'void' and not exists (select 1 from rcv_session_pallets sp where sp.pallet_id = p.id)
     and (exists (select 1 from wms_cartons c where c.pallet_id = p.id and (c.units_per_carton is null or coalesce(c.sku_id, p.sku_id) is null))
          or (not exists (select 1 from wms_cartons c where c.pallet_id = p.id) and (p.units_total is null or p.sku_id is null)));
$$;

-- D1: the owner's review of every booking that earlier receiving touched (read-only classification from evidence)
create or replace function public.rcv_legacy_review() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(x order by x ->> 'classification', x ->> 'reference'), '[]') from (
    select jsonb_build_object('bookingId', b.id, 'reference', b.reference, 'client', o.name, 'status', b.status,
      'classification', case when cardinality(_rcv_legacy_unknown(b.id)) > 0 then 'uncertain'
                             when not exists (select 1 from wms_pallets p where p.inbound_id = b.id and p.status <> 'void') and coalesce(sum(coalesce(il.qty_received, 0)), 0) = 0 then 'not_received'
                             when bool_and(_rcv_legacy_received(b.id, il.sku_id) + coalesce(il.qty_received, 0) + il.qty_damaged >= coalesce(il.qty_expected, 0)) then 'received'
                             else 'partially_received' end,
      'unknownPallets', to_jsonb(_rcv_legacy_unknown(b.id)),
      'pallets', (select coalesce(jsonb_agg(jsonb_build_object('code', p.psku, 'status', p.status, 'guided', exists (select 1 from rcv_session_pallets sp where sp.pallet_id = p.id),
                    'location', (select code from locations where id = p.location_id),
                    'onBooks', (select coalesce(sum(m.qty), 0) from inventory_moves m where m.ref_type = 'wms_pallet' and m.ref_id = p.id)) order by p.psku), '[]')
                  from wms_pallets p where p.inbound_id = b.id),
      'lines', jsonb_agg(jsonb_build_object('lineId', il.id, 'sku', s.sku, 'expected', il.qty_expected, 'earlierReceiving', _rcv_legacy_received(b.id, il.sku_id),
                 'guidedReceived', coalesce(il.qty_received, 0), 'damaged', il.qty_damaged) order by s.sku)) x
    from inbound_shipments b join orgs o on o.id = b.org_id join inbound_lines il on il.inbound_id = b.id join skus s on s.id = il.sku_id
    where exists (select 1 from wms_pallets p where p.inbound_id = b.id) or b.status in ('expected', 'in_transit')
    group by b.id, b.reference, o.name, b.status) q);
end $$;

-- D2: a ShipBay admin records a product's case size
create or replace function public.rcv_set_units_per_case(p_sku uuid, p_units integer) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  if p_units is not null and (p_units < 1 or p_units > 100000) then raise exception 'Units per case is a whole number from 1' using errcode = '22023'; end if;
  update skus set units_per_case = p_units where id = p_sku;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('skuId', p_sku, 'unitsPerCase', p_units);
end $$;

-- C4: discrepancy records (Souled: discrepancies + the session pallet's quarantine facts)
create table if not exists public.rcv_discrepancies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  inbound_id uuid not null references public.inbound_shipments(id),
  session_id uuid references public.rcv_sessions(id),
  session_pallet_id uuid references public.rcv_session_pallets(id),
  pallet_id uuid references public.wms_pallets(id),
  receipt_id uuid references public.rcv_receipts(id),
  line_id uuid, sku_id uuid,
  kind text not null check (kind in ('damaged', 'missing', 'extra', 'held', 'wrong_product')),
  qty integer not null check (qty > 0),
  description text, note text,
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolution text, resolved_at timestamptz, resolved_by uuid, superseded_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists rcv_discrepancies_open_idx on public.rcv_discrepancies (status, inbound_id);
alter table public.rcv_discrepancies enable row level security;
do $p$ begin
  if not exists (select 1 from pg_policies where tablename = 'rcv_discrepancies' and policyname = 'rcv_discrepancies_staff_read') then
    create policy rcv_discrepancies_staff_read on public.rcv_discrepancies for select to authenticated using (is_wms_staff()); end if;
end $p$;
revoke insert, update, delete on public.rcv_discrepancies from anon, authenticated;

-- written once, right after a pallet's count is saved (from its saved counts and quarantine)
create or replace function public._rcv_record_discrepancies(p_sp uuid) returns void
language plpgsql security definer set search_path to 'public' as $$
declare sp rcv_session_pallets; d rcv_sessions; f jsonb; q jsonb;
begin
  select * into sp from rcv_session_pallets where id = p_sp;
  if sp.counted_at is null or exists (select 1 from rcv_discrepancies where session_pallet_id = p_sp) then return; end if;
  select * into d from rcv_sessions where id = sp.session_id;
  for f in select * from jsonb_array_elements(coalesce(sp.counts, '[]')) loop
    if coalesce((f ->> 'damaged')::int, 0) > 0 then
      insert into rcv_discrepancies (org_id, inbound_id, session_id, session_pallet_id, pallet_id, receipt_id, line_id, sku_id, kind, qty, note)
      values (d.org_id, d.inbound_id, d.id, sp.id, sp.pallet_id, sp.receipt_id, (f ->> 'lineId')::uuid, (select sku_id from inbound_lines where id = (f ->> 'lineId')::uuid),
              'damaged', (f ->> 'damaged')::int, nullif(f ->> 'note', ''));
    end if;
    if coalesce((f ->> 'missing')::int, 0) > 0 then
      insert into rcv_discrepancies (org_id, inbound_id, session_id, session_pallet_id, pallet_id, receipt_id, line_id, sku_id, kind, qty, note)
      values (d.org_id, d.inbound_id, d.id, sp.id, sp.pallet_id, sp.receipt_id, (f ->> 'lineId')::uuid, (select sku_id from inbound_lines where id = (f ->> 'lineId')::uuid),
              'missing', (f ->> 'missing')::int, nullif(f ->> 'note', ''));
    end if;
  end loop;
  for q in select * from jsonb_array_elements(coalesce(sp.quarantine, '[]')) loop
    if q ->> 'kind' = 'wrong_product' then
      insert into rcv_discrepancies (org_id, inbound_id, session_id, session_pallet_id, pallet_id, receipt_id, kind, qty, description, note)
      values (d.org_id, d.inbound_id, d.id, sp.id, sp.pallet_id, sp.receipt_id, 'wrong_product', (q ->> 'qty')::int, q ->> 'description', nullif(q ->> 'note', ''));
    elsif coalesce((q ->> 'good')::int, 0) + coalesce((q ->> 'damaged')::int, 0) > 0 then
      insert into rcv_discrepancies (org_id, inbound_id, session_id, session_pallet_id, pallet_id, receipt_id, line_id, sku_id, kind, qty, description, note)
      values (d.org_id, d.inbound_id, d.id, sp.id, sp.pallet_id, sp.receipt_id, (q ->> 'lineId')::uuid, (select sku_id from inbound_lines where id = (q ->> 'lineId')::uuid),
              case when (q ->> 'deliberate')::boolean then 'held' else 'extra' end, coalesce((q ->> 'good')::int, 0) + coalesce((q ->> 'damaged')::int, 0),
              case when coalesce((q ->> 'damaged')::int, 0) > 0 then format('%s good, %s damaged', coalesce((q ->> 'good')::int, 0), (q ->> 'damaged')::int) end, nullif(q ->> 'note', ''));
    end if;
  end loop;
end $$;

create or replace function public.rcv_discrepancies_list(p_open_only boolean default true) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_wms_staff() then raise exception 'This login cannot receive pallets.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'qty', x.qty, 'status', x.status, 'description', x.description, 'note', x.note,
      'resolution', x.resolution, 'resolvedAt', x.resolved_at, 'createdAt', x.created_at, 'booking', b.reference, 'bookingId', b.id, 'client', o.name,
      'pallet', p.psku, 'palletId', p.id, 'sku', s.sku, 'lineId', x.line_id, 'receiptId', x.receipt_id, 'sessionId', x.session_id,
      'photos', (select count(*) from rcv_photos ph where ph.session_pallet_id = x.session_pallet_id and (x.line_id is null or ph.line_id = x.line_id::text)
                  and ph.evidence_kind = case x.kind when 'damaged' then 'damaged' when 'missing' then 'missing' when 'wrong_product' then 'wrong' else 'extra' end))
      order by x.created_at desc), '[]')
    from rcv_discrepancies x join inbound_shipments b on b.id = x.inbound_id join orgs o on o.id = x.org_id
    left join wms_pallets p on p.id = x.pallet_id left join skus s on s.id = x.sku_id
    where not p_open_only or x.status = 'open');
end $$;

create or replace function public.rcv_resolve_discrepancy(p_id uuid, p_resolution text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare x rcv_discrepancies; o uuid := _rcv_admin();
begin
  if length(btrim(coalesce(p_resolution, ''))) < 3 then raise exception 'Say how it was resolved' using errcode = '22023'; end if;
  update rcv_discrepancies set status = 'resolved', resolution = left(btrim(p_resolution), 1000), resolved_at = now(), resolved_by = o
   where id = p_id and status = 'open' returning * into x;
  if x.id is null then raise exception 'This record is already resolved' using errcode = '55000'; end if;
  return to_jsonb(x);
end $$;


-- corrections: Souled's discrepancy upkeep — more damaged / missing opens a record; less reduces or resolves this receipt's open ones
create or replace function public._rcv_rc_discrepancy(rc rcv_receipts, p_line uuid, p_sku uuid, p_kind text, p_delta int, p_corr uuid, p_note text) returns void
language plpgsql security definer set search_path to 'public' as $$
declare d int := coalesce(p_delta, 0); rem int; x rcv_discrepancies;
begin
  if d > 0 then
    insert into rcv_discrepancies (org_id, inbound_id, session_id, session_pallet_id, pallet_id, receipt_id, line_id, sku_id, kind, qty, note)
    values (rc.org_id, rc.inbound_id, rc.session_id, rc.session_pallet_id, rc.pallet_id, rc.id, p_line, p_sku, p_kind, d,
            format('Found in receiving correction. %s', left(coalesce(p_note, ''), 300)));
  elsif d < 0 then
    rem := -d;
    for x in select * from rcv_discrepancies where receipt_id = rc.id and line_id = p_line and kind = p_kind and status = 'open' order by created_at desc for update loop
      exit when rem <= 0;
      if x.qty <= rem then
        rem := rem - x.qty;
        update rcv_discrepancies set status = 'resolved', resolved_at = now(), resolved_by = auth.uid(), superseded_by = p_corr,
          resolution = 'Reversed by receiving correction.' where id = x.id;
      else
        update rcv_discrepancies set qty = qty - rem, superseded_by = p_corr, note = coalesce(note, '') || format(' — Reduced by %s in receiving correction.', rem) where id = x.id;
        rem := 0;
      end if;
    end loop;
  end if;
end $$;

-- D3: Pallets & Reconciliation lists every ShipBay pallet. Guided pallets carry their receipts; earlier pallets show their booking
-- link and what is on record ("attribution": guided | booking | none) and are protected where a receipt would be needed.
create or replace function public.rcv_pallets() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'code', p.psku, 'client', o.name, 'orgId', p.org_id, 'nexusLocation', l.code, 'location', l.code,
      'status', p.status, 'held', p.held, 'voidedAt', p.voided_at, 'voidReason', p.void_reason,
      'physical', case when p.status = 'void' and p.location_id is not null then 'hold' when p.status = 'void' then 'removed' else p.status end,
      'createdAt', coalesce(p.received_at, p.created_at),
      'attribution', case when sp.id is not null then 'guided' when p.inbound_id is not null then 'booking' else 'none' end,
      'booking', (select jsonb_build_object('id', b.id, 'reference', b.reference) from inbound_shipments b where b.id = p.inbound_id),
      'createdSource', p.created_source, 'createdReason', p.created_reason,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('itemRef', s.sku, 'skuId', s.id, 'quantity', _rcv_on_pallet(p.id, s.id), 'reserved', 0) order by s.sku), '[]')
                from skus s where s.id in (select coalesce(c.sku_id, p.sku_id) from wms_cartons c where c.pallet_id = p.id union select p.sku_id
                                           union select m.sku_id from inventory_moves m where m.ref_type = 'wms_pallet' and m.ref_id = p.id)),
      'receipts', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'poId', r.inbound_id, 'poNumber', b.reference, 'reversed', r.reversed_at is not null, 'seq', r.correction_seq,
                    'lines', coalesce(r.corrected_lines, r.lines))), '[]')
                from rcv_receipts r join inbound_shipments b on b.id = r.inbound_id where r.pallet_id = p.id),
      'deliveryId', sp.session_id) order by coalesce(p.received_at, p.created_at) desc, p.psku desc), '[]')
    from wms_pallets p join orgs o on o.id = p.org_id left join rcv_session_pallets sp on sp.pallet_id = p.id left join locations l on l.id = p.location_id);
end $$;

-- re-create functions with the named lines changed (each change is checked; nothing is changed if a line is missing)
do $r$
declare v text; begin
  -- booking: the open quantity also subtracts what earlier receiving already received (never receive it twice)
  v := pg_get_functiondef('public._rcv_book_pallet(uuid,jsonb,jsonb,text,text)'::regprocedure);
  if position($q$outstanding := greatest(0, coalesce(ol.qty_expected, 0) - ol.qty_received - ol.qty_damaged);$q$ in v) = 0 then raise exception '_rcv_book_pallet: line not found'; end if;
  execute replace(v, $q$outstanding := greatest(0, coalesce(ol.qty_expected, 0) - ol.qty_received - ol.qty_damaged);$q$,
    $q$outstanding := greatest(0, coalesce(ol.qty_expected, 0) - ol.qty_received - ol.qty_damaged - _rcv_legacy_received(d.inbound_id, ol.sku_id));$q$);

  -- trusted booking: keep a confirmed case size on the booking line; write the discrepancy records
  v := pg_get_functiondef('public.rcv_book_pallet_trusted(uuid,text,uuid,jsonb,jsonb,text,text)'::regprocedure);
  if position($q$    update rcv_session_pallets set counts = facts where id = p_sp and counted_at is not null;$q$ in v) = 0 then raise exception 'rcv_book_pallet_trusted: line not found'; end if;
  execute replace(v, $q$    update rcv_session_pallets set counts = facts where id = p_sp and counted_at is not null;$q$,
    $q$    update rcv_session_pallets set counts = facts where id = p_sp and counted_at is not null;
    update inbound_lines il set units_per_case = z.per
      from (select y ->> 'lineId' lid, min((g ->> 'perCase')::int) per, count(distinct (g ->> 'perCase')::int) n
              from jsonb_array_elements(orig) y, jsonb_array_elements(y -> 'groups') g where (g ->> 'cases')::int > 0 group by 1) z
     where il.id::text = z.lid and z.n = 1 and il.units_per_case is null and il.inbound_id = (select inbound_id from rcv_sessions where id = sp.session_id);
    perform _rcv_record_discrepancies(p_sp);$q$);

  -- session read: earlier receiving counts as received; the case size comes from the booking line, else the product
  v := pg_get_functiondef('public.rcv_session(uuid)'::regprocedure);
  if position($q$'itemRef', upper(coalesce(nullif(s.barcode, ''), s.sku)), 'barcode', s.barcode, 'imageUrl', s.image_url, 'casePack', null,$q$ in v) = 0
     or position($q$'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', coalesce(il.qty_damaged, 0)$q$ in v) = 0 then raise exception 'rcv_session: line not found'; end if;
  v := replace(v, $q$'itemRef', upper(coalesce(nullif(s.barcode, ''), s.sku)), 'barcode', s.barcode, 'imageUrl', s.image_url, 'casePack', null,$q$,
    $q$'itemRef', upper(coalesce(nullif(s.barcode, ''), s.sku)), 'barcode', s.barcode, 'imageUrl', s.image_url, 'casePack', coalesce(il.units_per_case, s.units_per_case),$q$);
  execute replace(v, $q$'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', coalesce(il.qty_damaged, 0)$q$,
    $q$'qtyReceived', coalesce(il.qty_received, 0) + _rcv_legacy_received(d.inbound_id, il.sku_id), 'earlierReceiving', _rcv_legacy_received(d.inbound_id, il.sku_id), 'qtyDamaged', coalesce(il.qty_damaged, 0)$q$);

  -- the booking list: same
  v := pg_get_functiondef('public.rcv_open_bookings()'::regprocedure);
  if position($q$'qtyOrdered', il.qty_expected, 'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', il.qty_damaged)$q$ in v) = 0 then raise exception 'rcv_open_bookings: line not found'; end if;
  execute replace(v, $q$'qtyOrdered', il.qty_expected, 'qtyReceived', coalesce(il.qty_received, 0), 'qtyDamaged', il.qty_damaged)$q$,
    $q$'qtyOrdered', il.qty_expected, 'qtyReceived', coalesce(il.qty_received, 0) + _rcv_legacy_received(b.id, il.sku_id), 'qtyDamaged', il.qty_damaged, 'casePack', coalesce(il.units_per_case, s.units_per_case))$q$);

  -- arrival: a booking with earlier pallets of unknown quantity needs an admin review first
  v := pg_get_functiondef('public.rcv_start_arrival(uuid,text,text,integer,text)'::regprocedure);
  if position($q$  -- ShipBay bookings are one shipment each$q$ in v) = 0 then raise exception 'rcv_start_arrival: line not found'; end if;
  execute replace(v, $q$  -- ShipBay bookings are one shipment each$q$,
    $q$  if cardinality(_rcv_legacy_unknown(b.id)) > 0 then
    raise exception 'This PO has earlier pallets whose quantities are not on record (%). A ShipBay admin must review it in Pallets & Reconciliation first.', array_to_string(_rcv_legacy_unknown(b.id), ', ') using errcode = '55000';
  end if;
  -- ShipBay bookings are one shipment each$q$);

  -- final shortages: earlier receiving counts as received
  v := pg_get_functiondef('public.rcv_finalize_booking_trusted(uuid,uuid,jsonb,jsonb,timestamptz,text)'::regprocedure);
  if position($q$coalesce((e ->> 'qtyReceived')::int, 0) <> coalesce(il.qty_received, 0)$q$ in v) = 0
     or position($q$remaining := greatest(0, coalesce(il.qty_expected, 0) - coalesce(il.qty_received, 0) - il.qty_damaged);$q$ in v) = 0 then raise exception 'rcv_finalize_booking_trusted: line not found'; end if;
  v := replace(v, $q$coalesce((e ->> 'qtyReceived')::int, 0) <> coalesce(il.qty_received, 0)$q$, $q$coalesce((e ->> 'qtyReceived')::int, 0) <> coalesce(il.qty_received, 0) + _rcv_legacy_received(b.id, il.sku_id)$q$);
  execute replace(v, $q$remaining := greatest(0, coalesce(il.qty_expected, 0) - coalesce(il.qty_received, 0) - il.qty_damaged);$q$,
    $q$remaining := greatest(0, coalesce(il.qty_expected, 0) - coalesce(il.qty_received, 0) - il.qty_damaged - _rcv_legacy_received(b.id, il.sku_id));$q$);

  -- corrections: damaged / missing records follow the correction exactly like Souled's discrepancies
  v := pg_get_functiondef('public._rcv_rc_apply(uuid,uuid,jsonb,boolean,boolean,text)'::regprocedure);
  if position($q$    deltas := deltas || jsonb_build_array(jsonb_build_object('receiptId', rc.id, 'lineId', t ->> 'lineId', 'skuId', sku,$q$ in v) = 0
     or position($q$    update inbound_lines set qty_received = coalesce(qty_received, 0) + dg, qty_damaged = qty_damaged + ddm where id = (t ->> 'lineId')::uuid;$q$ in v) = 0 then raise exception '_rcv_rc_apply: line not found'; end if;
  v := replace(v, $q$    deltas := deltas || jsonb_build_array(jsonb_build_object('receiptId', rc.id, 'lineId', t ->> 'lineId', 'skuId', sku,$q$,
    $q$    if ddm < 0 and coalesce((select sum(qty) from rcv_discrepancies where receipt_id = rc.id and line_id::text = t ->> 'lineId' and kind = 'damaged' and status = 'open'), 0) < -ddm then
      blockers := blockers || jsonb_build_array(format('The damaged record for %s is already resolved. Reopen it in Discrepancies first.', ref));
    end if;
    if dms < 0 and coalesce((select sum(qty) from rcv_discrepancies where receipt_id = rc.id and line_id::text = t ->> 'lineId' and kind = 'missing' and status = 'open'), 0) < -dms then
      blockers := blockers || jsonb_build_array(format('The shortage record for %s is already resolved. Reopen it in Discrepancies first.', ref));
    end if;
    deltas := deltas || jsonb_build_array(jsonb_build_object('receiptId', rc.id, 'lineId', t ->> 'lineId', 'skuId', sku,$q$);
  execute replace(v, $q$    update inbound_lines set qty_received = coalesce(qty_received, 0) + dg, qty_damaged = qty_damaged + ddm where id = (t ->> 'lineId')::uuid;$q$,
    $q$    update inbound_lines set qty_received = coalesce(qty_received, 0) + dg, qty_damaged = qty_damaged + ddm where id = (t ->> 'lineId')::uuid;
    perform _rcv_rc_discrepancy(rc, (t ->> 'lineId')::uuid, sku, 'damaged', ddm, p_corr, p_note);
    perform _rcv_rc_discrepancy(rc, (t ->> 'lineId')::uuid, sku, 'missing', (t ->> 'missing')::int, p_corr, p_note);$q$);
end $r$;

do $g$ declare f text; begin
  foreach f in array array['public.rcv_legacy_review()', 'public.rcv_set_units_per_case(uuid,integer)', 'public.rcv_discrepancies_list(boolean)', 'public.rcv_resolve_discrepancy(uuid,text)', 'public.rcv_pallets()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public._rcv_legacy_received(uuid,uuid)', 'public._rcv_legacy_unknown(uuid)', 'public._rcv_record_discrepancies(uuid)',
    'public._rcv_rc_discrepancy(rcv_receipts,uuid,uuid,text,integer,uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $g$;
