-- Souled receiving transfer, backend slice 5 (DEV ONLY until verified): Pallets & Reconciliation — receipt quantity corrections,
-- the pallet list and History. Souled reference (export 34fd151): _rc_apply, _rc_begin, _rc_reason, rcv_preview_correction,
-- rcv_correct_receipt, rcv_pallets, rcv_history (owner only: _wf_owner_only).
-- Adapters: Souled owner → ShipBay admin login (shipbay_admin); inventory lot + pallet_items → the receipt's counted carton on its
-- pallet and ShipBay's ledger (_wms_post_stock posts the difference at the pallet's position, reason "adjust", naming the pallet);
-- "reserved for picking" → ShipBay's open picking stops on the pallet (_wms_pallet_busy); Souled's discrepancy records → the
-- receipt's own lines and the booking's damaged / received totals (ShipBay keeps no separate discrepancy table); FBA shipment
-- link and lot cost: Amazon-only, not carried. Every Souled blocker that has a ShipBay meaning is kept. Additive only.

create table if not exists public.rcv_corrections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.orgs(id),
  client_key text not null unique,
  kind text not null,
  request jsonb not null,
  reason text not null,
  inbound_id uuid, po_number text,
  receipt_ids uuid[] not null default '{}', pallet_ids uuid[] not null default '{}', session_ids uuid[] not null default '{}',
  before jsonb not null default '{}', after jsonb not null default '{}', stock_delta jsonb not null default '[]',
  location_note text, outcome text not null,
  actor_id uuid not null, actor_name text,
  created_at timestamptz not null default now()
);
alter table public.rcv_corrections enable row level security;
do $p$ begin
  if not exists (select 1 from pg_policies where tablename = 'rcv_corrections' and policyname = 'rcv_corrections_admin_read') then
    create policy rcv_corrections_admin_read on public.rcv_corrections for select to authenticated using (exists (select 1 from profiles where id = auth.uid() and role = 'shipbay_admin' and active is not false)); end if;
end $p$;
revoke insert, update, delete on public.rcv_corrections from anon, authenticated;

-- _wf_owner_only
create or replace function public._rcv_admin() returns uuid language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from profiles where id = auth.uid() and role = 'shipbay_admin' and active is not false) then
    raise exception 'Only a ShipBay admin can correct receiving.' using errcode = '42501';
  end if;
  return auth.uid();
end $$;
-- _rc_reason
create or replace function public._rcv_reason(p text) returns text language plpgsql immutable as $$
begin
  if length(btrim(coalesce(p, ''))) < 3 then raise exception 'Add a short reason for this correction' using errcode = '22023'; end if;
  return left(btrim(p), 1000);
end $$;
-- _rc_begin: one request key, one correction; a repeat returns the recorded one
create or replace function public._rcv_rc_begin(p_key text, p_request jsonb) returns rcv_corrections
language plpgsql security definer set search_path to 'public' as $$
declare c rcv_corrections;
begin
  if p_key is null or length(p_key) not between 8 and 120 then raise exception 'Missing request key' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('rcv-rc:' || p_key, 0));
  select * into c from rcv_corrections where client_key = p_key;
  if found and c.request <> p_request then raise exception 'This request key was already used for a different correction' using errcode = '23505'; end if;
  return c;
end $$;

-- units of one product the ledger still holds for a pallet at its position (receipts minus picks and other transactions)
create or replace function public._rcv_on_pallet(p_pallet uuid, p_sku uuid) returns integer language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(m.qty), 0)::int from inventory_moves m
   where m.sku_id = p_sku and ((m.ref_type = 'wms_pallet' and m.ref_id = p_pallet) or (m.ref_type is distinct from 'wms_pallet' and m.pallet_id = p_pallet));
$$;

