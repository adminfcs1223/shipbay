-- (dev_051) Souled "Move receipt to another PO" (_rc_reassign, rcv_preview_reassign, rcv_reassign_receipt, _rc_open_guided_blocker),
-- ShipBay adaptation: a booked guided receipt moves from booking A to booking B of the SAME client. The booking lines' received and
-- damaged totals move by exactly the receipt's units, its open discrepancy records follow it, the receipt keeps its original booking
-- for History. Stock is not touched: ShipBay's stock is the client's per SKU and the pallet (and its location) stays as it is.
-- Not ported: unit-cost restatement (Souled's landed cost; ShipBay holds client-owned stock without a cost basis) — p_cost_ack is
-- accepted and ignored, costChanges is always empty. Blockers are Souled's, with bookings for POs, plus: another client's booking.
alter table public.rcv_receipts add column if not exists original_inbound_id uuid references public.inbound_shipments(id);
alter table public.rcv_receipts add column if not exists reassigned_at timestamptz;

create or replace function public._rcv_open_guided_blocker(p_receipt uuid) returns text language sql stable security definer set search_path = public as $f$
  select 'This pallet is part of a guided shipment that is not signed yet. Finish and sign that shipment first, then move it.'
    from rcv_receipts r join rcv_sessions s on s.id = r.session_id
   where r.id = p_receipt and s.reversed_at is null and s.cancelled_at is null
     and not exists (select 1 from rcv_signatures g where g.session_id = s.id)
   limit 1
$f$;
revoke all on function public._rcv_open_guided_blocker(uuid) from public, anon, authenticated;

create or replace function public._rcv_reassign(p_corr uuid, p_receipt uuid, p_target text, p_map jsonb, p_physical boolean, p_apply boolean)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare rc rcv_receipts; src inbound_shipments; dst inbound_shipments; tgt uuid; dst_no text; src_no text; x jsonb; blockers jsonb := '[]'; out jsonb := '[]';
  new_eff jsonb := '[]'; used uuid[] := '{}'; tl inbound_lines; sl inbound_lines; to_line uuid; n int; g int; dm int; ms int; ref text; sess rcv_sessions; m jsonb;
begin
  if p_target is null or p_target !~ '^[0-9a-fA-F-]{36}$' then raise exception 'Choose the booking these units belong to' using errcode = '22023'; end if;
  if p_map is not null and jsonb_typeof(p_map) is distinct from 'object' then raise exception 'Malformed line choice' using errcode = '22023'; end if;
  tgt := p_target::uuid;
  if p_apply then select * into rc from rcv_receipts where id = p_receipt for update; else select * into rc from rcv_receipts where id = p_receipt; end if;
  if not found then raise exception 'Receipt not found' using errcode = 'P0002'; end if;
  if p_apply then
    perform 1 from inbound_shipments where id in (rc.inbound_id, tgt) order by id for update;
    perform 1 from inbound_lines where inbound_id in (rc.inbound_id, tgt) order by id for update;
    perform 1 from rcv_discrepancies where inbound_id in (rc.inbound_id, tgt) order by id for update;
  end if;
  select * into src from inbound_shipments where id = rc.inbound_id;
  select * into dst from inbound_shipments where id = tgt;
  src_no := coalesce(src.reference, rc.inbound_id::text);
  if rc.reversed_at is not null then blockers := blockers || jsonb_build_array('This receipt was unreceived.'); end if;
  if tgt = rc.inbound_id then blockers := blockers || jsonb_build_array('The receipt is already on this booking.'); end if;
  if dst.id is null or dst.org_id is distinct from rc.org_id then
    blockers := blockers || jsonb_build_array(case when dst.id is null then 'That booking was not found.' else format('Booking %s belongs to another client. Units never move between clients.', dst.reference) end);
    if p_apply then raise exception '%', blockers ->> (jsonb_array_length(blockers) - 1) using errcode = '55000'; end if;
    return jsonb_build_object('receiptId', rc.id, 'fromPo', rc.inbound_id, 'fromPoNumber', src_no, 'toPo', p_target, 'lines', '[]'::jsonb, 'costChanges', '[]'::jsonb,
      'blockers', blockers, 'seq', rc.correction_seq);
  end if;
  dst_no := dst.reference;
  if src.rcv_final is not null then blockers := blockers || jsonb_build_array('The original booking was finalized. Reopen it first.'); end if;
  if dst.rcv_final is not null or dst.status in ('cancelled', 'canceled', 'closed') then
    blockers := blockers || jsonb_build_array(format('Booking %s is %s. Only open bookings can take received units.', dst_no, case when dst.rcv_final is not null then 'finalized' else dst.status end));
  end if;
  if cardinality(_rcv_legacy_unknown(tgt)) > 0 or exists (select 1 from inbound_lines il where il.inbound_id = tgt and _rcv_legacy_received(tgt, il.sku_id) > 0) then
    blockers := blockers || jsonb_build_array(format('Booking %s was received before guided receiving. A guided receipt cannot be mixed into it.', dst_no));
  end if;
  if exists (select 1 from rcv_session_pallets sp join rcv_sessions s on s.id = sp.session_id
              where s.inbound_id = tgt and s.reversed_at is null and s.cancelled_at is null and sp.counted_at is null) then
    blockers := blockers || jsonb_build_array(format('Booking %s has a pallet still being counted. Finish it first.', dst_no));
  end if;
  select * into sess from rcv_sessions where id = rc.session_id;
  if sess.parcel_id is not null then
    blockers := blockers || jsonb_build_array(format('These units arrived as tracked parcel %s of the original booking. The parcel cannot be moved to another booking.', sess.parcel_id));
  end if;
  if not coalesce(p_physical, false) then
    blockers := blockers || jsonb_build_array(format('Confirm you checked the labels or paperwork and these units belong to booking %s.', dst_no));
  end if;
  for x in select * from jsonb_array_elements(coalesce(rc.corrected_lines, rc.lines)) loop
    g := coalesce((x ->> 'good')::int, 0); dm := coalesce((x ->> 'damaged')::int, 0); ms := coalesce((x ->> 'missing')::int, 0);
    continue when g = 0 and dm = 0 and ms = 0;
    ref := coalesce(x ->> 'sku', (select sku from skus where id = (x ->> 'skuId')::uuid));
    tl := null; to_line := null;
    if p_map is not null and p_map ? (x ->> 'lineId') then
      begin to_line := (p_map ->> (x ->> 'lineId'))::uuid; exception when others then to_line := null; end;
      select * into tl from inbound_lines where id = to_line and inbound_id = tgt;
      if tl.id is null then blockers := blockers || jsonb_build_array(format('The chosen line for %s is not on booking %s.', ref, dst_no)); end if;
    else
      select count(*) into n from inbound_lines where inbound_id = tgt and sku_id = (x ->> 'skuId')::uuid;
      if n = 0 then blockers := blockers || jsonb_build_array(format('%s is not on booking %s. Add it to that booking first, or correct the product.', ref, dst_no));
      elsif n > 1 then blockers := blockers || jsonb_build_array(format('%s is on several lines of booking %s. Choose the line.', ref, dst_no));
      else select * into tl from inbound_lines where inbound_id = tgt and sku_id = (x ->> 'skuId')::uuid; to_line := tl.id; end if;
    end if;
    if tl.id is not null and tl.sku_id is distinct from (x ->> 'skuId')::uuid then
      blockers := blockers || jsonb_build_array(format('The chosen line on booking %s is a different product than %s.', dst_no, ref)); tl := null;
    end if;
    if to_line is not null and to_line = any(used) then blockers := blockers || jsonb_build_array(format('Two products would land on the same line of booking %s.', dst_no)); end if;
    used := used || to_line;
    if tl.id is not null and g + dm > coalesce(tl.qty_expected, 0) - coalesce(tl.qty_received, 0) - coalesce(tl.qty_damaged, 0) then
      blockers := blockers || jsonb_build_array(format('Booking %s has %s of %s still open; this receipt has %s.', dst_no,
        greatest(coalesce(tl.qty_expected, 0) - coalesce(tl.qty_received, 0) - coalesce(tl.qty_damaged, 0), 0), ref, g + dm));
    end if;
    select * into sl from inbound_lines where id = (x ->> 'lineId')::uuid;
    if sl.id is null or coalesce(sl.qty_received, 0) < g or coalesce(sl.qty_damaged, 0) < dm then
      blockers := blockers || jsonb_build_array(format('The original booking totals for %s are lower than this receipt. Reload and review.', ref));
    end if;
    if exists (select 1 from rcv_discrepancies d where d.receipt_id = rc.id and d.line_id = (x ->> 'lineId')::uuid and d.status <> 'open' and d.superseded_by is null) then
      blockers := blockers || jsonb_build_array(format('The damage/shortage record for %s is already resolved.', ref));
    end if;
    new_eff := new_eff || jsonb_build_array(x || jsonb_build_object('lineId', coalesce(to_line::text, x ->> 'lineId'), 'reassignedFromLineId', x ->> 'lineId'));
    out := out || jsonb_build_array(jsonb_build_object('fromLineId', x ->> 'lineId', 'toLineId', to_line, 'skuId', x ->> 'skuId', 'itemRef', ref,
      'good', g, 'damaged', dm, 'missing', ms));
  end loop;
  if jsonb_array_length(out) = 0 then blockers := blockers || jsonb_build_array('This receipt has no units to move.'); end if;
  if not p_apply or jsonb_array_length(blockers) > 0 then
    if p_apply then raise exception '%', blockers ->> 0 using errcode = '55000'; end if;
    return jsonb_build_object('receiptId', rc.id, 'fromPo', rc.inbound_id, 'fromPoNumber', src_no, 'toPo', p_target, 'toPoNumber', dst_no,
      'lines', out, 'costChanges', '[]'::jsonb, 'blockers', blockers, 'seq', rc.correction_seq);
  end if;
  for m in select * from jsonb_array_elements(out) loop
    update inbound_lines set qty_received = coalesce(qty_received, 0) - (m ->> 'good')::int, qty_damaged = qty_damaged - (m ->> 'damaged')::int
     where id = (m ->> 'fromLineId')::uuid;
    update inbound_lines set qty_received = coalesce(qty_received, 0) + (m ->> 'good')::int, qty_damaged = qty_damaged + (m ->> 'damaged')::int
     where id = (m ->> 'toLineId')::uuid;
    update rcv_discrepancies set inbound_id = tgt, line_id = (m ->> 'toLineId')::uuid,
        note = left(concat_ws(' · ', nullif(note, ''), format('Moved from booking %s', src_no)), 1000)
     where receipt_id = rc.id and line_id = (m ->> 'fromLineId')::uuid and status = 'open';
  end loop;
  perform set_config('shipbay.rcv_lifecycle', 'on', true);
  update rcv_receipts set original_inbound_id = coalesce(original_inbound_id, inbound_id), inbound_id = tgt, corrected_lines = new_eff,
      correction_seq = correction_seq + 1, reassigned_at = now()
   where id = rc.id;
  perform set_config('shipbay.rcv_lifecycle', '', true);
  return jsonb_build_object('receiptId', rc.id, 'fromPo', rc.inbound_id, 'toPo', p_target, 'toPoNumber', dst_no, 'lines', out, 'costChanges', '[]'::jsonb,
    'blockers', '[]'::jsonb);
end $f$;
revoke all on function public._rcv_reassign(uuid, uuid, text, jsonb, boolean, boolean) from public, anon, authenticated;

create or replace function public.rcv_preview_reassign(p_receipt uuid, p_target text, p_map jsonb, p_physical boolean, p_cost_ack boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare res jsonb; b text;
begin
  perform _rcv_admin();
  res := _rcv_reassign(null, p_receipt, p_target, p_map, p_physical, false);
  b := _rcv_open_guided_blocker(p_receipt);
  if b is not null then res := jsonb_set(res, '{blockers}', coalesce(res -> 'blockers', '[]'::jsonb) || to_jsonb(b)); end if;
  return res;
end $f$;

create or replace function public.rcv_reassign_receipt(p_receipt uuid, p_seq integer, p_target text, p_map jsonb, p_physical boolean, p_cost_ack boolean, p_reason text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare o uuid := _rcv_admin(); req jsonb; c rcv_corrections; rc rcv_receipts; res jsonb; cid uuid := gen_random_uuid(); why text; why_open text;
begin
  why := _rcv_reason(p_reason);
  req := jsonb_build_object('receipt', p_receipt, 'seq', p_seq, 'target', p_target, 'map', coalesce(p_map, '{}'::jsonb), 'physical', coalesce(p_physical, false), 'reason', why);
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  select * into rc from rcv_receipts where id = p_receipt for update;
  if not found then raise exception 'Receipt not found' using errcode = 'P0002'; end if;
  if rc.correction_seq <> p_seq then raise exception 'Someone else corrected this receipt. Reload and review again.' using errcode = '40001'; end if;
  perform 1 from rcv_sessions where id = rc.session_id for update;
  why_open := _rcv_open_guided_blocker(rc.id);
  if why_open is not null then raise exception '%', why_open using errcode = '55000'; end if;
  res := _rcv_reassign(cid, p_receipt, p_target, p_map, p_physical, true);
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, po_number, receipt_ids, pallet_ids, session_ids,
      before, after, stock_delta, location_note, outcome, actor_id, actor_name)
  values (cid, rc.org_id, p_key, 'reassign', req, why, rc.inbound_id, (select reference from inbound_shipments where id = rc.inbound_id), array[rc.id], array[rc.pallet_id], array[rc.session_id],
      jsonb_build_object('poId', rc.inbound_id, 'poNumber', (select reference from inbound_shipments where id = rc.inbound_id), 'lines', coalesce(rc.corrected_lines, rc.lines)),
      jsonb_build_object('poId', res -> 'toPo', 'poNumber', res -> 'toPoNumber', 'lines', res -> 'lines'),
      '[]', 'Client stock and pallet locations unchanged.', 'applied', o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $f$;
revoke all on function public.rcv_preview_reassign(uuid, text, jsonb, boolean, boolean) from public, anon;
revoke all on function public.rcv_reassign_receipt(uuid, integer, text, jsonb, boolean, boolean, text, text) from public, anon;
grant execute on function public.rcv_preview_reassign(uuid, text, jsonb, boolean, boolean) to authenticated;
grant execute on function public.rcv_reassign_receipt(uuid, integer, text, jsonb, boolean, boolean, text, text) to authenticated;

-- Souled _rc_scope('po'): a receipt that was moved is still found from its original booking.
create or replace function public._rcv_scope(p_scope text, p_ref text) returns uuid[] language sql stable security definer set search_path = public as $f$
  select coalesce(array_agg(distinct r.id order by r.id), '{}') from rcv_receipts r
   where (p_scope = 'pallet' and r.pallet_id::text = p_ref) or (p_scope = 'delivery' and r.session_id::text = p_ref)
      or (p_scope = 'po' and (r.inbound_id::text = p_ref or r.original_inbound_id::text = p_ref));
$f$;
