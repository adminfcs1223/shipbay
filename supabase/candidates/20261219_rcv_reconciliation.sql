-- Souled receiving transfer, slice 7 (DEV ONLY until verified): the rest of Pallets & Reconciliation.
-- Souled reference (export 34fd151, live definitions): _rc_scope, rcv_scope_overview, rcv_unreceive, rcv_void_pallet,
-- rcv_transfer_contents, rcv_cancel_session_pallet, _rcv_cancel_session, _rcv_void_uncounted, _rc_nexus_gate, _rc_pallet_version,
-- _rc_delete_pallet + _rc_delete_pallet_v1 (the effective two-click delete), rcv_delete_pallet(_preview)(_trusted), rcv_delete_pallet_status,
-- rcv_confirm_release, _rcv_shipment_summary, _rcv_shipment_version, _rcv_delete_shipment_core, rcv_delete_shipment(_preview)_trusted,
-- rcv_shipments, rcv_pending_deletes_trusted, rcv_pallet_attribution, rcv_attribution_review, rcv_attribution_reconcile.
-- Adapters: Souled "voided + physical hold" = ShipBay pallet status 'void' while it still has its position; the hold ends only when
-- the release goes through ShipBay's existing Nexus release path (Warehouse Map → Release, which clears the position on Nexus's yes)
-- and someone confirms it (rcv_confirm_release). A void pallet's ledger is already zero before it is voided (every delete reverses its
-- receipts first and refuses units not linked to a receipt), so voiding never removes unexplained stock. Souled's lot links have no
-- ShipBay counterpart: the attribution review reports the evidence (receipts, booking link, ledger) and records the admin's check; it
-- never invents a link. Additive only.

-- _rc_scope: receipts in a pallet / shipment / booking
create or replace function public._rcv_scope(p_scope text, p_ref text) returns uuid[] language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(distinct r.id order by r.id), '{}') from rcv_receipts r
   where (p_scope = 'pallet' and r.pallet_id::text = p_ref) or (p_scope = 'delivery' and r.session_id::text = p_ref) or (p_scope = 'po' and r.inbound_id::text = p_ref);
$$;

create or replace function public.rcv_scope_overview(p_scope text, p_ref text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare ids uuid[]; out jsonb := '[]'; r rcv_receipts; zero_t jsonb;
begin
  perform _rcv_admin();
  if p_scope not in ('pallet', 'delivery', 'po') then raise exception 'Unknown scope' using errcode = '22023'; end if;
  ids := _rcv_scope(p_scope, p_ref);
  for r in select * from rcv_receipts where id = any(ids) order by created_at loop
    select coalesce(jsonb_agg(jsonb_build_object('lineId', x ->> 'lineId', 'good', 0, 'damaged', 0, 'missing', 0)), '[]') into zero_t from jsonb_array_elements(coalesce(r.corrected_lines, r.lines)) x;
    out := out || jsonb_build_array(jsonb_build_object('receiptId', r.id, 'poId', r.inbound_id, 'poNumber', (select reference from inbound_shipments where id = r.inbound_id),
      'receiptDate', r.receipt_date, 'recordedBy', r.recorded_by_name, 'createdAt', r.created_at, 'seq', r.correction_seq, 'reversedAt', r.reversed_at,
      'corrected', r.corrected_lines is not null, 'poExists', true, 'deliveryId', r.session_id,
      'deliveryReversed', exists (select 1 from rcv_sessions s where s.id = r.session_id and s.reversed_at is not null),
      'signed', exists (select 1 from rcv_signatures g where g.session_id = r.session_id),
      'lines', (select coalesce(jsonb_agg(x || jsonb_build_object('itemRef', coalesce(x ->> 'sku', s.sku), 'title', s.name)), '[]')
                from jsonb_array_elements(coalesce(r.corrected_lines, r.lines)) x left join skus s on s.id = (x ->> 'skuId')::uuid),
      'pallets', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'code', p.psku, 'nexusLocation', l.code, 'location', l.code, 'voided', p.status = 'void')), '[]')
                from wms_pallets p left join locations l on l.id = p.location_id where p.id = r.pallet_id),
      'reversal', _rcv_rc_apply(null, r.id, zero_t, false, false, null)));
  end loop;
  return jsonb_build_object('scope', p_scope, 'ref', p_ref, 'receipts', out);
end $$;

-- rcv_po_lines: a booking's lines for the correction screen
create or replace function public.rcv_po_lines(p_po uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('lineId', il.id, 'skuId', s.id, 'itemRef', s.sku, 'title', s.name, 'ordered', il.qty_expected,
      'received', coalesce(il.qty_received, 0) + _rcv_legacy_received(il.inbound_id, il.sku_id), 'damaged', il.qty_damaged, 'casePack', coalesce(il.units_per_case, s.units_per_case)) order by s.sku), '[]')
    from inbound_lines il join skus s on s.id = il.sku_id where il.inbound_id = p_po);
end $$;

-- rcv_unreceive: reverse whole receipts (every quantity to 0) in one shipment, pallet or booking
create or replace function public.rcv_unreceive(p_scope text, p_ref text, p_receipts uuid[], p_seqs integer[], p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); req jsonb; c rcv_corrections; scope_ids uuid[]; rid uuid; rc rcv_receipts; zero_t jsonb; res jsonb; deltas jsonb := '[]';
  befores jsonb := '[]'; cid uuid := gen_random_uuid(); why text; pals uuid[]; dels uuid[]; held text; v_org uuid; v_inb uuid;