-- _rc_apply: preview (p_apply false) lists every blocker; apply raises the first one and changes nothing
create or replace function public._rcv_rc_apply(p_corr uuid, p_receipt uuid, p_target jsonb, p_physical boolean, p_apply boolean, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare rc rcv_receipts; b inbound_shipments; pal wms_pallets; eff jsonb; new_eff jsonb; t jsonb; e jsonb; il record; blockers jsonb := '[]';
  lines_out jsonb := '[]'; deltas jsonb := '[]'; og int; odm int; oms int; ng int; ndm int; nms int; dg int; ddm int; dms int; ref text; sku uuid;
  has_detail boolean; detail_changed boolean; detail jsonb; phys int; touched boolean := false; total_dg int := 0; onpal int; ncart int; c wms_cartons; v_seq int;
begin
  if p_apply then select * into rc from rcv_receipts where id = p_receipt for update; else select * into rc from rcv_receipts where id = p_receipt; end if;
  if not found then raise exception 'Receipt not found' using errcode = 'P0002'; end if;
  if jsonb_typeof(p_target) is distinct from 'array' then raise exception 'Malformed correction' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_target) x where jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x -> 'lineId') is distinct from 'string' or btrim(x ->> 'lineId') = '') then
    raise exception 'Every corrected product needs its PO line' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_array_elements(p_target)) <> (select count(distinct btrim(x ->> 'lineId')) from jsonb_array_elements(p_target) x)
     or (select count(*) from jsonb_array_elements(p_target) x where x ->> 'lineId' <> btrim(x ->> 'lineId')) > 0 then
    raise exception 'A PO line appears more than once in this correction' using errcode = '22023';
  end if;
  if rc.reversed_at is not null then blockers := blockers || jsonb_build_array('This receipt was already unreceived.'); end if;
  eff := coalesce(rc.corrected_lines, rc.lines);
  if p_apply then select * into pal from wms_pallets where id = rc.pallet_id for update; else select * into pal from wms_pallets where id = rc.pallet_id; end if;
  if p_apply then select * into b from inbound_shipments where id = rc.inbound_id for update; else select * into b from inbound_shipments where id = rc.inbound_id; end if;
  if b.status = 'cancelled' then blockers := blockers || jsonb_build_array('The booking was cancelled. Reopen it before correcting its receipts.'); end if;
  new_eff := eff;
  for t in select * from jsonb_array_elements(p_target) loop
    if exists (select 1 from unnest(array['good', 'damaged', 'missing']) k
               where jsonb_typeof(t -> k) is distinct from 'number' or (t ->> k)::numeric < 0 or (t ->> k)::numeric <> trunc((t ->> k)::numeric) or (t ->> k)::numeric > 1000000) then
      raise exception 'Quantities must be whole numbers, 0 or more' using errcode = '22023';
    end if;
    has_detail := t ? 'groups' or t ? 'loose'; detail := null;
    if has_detail then
      if jsonb_typeof(coalesce(t -> 'groups', '[]')) is distinct from 'array'
         or (t ? 'loose' and (jsonb_typeof(t -> 'loose') is distinct from 'number' or (t ->> 'loose')::numeric < 0 or (t ->> 'loose')::numeric <> trunc((t ->> 'loose')::numeric) or (t ->> 'loose')::numeric > 1000000))
         or exists (select 1 from jsonb_array_elements(coalesce(t -> 'groups', '[]')) g
                     where jsonb_typeof(g -> 'cases') is distinct from 'number' or jsonb_typeof(g -> 'perCase') is distinct from 'number'
                        or (g ->> 'cases')::numeric < 0 or (g ->> 'cases')::numeric <> trunc((g ->> 'cases')::numeric) or (g ->> 'cases')::numeric > 100000
                        or (g ->> 'perCase')::numeric < 1 or (g ->> 'perCase')::numeric <> trunc((g ->> 'perCase')::numeric) or (g ->> 'perCase')::numeric > 10000) then
        raise exception 'Cases must be whole numbers and each case size at least 1' using errcode = '22023';
      end if;
      select coalesce(jsonb_agg(jsonb_build_object('cases', (g ->> 'cases')::int, 'perCase', (g ->> 'perCase')::int)), '[]') into detail
        from jsonb_array_elements(coalesce(t -> 'groups', '[]')) g where (g ->> 'cases')::int > 0;
      phys := coalesce((select sum((g ->> 'cases')::int * (g ->> 'perCase')::int) from jsonb_array_elements(detail) g), 0) + coalesce((t ->> 'loose')::int, 0);
      if phys <> (t ->> 'good')::int + (t ->> 'damaged')::int + (t ->> 'missing')::int then
        raise exception 'Cases and loose units add up to %, but sellable + damaged + missing is %', phys, (t ->> 'good')::int + (t ->> 'damaged')::int + (t ->> 'missing')::int using errcode = '22023';
      end if;
      detail := jsonb_build_object('groups', detail, 'loose', coalesce((t ->> 'loose')::int, 0));
    end if;
    e := null; select x into e from jsonb_array_elements(eff) x where x ->> 'lineId' = t ->> 'lineId' limit 1;
    select il2.id, il2.sku_id, il2.qty_expected, coalesce(il2.qty_received, 0) qty_received, il2.qty_damaged, s.sku into il
      from inbound_lines il2 join skus s on s.id = il2.sku_id where il2.inbound_id = rc.inbound_id and il2.id::text = t ->> 'lineId';
    if e is null and il.id is null then blockers := blockers || jsonb_build_array('A corrected product is not on this PO.'); continue; end if;
    sku := coalesce((e ->> 'skuId')::uuid, il.sku_id); ref := coalesce(e ->> 'sku', il.sku);
    og := coalesce((e ->> 'good')::int, 0); odm := coalesce((e ->> 'damaged')::int, 0); oms := coalesce((e ->> 'missing')::int, 0);
    ng := (t ->> 'good')::int; ndm := (t ->> 'damaged')::int; nms := (t ->> 'missing')::int;
    dg := ng - og; ddm := ndm - odm; dms := nms - oms;
    lines_out := lines_out || jsonb_build_array(jsonb_build_object('lineId', t ->> 'lineId', 'skuId', sku, 'itemRef', ref,
      'before', jsonb_build_object('good', og, 'damaged', odm, 'missing', oms), 'after', jsonb_build_object('good', ng, 'damaged', ndm, 'missing', nms), 'stockDelta', dg));
    detail_changed := has_detail and (e is null or coalesce(e -> 'groups', 'null') is distinct from detail -> 'groups' or coalesce(e -> 'loose', 'null') is distinct from detail -> 'loose');
    if detail is not null then lines_out := jsonb_set(lines_out, array[(jsonb_array_length(lines_out) - 1)::text, 'detail'], detail); end if;
    continue when dg = 0 and ddm = 0 and dms = 0 and not coalesce(detail_changed, false);
    touched := true; total_dg := total_dg + dg;
    if dg <> 0 then
      if pal.id is null then blockers := blockers || jsonb_build_array('This receipt has no pallet on file.');
      else
        if pal.status = 'void' then blockers := blockers || jsonb_build_array(format('%s is voided.', pal.psku)); end if;
        if pal.status in ('departed', 'off_floor') then blockers := blockers || jsonb_build_array(format('%s is no longer on the shared floor. Its stock follows its own records.', pal.psku)); end if;
        select count(*) into ncart from wms_cartons where pallet_id = pal.id and sku_id = sku and open_box_at is null;
        if ncart > 1 then blockers := blockers || jsonb_build_array(format('The stock for %s on %s cannot be identified with certainty, so its stock is not changed.', ref, pal.psku)); end if;
        onpal := _rcv_on_pallet(pal.id, sku);
        if dg < 0 and onpal < -dg then
          blockers := blockers || jsonb_build_array(format('Only %s of %s from this receipt are still in stock; the rest were picked or used. Reduce by at most %s.', onpal, ref, greatest(onpal, 0)));
        end if;
        if dg < 0 and _wms_pallet_busy(pal.id) then
          blockers := blockers || jsonb_build_array(format('%s has picking planned from it. Finish or hand back that wave first.', pal.psku));
        end if;
      end if;
      if dg > 0 and not coalesce(p_physical, false) then blockers := blockers || jsonb_build_array(format('Confirm the %s extra units of %s are physically here.', dg, ref)); end if;
    end if;
    if il.id is not null and (il.qty_received + dg < 0 or il.qty_damaged + ddm < 0) then
      blockers := blockers || jsonb_build_array(format('PO totals for %s are lower than this receipt. Reload and review.', ref));
    end if;
    deltas := deltas || jsonb_build_array(jsonb_build_object('receiptId', rc.id, 'lineId', t ->> 'lineId', 'skuId', sku, 'itemRef', ref, 'good', dg, 'damaged', ddm, 'missing', dms));
    if e is null then
      new_eff := new_eff || jsonb_build_array(jsonb_build_object('lineId', t ->> 'lineId', 'skuId', sku, 'sku', ref, 'good', ng, 'damaged', ndm, 'missing', nms) || coalesce(detail, '{}'));
    else
      select jsonb_agg(case when x ->> 'lineId' = t ->> 'lineId' then x || jsonb_build_object('good', ng, 'damaged', ndm, 'missing', nms) || coalesce(detail, '{}') else x end)
        into new_eff from jsonb_array_elements(new_eff) x;
    end if;
  end loop;

  if not p_apply or jsonb_array_length(blockers) > 0 then
    if p_apply then raise exception '%', blockers ->> 0 using errcode = '55000'; end if;
    return jsonb_build_object('receiptId', rc.id, 'poId', rc.inbound_id, 'lines', lines_out, 'blockers', blockers, 'seq', rc.correction_seq, 'changed', touched, 'stockDelta', total_dg);
  end if;
  if not touched then return jsonb_build_object('receiptId', rc.id, 'lines', lines_out, 'changed', false, 'stockDelta', 0, 'deltas', '[]'::jsonb); end if;

  for t in select * from jsonb_array_elements(deltas) loop
    dg := (t ->> 'good')::int; ddm := (t ->> 'damaged')::int; sku := (t ->> 'skuId')::uuid; ref := t ->> 'itemRef';
    if dg <> 0 then
      select * into c from wms_cartons where pallet_id = pal.id and sku_id = sku and open_box_at is null for update;
      if c.id is null then
        if dg < 0 then raise exception 'Pallet contents for % changed during the correction. Nothing was applied; reload and review.', ref using errcode = '40001'; end if;
        select coalesce(max(seq), 0) + 1 into v_seq from wms_cartons where pallet_id = pal.id;
        insert into wms_cartons (pallet_id, org_id, seq, code, sku_id, item_no, item_name, units_per_carton, fba, cle, scanned_at, scanned_by_name)
        values (pal.id, pal.org_id, v_seq, 'C' || regexp_replace(pal.psku, '\D', '', 'g') || lpad(v_seq::text, 2, '0'), sku, ref,
                (select name from skus where id = sku), dg, false, true, now(), (select coalesce(full_name, email) from profiles where id = auth.uid()));
      elsif coalesce(c.units_per_carton, 0) + dg < 0 then
        raise exception 'Pallet contents for % changed during the correction. Nothing was applied; reload and review.', ref using errcode = '40001';
      elsif coalesce(c.units_per_carton, 0) + dg = 0 then
        delete from wms_cartons where id = c.id;
      else
        update wms_cartons set units_per_carton = coalesce(units_per_carton, 0) + dg where id = c.id;
      end if;
      perform _wms_post_stock(pal.id);
    end if;
    update inbound_lines set qty_received = coalesce(qty_received, 0) + dg, qty_damaged = qty_damaged + ddm where id = (t ->> 'lineId')::uuid;
  end loop;
  update rcv_receipts set corrected_lines = new_eff, correction_seq = correction_seq + 1, good_units = good_units + total_dg where id = rc.id;
  insert into wms_activity (org_id, kind, qty, ref, actor, actor_name, detail)
  values (rc.org_id, 'receiving_corrected', total_dg, pal.psku, auth.uid(), (select coalesce(full_name, email) from profiles where id = auth.uid()),
          jsonb_build_object('correction', p_corr, 'receipt', rc.id, 'booking', rc.inbound_id, 'note', left(coalesce(p_note, ''), 300)));
  return jsonb_build_object('receiptId', rc.id, 'poId', rc.inbound_id, 'lines', lines_out, 'changed', true, 'stockDelta', total_dg, 'deltas', deltas);
