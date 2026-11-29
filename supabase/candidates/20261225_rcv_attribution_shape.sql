-- (dev_052) Stock Attribution Review: the record carries every field Souled's dialog reads (found by the Reconciliation browser test,
-- where the dialog failed on the missing items list): voided, the units per product on the pallet, the guided shipment it came from,
-- receipt lines as original / still active (ShipBay has no stock batches: lots is always empty), and the pallet's Nexus movements.
create or replace function public.rcv_pallet_attribution(p_pallet uuid) returns jsonb language plpgsql security definer set search_path = public as $f$
declare p wms_pallets; units int; linked int;
begin
  perform _rcv_admin();
  select * into p from wms_pallets where id = p_pallet;
  if not found then raise exception 'Pallet not found' using errcode = 'P0002'; end if;
  units := _rcv_pallet_units(p.id);
  select coalesce(sum(coalesce((x ->> 'good')::int, 0)), 0) into linked from rcv_receipts r, jsonb_array_elements(coalesce(r.corrected_lines, r.lines)) x where r.pallet_id = p.id and r.reversed_at is null;
  return jsonb_build_object('palletId', p.id, 'code', p.psku, 'client', (select name from orgs where id = p.org_id), 'status', p.status, 'voided', p.status = 'void',
    'location', (select code from locations where id = p.location_id), 'units', units, 'linkedUnits', linked, 'unlinkedUnits', greatest(units - linked, 0),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('itemRef', s.sku, 'quantity', q.n) order by s.sku), '[]')
                from (select distinct coalesce(c.sku_id, p.sku_id) sid from wms_cartons c where c.pallet_id = p.id) z
                join skus s on s.id = z.sid cross join lateral (select _rcv_on_pallet(p.id, z.sid) n) q where q.n > 0),
    'session', (select jsonb_build_object('deliveryId', s.id, 'poId', b.reference, 'deliveredAt', s.delivered_at, 'cancelled', s.cancelled_at is not null,
                  'signed', exists (select 1 from rcv_signatures g where g.session_id = s.id))
                  from rcv_session_pallets sp join rcv_sessions s on s.id = sp.session_id join inbound_shipments b on b.id = s.inbound_id where sp.pallet_id = p.id limit 1),
    'receipts', (select coalesce(jsonb_agg(jsonb_build_object('receiptId', r.id, 'poId', r.inbound_id, 'poNumber', b.reference, 'receiptDate', r.receipt_date, 'reversed', r.reversed_at is not null,
                   'corrected', r.corrected_lines is not null, 'poExists', true,
                   'lines', (select coalesce(jsonb_agg(jsonb_build_object('lineId', o ->> 'lineId', 'itemRef', o ->> 'sku', 'originalGood', coalesce((o ->> 'good')::int, 0),
                                'currentGood', case when r.reversed_at is not null then 0 else coalesce((select (c2 ->> 'good')::int from jsonb_array_elements(coalesce(r.corrected_lines, r.lines)) c2
                                                 where c2 ->> 'lineId' = o ->> 'lineId' or c2 ->> 'reassignedFromLineId' = o ->> 'lineId' limit 1), 0) end,
                                'lots', '[]'::jsonb)), '[]') from jsonb_array_elements(r.lines) o))), '[]')
                 from rcv_receipts r join inbound_shipments b on b.id = r.inbound_id where r.pallet_id = p.id),
    'booking', (select jsonb_build_object('id', b.id, 'reference', b.reference, 'receivedBy', k.received_by_name, 'receivedAt', k.created_at, 'mode', k.mode, 'request', k.batch_key)
                from inbound_shipments b left join wms_receipt_links k on k.inbound_id = b.id and k.batch_key = p.batch_key where b.id = p.inbound_id),
    'createdSource', p.created_source, 'createdReason', p.created_reason,
    'ledger', (select coalesce(jsonb_agg(jsonb_build_object('at', m.created_at, 'sku', s.sku, 'qty', m.qty, 'reason', m.reason, 'location', l.code, 'note', m.note) order by m.created_at), '[]')
               from inventory_moves m left join skus s on s.id = m.sku_id left join locations l on l.id = m.location_id
               where (m.ref_type = 'wms_pallet' and m.ref_id = p.id) or (m.ref_type is distinct from 'wms_pallet' and m.pallet_id = p.id)),
    'blocker', case when units > linked then format('%s units on this pallet are not linked to a receipt on record. They stay protected: delete and corrections that would need a receipt are refused.', units - linked) end,
    'events', (select coalesce(jsonb_agg(jsonb_build_object('event', o.kind, 'from', o.from_code, 'to', o.to_code, 'at', o.created_at) order by o.created_at), '[]')
               from wms_nexus_ops o where o.pallet_id = p.id and o.state = 'done'));
end $f$;