begin
  why := _rcv_reason(p_reason);
  if p_receipts is null or cardinality(p_receipts) = 0 or array_position(p_receipts, null) is not null
     or cardinality(p_receipts) <> (select count(distinct x) from unnest(p_receipts) x) or p_seqs is null or cardinality(p_receipts) <> cardinality(p_seqs) then
    raise exception 'Choose what to unreceive' using errcode = '22023';
  end if;
  req := jsonb_build_object('scope', p_scope, 'ref', p_ref, 'receipts', to_jsonb(p_receipts), 'seqs', to_jsonb(p_seqs), 'reason', why);
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  scope_ids := _rcv_scope(p_scope, p_ref);
  if not (p_receipts <@ scope_ids) then raise exception 'A chosen receipt is outside this scope' using errcode = '22023'; end if;
  if p_scope in ('pallet', 'delivery') and exists (select 1 from rcv_receipts r where r.id = any(scope_ids) and r.reversed_at is null and not r.id = any(p_receipts)) then
    raise exception 'This % changed since you reviewed it. Reload and review again.', p_scope using errcode = '40001';
  end if;
  foreach rid in array p_receipts loop
    select * into rc from rcv_receipts where id = rid for update;
    if rc.correction_seq <> p_seqs[array_position(p_receipts, rid)] then raise exception 'A receipt was corrected since you reviewed it. Reload and review again.' using errcode = '40001'; end if;
    v_org := coalesce(v_org, rc.org_id); v_inb := coalesce(v_inb, rc.inbound_id);
    continue when rc.reversed_at is not null;
    befores := befores || jsonb_build_array(jsonb_build_object('receiptId', rc.id, 'lines', coalesce(rc.corrected_lines, rc.lines)));
    select coalesce(jsonb_agg(jsonb_build_object('lineId', x ->> 'lineId', 'good', 0, 'damaged', 0, 'missing', 0)), '[]') into zero_t from jsonb_array_elements(coalesce(rc.corrected_lines, rc.lines)) x;
    res := _rcv_rc_apply(cid, rid, zero_t, false, true, why);
    deltas := deltas || coalesce(res -> 'deltas', '[]');
    update rcv_receipts set reversed_at = now(), reversal_id = cid where id = rid;
    update rcv_discrepancies set status = 'resolved', resolved_at = now(), resolved_by = o, superseded_by = cid, resolution = 'Receipt reversed.'
     where receipt_id = rid and status = 'open';
  end loop;
  select coalesce(array_agg(distinct pallet_id), '{}') into pals from rcv_receipts where id = any(p_receipts);
  select coalesce(array_agg(distinct session_id), '{}') into dels from rcv_receipts where id = any(p_receipts);
  perform set_config('shipbay.rcv_lifecycle', 'on', true);
  update rcv_sessions d set reversed_at = now(), reversal_id = cid, paused_at = coalesce(d.paused_at, now()), paused_note = 'Reversed by a manager'
   where d.id = any(dels) and d.reversed_at is null
     and not exists (select 1 from rcv_receipts r where r.session_id = d.id and r.reversed_at is null);
  perform set_config('shipbay.rcv_lifecycle', 'off', true);
  select string_agg(p.psku || ' at ' || l.code, ', ') into held from wms_pallets p join locations l on l.id = p.location_id where p.id = any(pals);
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, po_number, receipt_ids, pallet_ids, session_ids, before, after, stock_delta, location_note, outcome, actor_id, actor_name)
  values (cid, v_org, p_key, 'unreceive', req, why, v_inb, (select reference from inbound_shipments where id = v_inb), p_receipts, pals, dels, jsonb_build_object('receipts', befores),
    jsonb_build_object('reversed', true), deltas,
    case when held is null then 'Saved floor locations unchanged; missing saved locations do not prove physical removal.' else 'Still physically placed: ' || held || '. Locations kept until a confirmed removal.' end,
    case when held is null then 'applied' else 'pending_physical' end, o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $$;

-- the ledger units still on a pallet, all products
create or replace function public._rcv_pallet_units(p_pallet uuid) returns integer language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(m.qty), 0)::int from inventory_moves m where (m.ref_type = 'wms_pallet' and m.ref_id = p_pallet) or (m.ref_type is distinct from 'wms_pallet' and m.pallet_id = p_pallet);
$$;
-- an unsettled Nexus request for the pallet (Souled: a movement without a final answer)
create or replace function public._rcv_open_nexus(p_pallet uuid) returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from wms_nexus_ops where pallet_id = p_pallet and state in ('pending', 'out_of_sync') and fixes is null);
$$;

-- rcv_void_pallet
create or replace function public.rcv_void_pallet(p_pallet uuid, p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); req jsonb; c rcv_corrections; p wms_pallets; why text; cid uuid := gen_random_uuid(); sp rcv_session_pallets; v_loc text;
begin
  why := _rcv_reason(p_reason);
  req := jsonb_build_object('pallet', p_pallet, 'reason', why);
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  select * into p from wms_pallets where id = p_pallet for update;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  if p.status = 'void' then raise exception '% is already voided', p.psku using errcode = '55000'; end if;
  if _rcv_pallet_units(p.id) <> 0 or exists (select 1 from wms_cartons where pallet_id = p.id and coalesce(units_per_carton, 0) > 0 and p.status not in ('departed', 'off_floor')) then
    raise exception '% still holds received units. Unreceive them or correct the pallet contents first.', p.psku using errcode = '55000';
  end if;
  if _wms_pallet_busy(p.id) then raise exception '% has picks waiting. Finish or cancel them first.', p.psku using errcode = '55000'; end if;
  select * into sp from rcv_session_pallets where pallet_id = p.id;
  if sp.id is not null and sp.counted_at is null and exists (select 1 from rcv_sessions d where d.id = sp.session_id and d.reversed_at is null and d.cancelled_at is null) then
    raise exception '% is part of an open receiving session that still expects it. Unreceive that delivery first.', p.psku using errcode = '55000';
  end if;
  select code into v_loc from locations where id = p.location_id;
  update wms_pallets set status = 'void', voided_at = now(), voided_by = o, void_reason = why where id = p.id;
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, pallet_ids, before, after, location_note, outcome, actor_id, actor_name)
  values (cid, p.org_id, p_key, 'void_pallet', req, why, array[p.id], jsonb_build_object('pallet', p.psku, 'nexusLocation', v_loc), jsonb_build_object('voided', true),
    case when v_loc is null then 'Not placed in Nexus.' else format('Still at %s in Nexus; kept on hold until someone confirms it was removed.', v_loc) end,
    case when v_loc is null then 'applied' else 'pending_physical' end, o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $$;

-- rcv_transfer_contents: move units of one product between two pallets (company stock unchanged; no pallet moves in Nexus)
create or replace function public.rcv_transfer_contents(p_from uuid, p_to uuid, p_item_ref text, p_qty integer, p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); req jsonb; c rcv_corrections; a wms_pallets; b wms_pallets; ref text := upper(btrim(coalesce(p_item_ref, ''))); sku uuid; have int; have_b int;
  ca wms_cartons; cb wms_cartons; why text; cid uuid := gen_random_uuid(); v_seq int;
begin
  why := _rcv_reason(p_reason);
  if p_qty is null or p_qty < 1 or p_from is null or p_to is null or p_from = p_to or ref = '' then raise exception 'Choose two pallets, a product and a quantity' using errcode = '22023'; end if;
  req := jsonb_build_object('from', p_from, 'to', p_to, 'itemRef', ref, 'qty', p_qty, 'reason', why);
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  perform 1 from wms_pallets where id in (p_from, p_to) order by id for update;
  select * into a from wms_pallets where id = p_from; select * into b from wms_pallets where id = p_to;
  if a.id is null or b.id is null then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  if a.org_id <> b.org_id then raise exception 'Units can only move between pallets of the same client' using errcode = '55000'; end if;
  if a.status = 'void' or b.status = 'void' then raise exception 'A voided pallet cannot take part in a correction' using errcode = '55000'; end if;
  if a.status <> 'stored' or b.status <> 'stored' then raise exception 'Both pallets must be put away to move stock between them' using errcode = '55000'; end if;
  select id into sku from skus where org_id = a.org_id and upper(sku) = ref;
  if sku is null then raise exception 'That product is not on this client''s list' using errcode = '22023'; end if;
  have := _rcv_on_pallet(a.id, sku); have_b := _rcv_on_pallet(b.id, sku);
  if _wms_pallet_busy(a.id) then raise exception '% has picking planned from it. Only units not planned for picking can move.', a.psku using errcode = '55000'; end if;
  if have < p_qty then raise exception '% has % of %. Only % can be moved.', a.psku, have, ref, greatest(0, have) using errcode = '55000'; end if;
  if (select count(*) from wms_cartons where pallet_id = a.id and sku_id = sku and open_box_at is null) <> 1 then
    raise exception 'The units of % on % cannot be identified with certainty. Correct that pallet first.', ref, a.psku using errcode = '55000';
  end if;
  select * into ca from wms_cartons where pallet_id = a.id and sku_id = sku and open_box_at is null for update;
  if coalesce(ca.units_per_carton, 0) < p_qty then raise exception '% has % of % on record. Only % can be moved.', a.psku, coalesce(ca.units_per_carton, 0), ref, coalesce(ca.units_per_carton, 0) using errcode = '55000'; end if;
  if ca.units_per_carton = p_qty then delete from wms_cartons where id = ca.id; else update wms_cartons set units_per_carton = units_per_carton - p_qty where id = ca.id; end if;
  select * into cb from wms_cartons where pallet_id = b.id and sku_id = sku and open_box_at is null and cle for update;
  if cb.id is null then
    select coalesce(max(seq), 0) + 1 into v_seq from wms_cartons where pallet_id = b.id;
    insert into wms_cartons (pallet_id, org_id, seq, code, sku_id, item_no, item_name, units_per_carton, fba, cle, scanned_at, scanned_by_name)
    values (b.id, b.org_id, v_seq, 'C' || regexp_replace(b.psku, '\D', '', 'g') || lpad(v_seq::text, 2, '0'), sku, ref, (select name from skus where id = sku), p_qty, false, true, now(), 'correction');
  else update wms_cartons set units_per_carton = units_per_carton + p_qty where id = cb.id; end if;
  perform _wms_post_stock(a.id); perform _wms_post_stock(b.id);
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, pallet_ids, before, after, location_note, outcome, actor_id, actor_name)
  values (cid, a.org_id, p_key, 'transfer', req, why, array[a.id, b.id], jsonb_build_object('itemRef', ref, a.psku, have, b.psku, have_b),
    jsonb_build_object('itemRef', ref, a.psku, have - p_qty, b.psku, have_b + p_qty), 'Company stock unchanged; no pallet moved in Nexus.', 'applied', o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $$;

-- _rcv_cancel_session: an administrator closes a whole guided shipment
create or replace function public._rcv_cancel_session(p_session uuid, p_cid uuid, p_reason text) returns boolean
language plpgsql security definer set search_path to 'public' as $$
declare w rcv_sessions;
begin
  select * into w from rcv_sessions where id = p_session for update;
  if not found then raise exception 'Receiving session not found' using errcode = 'P0002'; end if;
  perform 1 from rcv_session_pallets where session_id = w.id order by position for update;
  if w.cancelled_at is not null then return false; end if;
  perform set_config('shipbay.rcv_lifecycle', 'on', true);
  update rcv_sessions set cancelled_at = now(), cancel_correction_id = p_cid, cancel_reason = left(p_reason, 500), paused_at = coalesce(paused_at, now()), paused_note = 'Cancelled by an administrator' where id = w.id;
  return true;
end $$;
create or replace function public._rcv_unfinished(p_session uuid) returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from rcv_sessions w where w.id = p_session and w.cancelled_at is null and w.reversed_at is null and not exists (select 1 from rcv_signatures g where g.session_id = w.id));
$$;