end $$;

create or replace function public.rcv_preview_correction(p_receipt uuid, p_lines jsonb, p_physical boolean) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return _rcv_rc_apply(null, p_receipt, p_lines, p_physical, false, null);
end $$;

create or replace function public.rcv_correct_receipt(p_receipt uuid, p_seq integer, p_lines jsonb, p_physical boolean, p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); req jsonb; c rcv_corrections; rc rcv_receipts; res jsonb; cid uuid := gen_random_uuid(); why text;
begin
  why := _rcv_reason(p_reason);
  req := jsonb_build_object('receipt', p_receipt, 'seq', p_seq, 'lines', p_lines, 'physical', coalesce(p_physical, false), 'reason', why);
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  select * into rc from rcv_receipts where id = p_receipt for update;
  if not found then raise exception 'Receipt not found' using errcode = 'P0002'; end if;
  if rc.correction_seq <> p_seq then raise exception 'Someone else corrected this receipt. Reload and review again.' using errcode = '40001'; end if;
  res := _rcv_rc_apply(cid, p_receipt, p_lines, p_physical, true, why);
  if not (res ->> 'changed')::boolean then raise exception 'Nothing changed' using errcode = '22023'; end if;
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, po_number, receipt_ids, pallet_ids, session_ids,
      before, after, stock_delta, location_note, outcome, actor_id, actor_name)
  values (cid, rc.org_id, p_key, 'quantity', req, why, rc.inbound_id, (select reference from inbound_shipments where id = rc.inbound_id), array[rc.id], array[rc.pallet_id], array[rc.session_id],
      jsonb_build_object('lines', coalesce(rc.corrected_lines, rc.lines)), jsonb_build_object('lines', res -> 'lines'),
      res -> 'deltas', 'Pallet location unchanged.', 'applied', o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $$;

-- rcv_pallets: the pallets the transferred receiving made, with contents (what the ledger holds) and receipts
create or replace function public.rcv_pallets() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'code', p.psku, 'client', o.name, 'nexusLocation', l.code, 'location', l.code, 'status', p.status,
      'voidedAt', p.voided_at, 'voidReason', p.void_reason, 'physical', p.status, 'createdAt', p.created_at, 'held', p.held,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('itemRef', s.sku, 'skuId', s.id, 'quantity', _rcv_on_pallet(p.id, s.id), 'reserved', 0) order by s.sku), '[]')
                from skus s where s.id in (select c.sku_id from wms_cartons c where c.pallet_id = p.id)),
      'receipts', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'poId', r.inbound_id, 'poNumber', b.reference, 'reversed', r.reversed_at is not null, 'seq', r.correction_seq,
                    'lines', coalesce(r.corrected_lines, r.lines))), '[]')
                from rcv_receipts r join inbound_shipments b on b.id = r.inbound_id where r.pallet_id = p.id),
      'deliveryId', sp.session_id) order by p.psku desc), '[]')
    from wms_pallets p join rcv_session_pallets sp on sp.pallet_id = p.id join orgs o on o.id = p.org_id left join locations l on l.id = p.location_id);
end $$;

-- rcv_history: every correction, newest first
create or replace function public.rcv_history() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(to_jsonb(c) - 'request' order by c.created_at desc), '[]') from (select * from rcv_corrections order by created_at desc limit 500) c);
end $$;

do $g$ declare f text; begin
  foreach f in array array['public.rcv_preview_correction(uuid,jsonb,boolean)', 'public.rcv_correct_receipt(uuid,integer,jsonb,boolean,text,text)', 'public.rcv_pallets()', 'public.rcv_history()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public._rcv_admin()', 'public._rcv_reason(text)', 'public._rcv_rc_begin(text,jsonb)', 'public._rcv_on_pallet(uuid,uuid)',
    'public._rcv_rc_apply(uuid,uuid,jsonb,boolean,boolean,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $g$;