-- rcv_cancel_session_pallet: take an uncounted pallet out of a guided shipment
create or replace function public.rcv_cancel_session_pallet(p_pallet uuid, p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); req jsonb; c rcv_corrections; why text; cid uuid := gen_random_uuid(); sp rcv_session_pallets; d rcv_sessions; p wms_pallets; remaining int; v_loc text; snap jsonb; closed boolean := false;
begin
  why := _rcv_reason(p_reason);
  req := jsonb_build_object('pallet', p_pallet, 'reason', why, 'action', 'cancel_session_pallet');
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  select * into sp from rcv_session_pallets where pallet_id = p_pallet;
  if not found then raise exception 'This pallet is not part of a receiving session' using errcode = 'P0002'; end if;
  select * into d from rcv_sessions where id = sp.session_id for update;
  select * into sp from rcv_session_pallets where id = sp.id for update;
  select * into p from wms_pallets where id = p_pallet for update;
  if sp.counted_at is not null or sp.receipt_id is not null then raise exception '% is already counted. Use Unreceive instead.', p.psku using errcode = '55000'; end if;
  if d.reversed_at is not null then raise exception 'This shipment was already reversed' using errcode = '55000'; end if;
  if exists (select 1 from rcv_signatures g where g.session_id = d.id) then raise exception 'This shipment is signed; it cannot change' using errcode = '55000'; end if;
  if _rcv_pallet_units(p.id) <> 0 or exists (select 1 from wms_cartons where pallet_id = p.id) then raise exception '% holds units. Move them first.', p.psku using errcode = '55000'; end if;
  if exists (select 1 from rcv_photos where session_pallet_id = sp.id) then
    raise exception '% has photos linked to it. Its evidence is kept, so it cannot be cancelled here.', p.psku using errcode = '55000';
  end if;
  if _rcv_open_nexus(p.id) then raise exception 'A Nexus request for % has no final answer yet. Wait until it is settled.', p.psku using errcode = '55000'; end if;
  select count(*) into remaining from rcv_session_pallets where session_id = d.id and id <> sp.id;
  select code into v_loc from locations where id = p.location_id;
  snap := to_jsonb(sp);
  -- the pallet record is never deleted in ShipBay (its id may already be on a printed label): it is voided and kept
  perform set_config('shipbay.rcv_lifecycle', 'on', true);
  update wms_pallets set status = 'void', voided_at = now(), voided_by = o, void_reason = why where id = p.id;
  if remaining = 0 then
    update rcv_sessions set reversed_at = now(), reversal_id = cid, paused_at = coalesce(paused_at, now()), paused_note = 'Cancelled by a manager' where id = d.id; closed := true;
  end if;
  perform set_config('shipbay.rcv_lifecycle', 'off', true);
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, pallet_ids, session_ids, before, after, location_note, outcome, actor_id, actor_name)
  values (cid, d.org_id, p_key, 'cancel_session_pallet', req, why, d.inbound_id, array[p.id], array[d.id], jsonb_build_object('pallet', p.psku, 'nexusLocation', v_loc, 'sessionPallet', snap),
    jsonb_build_object('deleted', false, 'voided', true, 'shipmentClosed', closed, 'palletsLeft', remaining),
    case when v_loc is not null then format('Still at %s in Nexus; kept on hold until a confirmed removal.', v_loc) else 'Not placed; voided and kept for the record.' end,
    case when v_loc is not null then 'pending_physical' else 'applied' end, o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $$;

-- _rc_nexus_gate: the bridge's fresh Nexus answer must match ShipBay's record before anything is deleted
create or replace function public._rcv_nexus_gate(p_pallet uuid, p_nexus jsonb) returns text
language plpgsql stable security definer set search_path to 'public' as $$
declare p wms_pallets; v_loc text; cur text;
begin
  select * into p from wms_pallets where id = p_pallet;
  if not found then return null; end if;
  if p_nexus is null or jsonb_typeof(p_nexus) <> 'object' or not (p_nexus ? 'current') then
    raise exception 'Cannot Delete — the warehouse floor (Nexus) could not be checked. Nothing was changed; try again shortly.' using errcode = '55000';
  end if;
  cur := p_nexus ->> 'current'; select code into v_loc from locations where id = p.location_id;
  if p.status <> 'void' and cur is distinct from v_loc then
    raise exception 'Cannot Delete — Nexus shows this pallet at % but ShipBay has %. Refresh the warehouse map and settle its location first.', coalesce(cur, 'no position'), coalesce(v_loc, 'no position') using errcode = '55000';
  end if;
  return cur;
end $$;

-- _rc_pallet_version: what the person saw when they opened Delete
create or replace function public._rcv_pallet_version(p_pallet uuid) returns text language sql stable security definer set search_path to 'public' as $$
  select md5(coalesce((select jsonb_build_array(p.status, p.location_id, p.held, p.voided_at)::text from wms_pallets p where p.id = p_pallet), '')
    || coalesce((select jsonb_agg(jsonb_build_array(c.id, c.sku_id, c.units_per_carton, c.open_box_at) order by c.id)::text from wms_cartons c where c.pallet_id = p_pallet), '')
    || _rcv_pallet_units(p_pallet)::text
    || coalesce((select jsonb_agg(jsonb_build_array(r.id, r.correction_seq, r.reversed_at) order by r.id)::text from rcv_receipts r where r.pallet_id = p_pallet), '')
    || coalesce((select jsonb_build_array(sp.counted_at, sp.label_ack_at, d.cancelled_at, d.reversed_at, d.paused_at)::text from rcv_session_pallets sp join rcv_sessions d on d.id = sp.session_id where sp.pallet_id = p_pallet), ''));
$$;

-- _rc_delete_pallet (+ v1): the effective two-click delete
create or replace function public._rcv_delete_pallet(p_pallet uuid, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); p wms_pallets; sp rcv_session_pallets; c rcv_corrections; cid uuid := gen_random_uuid(); scid uuid := gen_random_uuid();
  why text := 'Pallet deleted — physically gone from the warehouse'; req jsonb := jsonb_build_object('pallet', p_pallet, 'action', 'delete_pallet');
  rid uuid; rc rcv_receipts; zero_t jsonb; res jsonb; deltas jsonb := '[]'; befores jsonb := '[]'; rids uuid[]; dels uuid[]; leftover int; hold boolean; items jsonb; pos text[];
  reversed int := 0; v_loc text; unfinished boolean := false; others jsonb;
begin
  select * into c from rcv_corrections where client_key in (p_key, p_key || ':c') limit 1;
  if c.id is not null then
    return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true, 'unitsReversed', 0,
      'state', case when exists (select 1 from wms_pallets q where q.id = p_pallet and q.status = 'void' and q.location_id is not null) then 'release_pending' else 'deleted' end);
  end if;
  c := _rcv_rc_begin(p_key, req);
  select * into p from wms_pallets where id = p_pallet for update;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  select code into v_loc from locations where id = p.location_id;
  if p.status = 'void' then
    if v_loc is not null then return jsonb_build_object('duplicate', true, 'state', 'release_pending', 'pallet', p.psku, 'nexusLocation', v_loc); end if;
    raise exception '% was already deleted.', p.psku using errcode = '55000';
  end if;
  if p.status in ('departed', 'off_floor') then raise exception 'Cannot Delete — % already left the shared floor. Its stock follows its own records.', p.psku using errcode = '55000'; end if;
  if _wms_pallet_busy(p.id) then raise exception 'Cannot Delete — this pallet has picks waiting for an active order.' using errcode = '55000'; end if;
  if _rcv_open_nexus(p.id) then raise exception 'Cannot Delete — a Nexus movement for this pallet has no final answer yet. Settle it on the warehouse map first.' using errcode = '55000'; end if;
  select * into sp from rcv_session_pallets where pallet_id = p.id;
  -- an unfinished guided shipment is closed by the administrator's delete; its surviving pallets stay for reconciliation
  if sp.id is not null and _rcv_unfinished(sp.session_id) then
    unfinished := _rcv_cancel_session(sp.session_id, scid, format('%s deleted by an administrator', p.psku));
  end if;
  perform set_config('shipbay.rcv_lifecycle', 'on', true);
  select coalesce(jsonb_agg(jsonb_build_object('itemRef', s.sku, 'quantity', _rcv_on_pallet(p.id, s.id)) order by s.sku), '[]') into items
    from skus s where s.id in (select sku_id from wms_cartons where pallet_id = p.id union select sku_id from inventory_moves where ref_type = 'wms_pallet' and ref_id = p.id);
  select coalesce(array_agg(r.id order by r.id), '{}') into rids from rcv_receipts r where r.pallet_id = p.id and r.reversed_at is null;
  foreach rid in array rids loop
    select * into rc from rcv_receipts where id = rid for update;
    befores := befores || jsonb_build_array(jsonb_build_object('receiptId', rc.id, 'seq', rc.correction_seq, 'lines', coalesce(rc.corrected_lines, rc.lines)));
    pos := array_append(pos, (select reference from inbound_shipments where id = rc.inbound_id));
    select coalesce(jsonb_agg(jsonb_build_object('lineId', x ->> 'lineId', 'good', 0, 'damaged', 0, 'missing', 0)), '[]') into zero_t from jsonb_array_elements(coalesce(rc.corrected_lines, rc.lines)) x;
    begin
      res := _rcv_rc_apply(cid, rid, zero_t, false, true, why);
    exception when sqlstate '55000' then
      raise exception 'Cannot Delete — %', sqlerrm using errcode = '55000';
    end;
    deltas := deltas || coalesce(res -> 'deltas', '[]');
    reversed := reversed - coalesce((res ->> 'stockDelta')::int, 0);
    update rcv_receipts set reversed_at = now(), reversal_id = cid where id = rid;
    update rcv_discrepancies set status = 'resolved', resolved_at = now(), resolved_by = o, superseded_by = cid, resolution = 'Pallet deleted.' where receipt_id = rid and status = 'open';
  end loop;
  leftover := _rcv_pallet_units(p.id);
  if leftover <> 0 or exists (select 1 from wms_cartons where pallet_id = p.id and coalesce(units_per_carton, 0) > 0 and p.status = 'stored') then
    raise exception 'Cannot Delete — % units on this pallet are not linked to a receipt on record. Review Stock Attribution.', greatest(leftover, 1) using errcode = '55000';
  end if;
  select coalesce(array_agg(distinct session_id), '{}') into dels from rcv_receipts where id = any(rids);
  update rcv_sessions d set reversed_at = now(), reversal_id = cid, paused_at = coalesce(d.paused_at, now()), paused_note = 'Reversed by a manager'
   where d.id = any(dels) and d.reversed_at is null and not exists (select 1 from rcv_receipts r where r.session_id = d.id and r.reversed_at is null);
  hold := v_loc is not null;
  update wms_pallets set status = 'void', voided_at = now(), voided_by = o, void_reason = why where id = p.id;
  if unfinished then
    select coalesce(jsonb_agg(q.psku order by s2.position), '[]') into others from rcv_session_pallets s2 join wms_pallets q on q.id = s2.pallet_id
     where s2.session_id = sp.session_id and s2.pallet_id <> p.id and q.status <> 'void';
    insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, pallet_ids, session_ids, before, after, location_note, outcome, actor_id, actor_name)
    select scid, w.org_id, left(p_key, 110) || ':session', 'cancel_session', jsonb_build_object('delivery', w.id, 'pallet', p.id, 'action', 'cancel_session'), w.cancel_reason, w.inbound_id,
      array[p.id], array[w.id], jsonb_build_object('pallet', p.psku, 'survivingPallets', others), jsonb_build_object('cancelled', true, 'survivingPallets', others),
      'Surviving pallets stay recorded for reconciliation.', 'applied', o, (select coalesce(full_name, email) from profiles where id = o)
    from rcv_sessions w where w.id = sp.session_id;
  end if;
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, po_number, receipt_ids, pallet_ids, session_ids, before, after, stock_delta, location_note, outcome, actor_id, actor_name)
  values (cid, p.org_id, p_key, 'delete_pallet', req, why, rc.inbound_id, array_to_string(pos, ', '), rids, array[p.id], dels,
    jsonb_build_object('pallet', p.psku, 'nexusLocation', v_loc, 'items', items, 'receipts', befores), jsonb_build_object('deleted', false, 'voided', true, 'unitsReversed', reversed), deltas,
    case when hold then format('Location release pending: %s', v_loc) else 'Not placed in Nexus.' end, case when hold then 'pending_physical' else 'applied' end,
    o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  perform set_config('shipbay.rcv_lifecycle', 'off', true);
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false, 'state', case when hold then 'release_pending' else 'deleted' end, 'unitsReversed', reversed,
    'pallet', p.psku, 'nexusLocation', v_loc) || case when unfinished then jsonb_build_object('sessionCancelled', true, 'survivingPallets', others) else '{}'::jsonb end;
end $$;

-- the two clicks: Delete Pallet (preview, with the fresh Nexus answer) → Confirm Delete (same version, same Nexus answer)
create or replace function public.rcv_delete_pallet_preview_trusted(p_actor uuid, p_pallet uuid, p_nexus jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare p wms_pallets; sim jsonb; blocker text; ver text; v_loc text; cur text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform _rcv_admin();
  select * into p from wms_pallets where id = p_pallet;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  select code into v_loc from locations where id = p.location_id;
  begin
    cur := _rcv_nexus_gate(p.id, p_nexus);
    sim := _rcv_delete_pallet(p.id, 'preview:' || gen_random_uuid());
    raise exception using errcode = 'P0099', message = sim::text;
  exception
    when sqlstate 'P0099' then sim := sqlerrm::jsonb;
    when sqlstate '55000' or sqlstate '40001' or sqlstate '23505' or sqlstate '22023' then blocker := sqlerrm; sim := null;
  end;
  ver := _rcv_pallet_version(p.id) || ':' || coalesce(p_nexus ->> 'current', '-');
  return jsonb_build_object('palletId', p.id, 'code', p.psku, 'location', v_loc, 'units', _rcv_pallet_units(p.id),
    'unitsReversed', coalesce((sim ->> 'unitsReversed')::int, 0),
    'pos', (select coalesce(jsonb_agg(distinct b.reference), '[]') from rcv_receipts r join inbound_shipments b on b.id = r.inbound_id where r.pallet_id = p.id and r.reversed_at is null),
    'releaseNeeded', v_loc is not null, 'alreadyPending', p.status = 'void' and v_loc is not null,
    'blocker', case when blocker is null then null when blocker like 'Cannot Delete%' then blocker else 'Cannot Delete — ' || blocker end, 'version', ver);
end $$;

create or replace function public.rcv_delete_pallet_trusted(p_actor uuid, p_pallet uuid, p_version text, p_key text, p_nexus jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare cur text; prior uuid;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform _rcv_admin();
  if p_key is null or length(p_key) not between 8 and 120 then raise exception 'Missing request key' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('rcv-rc:' || p_key, 0));
  perform 1 from wms_pallets where id = p_pallet for update;
  select id into prior from rcv_corrections where client_key in (p_key, p_key || ':c') limit 1;
  if prior is null then
    cur := _rcv_nexus_gate(p_pallet, p_nexus);
    if p_version is null or p_version is distinct from _rcv_pallet_version(p_pallet) || ':' || coalesce(cur, '-') then
      raise exception 'This pallet or its floor location changed since you opened Delete. Review it again.' using errcode = '40001';
    end if;
  end if;
  return _rcv_delete_pallet(p_pallet, p_key);
end $$;

create or replace function public.rcv_delete_pallet_status(p_pallet uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare p wms_pallets; v_loc text;
begin
  perform _rcv_admin();
  select * into p from wms_pallets where id = p_pallet;
  if not found then return jsonb_build_object('state', 'gone'); end if;
  select code into v_loc from locations where id = p.location_id;
  return jsonb_build_object('state', case when p.status <> 'void' then 'active' when v_loc is not null then 'release_pending' else 'deleted' end, 'code', p.psku, 'nexusLocation', v_loc, 'isDemo', false);
end $$;

-- rcv_confirm_release: the hold ends only after Nexus confirmed the release (ShipBay cleared the position on that answer)
create or replace function public.rcv_confirm_release(p_pallet uuid, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); req jsonb := jsonb_build_object('pallet', p_pallet); c rcv_corrections; p wms_pallets; op wms_nexus_ops; cid uuid := gen_random_uuid();
begin
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true); end if;
  select * into p from wms_pallets where id = p_pallet for update;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  if p.status <> 'void' or not exists (select 1 from rcv_corrections where p.id = any(pallet_ids) and outcome = 'pending_physical') then
    raise exception 'This pallet is not waiting for a removal' using errcode = '55000';
  end if;
  select * into op from wms_nexus_ops where pallet_id = p.id order by created_at desc limit 1;
  if p.location_id is not null or op.kind is distinct from 'release' or op.state is distinct from 'done' then
    raise exception 'Nexus has not confirmed the release yet. The position stays occupied.' using errcode = '55000';
  end if;
  update rcv_corrections rc2 set outcome = 'resolved' where p.id = any(rc2.pallet_ids) and rc2.outcome = 'pending_physical'
    and not exists (select 1 from wms_pallets q where q.id = any(rc2.pallet_ids) and q.id <> p.id and q.location_id is not null);
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, pallet_ids, before, after, location_note, outcome, actor_id, actor_name)
  values (cid, p.org_id, p_key, 'release_confirmed', req, 'Pallet physically removed', array[p.id], jsonb_build_object('physical', 'hold', 'nexusLocation', op.from_code),
    jsonb_build_object('physical', 'removed'), 'Release applied in Nexus.', 'resolved', o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false);
end $$;

-- the pallets waiting for a confirmed release (Souled: rcv_pending_deletes_trusted)
create or replace function public.rcv_pending_deletes() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('palletId', p.id, 'code', p.psku, 'nexusLocation', l.code,
      'state', case when l.code is null then 'release_confirmable' else 'release_pending' end) order by p.psku), '[]')
    from wms_pallets p left join locations l on l.id = p.location_id
    where p.status = 'void' and exists (select 1 from rcv_corrections c where p.id = any(c.pallet_ids) and c.outcome = 'pending_physical'));
end $$;

-- shipments
create or replace function public._rcv_shipment_summary(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare w rcv_sessions; rids uuid[];
begin
  select * into w from rcv_sessions where id = p_session;
  if not found then raise exception 'Receiving shipment not found' using errcode = 'P0002'; end if;
  select coalesce(array_agg(distinct r.id), '{}') into rids from rcv_receipts r where r.session_id = w.id and r.reversed_at is null;
  return jsonb_build_object('deliveryId', w.id, 'isDemo', false, 'poId', w.inbound_id, 'poNumber', (select reference from inbound_shipments where id = w.inbound_id),
    'client', (select name from orgs where id = w.org_id), 'poExists', true, 'poArchived', false, 'parcelId', w.parcel_id, 'deliveredAt', w.delivered_at,
    'signed', exists (select 1 from rcv_signatures g where g.session_id = w.id), 'cancelled', w.cancelled_at is not null or w.reversed_at is not null, 'closesActive', _rcv_unfinished(w.id),
    'pallets', coalesce((select jsonb_agg(jsonb_build_object('palletId', p.id, 'code', p.psku, 'location', l.code, 'units', _rcv_pallet_units(p.id), 'counted', sp.counted_at is not null,
        'voided', p.status = 'void', 'physical', case when p.status = 'void' and p.location_id is not null then 'hold' when p.status = 'void' then 'removed' else p.status end) order by sp.position)
      from rcv_session_pallets sp join wms_pallets p on p.id = sp.pallet_id left join locations l on l.id = p.location_id where sp.session_id = w.id), '[]'),
    'acceptedUnits', coalesce((select sum(coalesce((x ->> 'good')::int, 0)) from rcv_receipts r, jsonb_array_elements(coalesce(r.corrected_lines, r.lines)) x where r.id = any(rids)), 0),
    'receiptIds', to_jsonb(rids));
end $$;
create or replace function public._rcv_shipment_version(p_session uuid, p_nexus jsonb) returns text language sql stable security definer set search_path to 'public' as $$
  select md5(_rcv_shipment_summary(p_session)::text || coalesce((select string_agg(_rcv_pallet_version(sp.pallet_id), ',' order by sp.position) from rcv_session_pallets sp where sp.session_id = p_session), ''))
    || ':' || coalesce(md5(p_nexus::text), '-');
$$;

create or replace function public._rcv_delete_shipment_core(p_session uuid, p_nexus jsonb, p_cid uuid) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare w rcv_sessions; sp record; p wms_pallets; rc rcv_receipts; rid uuid; rids uuid[]; all_r uuid[] := '{}'; zero_t jsonb; res jsonb; deltas jsonb := '[]'; reversed int := 0;
  hold boolean; holds int := 0; out_p jsonb := '[]'; pids uuid[] := '{}'; why text := 'Shipment deleted — every pallet physically gone from the warehouse'; v_loc text; o uuid := auth.uid();
begin
  select * into w from rcv_sessions where id = p_session;
  if not found then raise exception 'Receiving shipment not found' using errcode = 'P0002'; end if;
  perform _rcv_cancel_session(w.id, p_cid, 'Shipment deleted by an administrator');
  perform set_config('shipbay.rcv_lifecycle', 'on', true);
  for sp in select s.* from rcv_session_pallets s where s.session_id = w.id order by s.position loop
    select * into p from wms_pallets where id = sp.pallet_id for update;
    select code into v_loc from locations where id = p.location_id;
    pids := pids || p.id;
    if p.status = 'void' then
      out_p := out_p || jsonb_build_array(jsonb_build_object('palletId', p.id, 'code', p.psku, 'already', true, 'hold', v_loc is not null, 'location', v_loc));
      if v_loc is not null then holds := holds + 1; end if;
      continue;
    end if;
    begin
      perform _rcv_nexus_gate(p.id, case when p_nexus is null or not (p_nexus ? p.id::text) then null else jsonb_build_object('current', p_nexus -> p.id::text) end);
    exception when sqlstate '55000' then
      raise exception 'Cannot Delete Shipment — %: %', p.psku, regexp_replace(sqlerrm, '^Cannot Delete — ', '') using errcode = '55000';
    end;
    if _wms_pallet_busy(p.id) then raise exception 'Cannot Delete Shipment — % has picks waiting for an active order.', p.psku using errcode = '55000'; end if;
    if _rcv_open_nexus(p.id) then raise exception 'Cannot Delete Shipment — a Nexus movement for % has no final answer yet. Settle it on the warehouse map first.', p.psku using errcode = '55000'; end if;
    if p.status in ('departed', 'off_floor') then raise exception 'Cannot Delete Shipment — % already left the shared floor.', p.psku using errcode = '55000'; end if;
    select coalesce(array_agg(distinct r.id order by r.id), '{}') into rids from rcv_receipts r where r.pallet_id = p.id and r.reversed_at is null;
    foreach rid in array rids loop
      select * into rc from rcv_receipts where id = rid for update;
      select coalesce(jsonb_agg(jsonb_build_object('lineId', x ->> 'lineId', 'good', 0, 'damaged', 0, 'missing', 0)), '[]') into zero_t from jsonb_array_elements(coalesce(rc.corrected_lines, rc.lines)) x;
      begin
        res := _rcv_rc_apply(p_cid, rid, zero_t, false, true, why);
      exception when sqlstate '55000' then
        raise exception 'Cannot Delete Shipment — %: %', p.psku, regexp_replace(sqlerrm, '^Cannot Delete — ', '') using errcode = '55000';
      end;
      deltas := deltas || coalesce(res -> 'deltas', '[]');
      reversed := reversed - coalesce((res ->> 'stockDelta')::int, 0);
      update rcv_receipts set reversed_at = now(), reversal_id = p_cid where id = rid;
      update rcv_discrepancies set status = 'resolved', resolved_at = now(), resolved_by = o, superseded_by = p_cid, resolution = 'Shipment deleted.' where receipt_id = rid and status = 'open';
      all_r := all_r || rid;
    end loop;
    if _rcv_pallet_units(p.id) <> 0 then
      raise exception 'Cannot Delete Shipment — % units on % are not linked to a receipt on record. Review Stock Attribution.', _rcv_pallet_units(p.id), p.psku using errcode = '55000';
    end if;
    hold := v_loc is not null; if hold then holds := holds + 1; end if;
    update wms_pallets set status = 'void', voided_at = now(), voided_by = o, void_reason = why where id = p.id;
    out_p := out_p || jsonb_build_array(jsonb_build_object('palletId', p.id, 'code', p.psku, 'already', false, 'hold', hold, 'location', v_loc));
  end loop;
  update rcv_discrepancies set status = 'resolved', resolved_at = now(), resolved_by = o, superseded_by = p_cid, resolution = 'Shipment deleted.' where session_id = w.id and status = 'open';
  update rcv_sessions set reversed_at = coalesce(reversed_at, now()), reversal_id = coalesce(reversal_id, p_cid) where id = w.id;
  perform set_config('shipbay.rcv_lifecycle', 'off', true);
  return jsonb_build_object('pallets', out_p, 'palletIds', to_jsonb(pids), 'receiptIds', to_jsonb(all_r), 'deliveryIds', to_jsonb(array[w.id]),
    'unitsReversed', reversed, 'deltas', deltas, 'holds', holds, 'poId', w.inbound_id, 'orgId', w.org_id);
end $$;

create or replace function public.rcv_delete_shipment_preview_trusted(p_actor uuid, p_session uuid, p_nexus jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare s jsonb; sim jsonb; blocker text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform _rcv_admin();
  s := _rcv_shipment_summary(p_session);
  begin
    sim := _rcv_delete_shipment_core(p_session, p_nexus, gen_random_uuid());
    raise exception using errcode = 'P0098', message = sim::text;
  exception
    when sqlstate 'P0098' then sim := sqlerrm::jsonb;
    when sqlstate '55000' or sqlstate '40001' or sqlstate '23505' or sqlstate '22023' or sqlstate 'P0002' then blocker := sqlerrm; sim := null;
  end;
  if blocker is null and (s ->> 'cancelled')::boolean and not exists (select 1 from jsonb_array_elements(s -> 'pallets') x where not (x ->> 'voided')::boolean) then
    blocker := 'This shipment was already deleted.';
  end if;
  return s || jsonb_build_object('unitsReversed', coalesce((sim ->> 'unitsReversed')::int, 0), 'releaseNeeded', coalesce((sim ->> 'holds')::int, 0) > 0,
    'blocker', blocker, 'version', _rcv_shipment_version(p_session, p_nexus));
end $$;

create or replace function public.rcv_delete_shipment_trusted(p_actor uuid, p_session uuid, p_version text, p_key text, p_nexus jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid; c rcv_corrections; cid uuid := gen_random_uuid(); req jsonb; s jsonb; r jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  o := _rcv_admin();
  if p_key is null or p_key !~ '^del-[0-9a-f-]{36}$' then raise exception 'Missing request key' using errcode = '22023'; end if;
  req := jsonb_build_object('delivery', p_session, 'action', 'delete_shipment');
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then
    return jsonb_build_object('correction', to_jsonb(c), 'duplicate', true, 'palletIds', to_jsonb(c.pallet_ids),
      'state', case when exists (select 1 from wms_pallets q where q.id = any(c.pallet_ids) and q.status = 'void' and q.location_id is not null) then 'release_pending' else 'deleted' end);
  end if;
  perform 1 from rcv_sessions where id = p_session for update;
  if _rcv_shipment_version(p_session, p_nexus) is distinct from p_version then
    raise exception 'This shipment or a pallet location changed since you opened Delete. Review it again.' using errcode = '40001';
  end if;
  s := _rcv_shipment_summary(p_session);
  if (s ->> 'cancelled')::boolean and not exists (select 1 from jsonb_array_elements(s -> 'pallets') x where not (x ->> 'voided')::boolean) then
    raise exception 'This shipment was already deleted.' using errcode = '55000';
  end if;
  r := _rcv_delete_shipment_core(p_session, p_nexus, cid);
  insert into rcv_corrections (id, org_id, client_key, kind, request, reason, inbound_id, po_number, receipt_ids, pallet_ids, session_ids, before, after, stock_delta, location_note, outcome, actor_id, actor_name)
  values (cid, (r ->> 'orgId')::uuid, p_key, 'delete_shipment', req, 'Shipment deleted — every pallet physically gone (confirmed by the owner)', (r ->> 'poId')::uuid, s ->> 'poNumber',
    array(select jsonb_array_elements_text(r -> 'receiptIds')::uuid), array(select jsonb_array_elements_text(r -> 'palletIds')::uuid), array(select jsonb_array_elements_text(r -> 'deliveryIds')::uuid),
    jsonb_build_object('shipment', s ->> 'deliveryId', 'poNumber', s ->> 'poNumber', 'signed', s -> 'signed', 'pallets', s -> 'pallets', 'acceptedUnits', s -> 'acceptedUnits', 'physicalConfirmation', true),
    jsonb_build_object('cancelled', true, 'unitsReversed', r -> 'unitsReversed', 'pallets', r -> 'pallets'), r -> 'deltas',
    case when (r ->> 'holds')::int > 0 then format('Location release pending for %s pallet(s).', r ->> 'holds') else 'No floor location to release.' end,
    case when (r ->> 'holds')::int > 0 then 'pending_physical' else 'applied' end, o, (select coalesce(full_name, email) from profiles where id = o))
  returning * into c;
  return jsonb_build_object('correction', to_jsonb(c), 'duplicate', false, 'palletIds', r -> 'palletIds', 'unitsReversed', r -> 'unitsReversed',
    'state', case when (r ->> 'holds')::int > 0 then 'release_pending' else 'deleted' end);
end $$;

create or replace function public.rcv_shipments() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform _rcv_admin();
  return (select coalesce(jsonb_agg(x order by x ->> 'deliveredAt' desc), '[]') from (
    select jsonb_build_object('id', w.id, 'poId', w.inbound_id, 'poNumber', b.reference, 'client', o.name, 'poExists', true, 'poArchived', false, 'parcelId', w.parcel_id, 'deliveredAt', w.delivered_at,
      'status', case when w.cancelled_at is not null or w.reversed_at is not null then 'cancelled' when exists (select 1 from rcv_signatures g where g.session_id = w.id) then 'signed'
                     when w.paused_at is not null then 'paused' else 'open' end,
      'cancelReason', coalesce(w.cancel_reason, case when w.reversed_at is not null then w.paused_note end),
      'pallets', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'code', p.psku, 'voided', p.status = 'void',
                  'physical', case when p.status = 'void' and p.location_id is not null then 'hold' when p.status = 'void' then 'removed' else p.status end) order by sp.position)
                from rcv_session_pallets sp join wms_pallets p on p.id = sp.pallet_id where sp.session_id = w.id), '[]')) x
    from rcv_sessions w join inbound_shipments b on b.id = w.inbound_id join orgs o on o.id = w.org_id
    order by w.delivered_at desc limit 200) q);
end $$;

-- stock attribution: the evidence for what stands on a pallet (receipts, booking link, ledger); the admin's check is recorded
create or replace function public.rcv_pallet_attribution(p_pallet uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare p wms_pallets; units int; linked int;
begin
  perform _rcv_admin();
  select * into p from wms_pallets where id = p_pallet;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  units := _rcv_pallet_units(p.id);
  select coalesce(sum(coalesce((x ->> 'good')::int, 0)), 0) into linked from rcv_receipts r, jsonb_array_elements(coalesce(r.corrected_lines, r.lines)) x where r.pallet_id = p.id and r.reversed_at is null;
  return jsonb_build_object('palletId', p.id, 'code', p.psku, 'client', (select name from orgs where id = p.org_id), 'status', p.status,
    'location', (select code from locations where id = p.location_id), 'units', units, 'linkedUnits', linked, 'unlinkedUnits', greatest(units - linked, 0),
    'receipts', (select coalesce(jsonb_agg(jsonb_build_object('receiptId', r.id, 'poId', r.inbound_id, 'poNumber', b.reference, 'receiptDate', r.receipt_date, 'reversed', r.reversed_at is not null,
                   'corrected', r.corrected_lines is not null, 'poExists', true, 'lines', coalesce(r.corrected_lines, r.lines))), '[]')
                 from rcv_receipts r join inbound_shipments b on b.id = r.inbound_id where r.pallet_id = p.id),
    'booking', (select jsonb_build_object('id', b.id, 'reference', b.reference, 'receivedBy', k.received_by_name, 'receivedAt', k.created_at, 'mode', k.mode, 'request', k.batch_key)
                from inbound_shipments b left join wms_receipt_links k on k.inbound_id = b.id and k.batch_key = p.batch_key where b.id = p.inbound_id),
    'createdSource', p.created_source, 'createdReason', p.created_reason,
    'ledger', (select coalesce(jsonb_agg(jsonb_build_object('at', m.created_at, 'sku', s.sku, 'qty', m.qty, 'reason', m.reason, 'location', l.code, 'note', m.note) order by m.created_at), '[]')
               from inventory_moves m left join skus s on s.id = m.sku_id left join locations l on l.id = m.location_id
               where (m.ref_type = 'wms_pallet' and m.ref_id = p.id) or (m.ref_type is distinct from 'wms_pallet' and m.pallet_id = p.id)),
    'blocker', case when units > linked then format('%s units on this pallet are not linked to a receipt on record. They stay protected: delete and corrections that would need a receipt are refused.', units - linked) end,
    'events', '[]'::jsonb);
end $$;

create or replace function public.rcv_attribution_review(p_pallet uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare a jsonb;
begin
  a := rcv_pallet_attribution(p_pallet);
  -- Souled proposes links that its records prove (receipt ↔ pallet, lot ↔ receipt). ShipBay keeps no lot records and guided receipts
  -- are always tied to their pallet, so there is nothing that can be proven and linked: the review reports, it never invents a link.
  return a || jsonb_build_object('proposals', '[]'::jsonb, 'reconstructable', 0, 'version', md5((a - 'events')::text),
    'history', (select coalesce(jsonb_agg(jsonb_build_object('at', c.created_at, 'reason', c.reason, 'actor', c.actor_name, 'after', c.after) order by c.created_at desc), '[]')
                from rcv_corrections c where c.kind = 'attribution' and p_pallet = any(c.pallet_ids)));
end $$;

create or replace function public.rcv_attribution_reconcile(p_pallet uuid, p_version text, p_key text, p_reason text, p_counted integer default null, p_physical boolean default false) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o uuid := _rcv_admin(); c rcv_corrections; p wms_pallets; rv jsonb; req jsonb; res jsonb;
begin
  req := jsonb_build_object('pallet', p_pallet, 'version', p_version, 'reason', btrim(coalesce(p_reason, '')), 'counted', p_counted, 'physical', p_physical);
  c := _rcv_rc_begin(p_key, req);
  if c.id is not null then return c.after || '{"replay":true}'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Describe what you checked (at least 3 characters).' using errcode = '22023'; end if;
  if p_counted is not null and (p_counted < 0 or not p_physical) then raise exception 'A physical count needs a non-negative number and confirmation that you counted the pallet.' using errcode = '22023'; end if;
  select * into p from wms_pallets where id = p_pallet for update;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  rv := rcv_attribution_review(p_pallet);
  if rv ->> 'version' is distinct from p_version then return jsonb_build_object('state', 'changed', 'message', 'This pallet changed since you opened the review. Check it again.'); end if;
  res := jsonb_build_object('state', 'recorded', 'linkedPallets', 0, 'linkedBatches', 0, 'counted', p_counted, 'ready', rv ->> 'blocker' is null, 'stillBlocked', rv ->> 'blocker',
    'message', 'Nothing could be linked from records. ' || case when rv ->> 'blocker' is null then 'This pallet is ready for the deletion preview.' else 'Your check was saved to the audit log; deletion stays blocked.' end);
  insert into rcv_corrections (org_id, client_key, kind, request, reason, receipt_ids, pallet_ids, before, after, stock_delta, outcome, actor_id, actor_name)
  values (p.org_id, p_key, 'attribution', req, btrim(p_reason), '{}', array[p.id], rv - 'events', res, '[]'::jsonb, 'applied', o, (select coalesce(full_name, email) from profiles where id = o));
  return res;
end $$;

do $g$ declare f text; begin
  foreach f in array array['public.rcv_scope_overview(text,text)', 'public.rcv_po_lines(uuid)', 'public.rcv_unreceive(text,text,uuid[],integer[],text,text)',
    'public.rcv_void_pallet(uuid,text,text)', 'public.rcv_transfer_contents(uuid,uuid,text,integer,text,text)', 'public.rcv_cancel_session_pallet(uuid,text,text)',
    'public.rcv_delete_pallet_status(uuid)', 'public.rcv_confirm_release(uuid,text)', 'public.rcv_pending_deletes()', 'public.rcv_shipments()',
    'public.rcv_pallet_attribution(uuid)', 'public.rcv_attribution_review(uuid)', 'public.rcv_attribution_reconcile(uuid,text,text,text,integer,boolean)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['public.rcv_delete_pallet_preview_trusted(uuid,uuid,jsonb)', 'public.rcv_delete_pallet_trusted(uuid,uuid,text,text,jsonb)',
    'public.rcv_delete_shipment_preview_trusted(uuid,uuid,jsonb)', 'public.rcv_delete_shipment_trusted(uuid,uuid,text,text,jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array['public._rcv_scope(text,text)', 'public._rcv_pallet_units(uuid)', 'public._rcv_open_nexus(uuid)', 'public._rcv_cancel_session(uuid,uuid,text)', 'public._rcv_unfinished(uuid)',
    'public._rcv_nexus_gate(uuid,jsonb)', 'public._rcv_pallet_version(uuid)', 'public._rcv_delete_pallet(uuid,text)', 'public._rcv_shipment_summary(uuid)', 'public._rcv_shipment_version(uuid,jsonb)',
    'public._rcv_delete_shipment_core(uuid,jsonb,uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $g$;
