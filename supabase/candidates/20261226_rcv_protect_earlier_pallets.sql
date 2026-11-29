-- (dev_053) Owner decisions D1/D3/C8: a pallet received before guided receiving whose cartons still carry units (for example
-- PSKU-000039, Vinyl Moon: open, one carton, nothing on the books yet) is evidence that its booking was received. Delete Pallet
-- would void it and silently re-open those units on the booking, so it is refused for such pallets (stored ones were already
-- refused). Empty earlier pallets can still be deleted.
do $r$ declare v text;
  a text := $q$  if leftover <> 0 or exists (select 1 from wms_cartons where pallet_id = p.id and coalesce(units_per_carton, 0) > 0 and p.status = 'stored') then
    raise exception 'Cannot Delete — % units on this pallet are not linked to a receipt on record. Review Stock Attribution.', greatest(leftover, 1) using errcode = '55000';
  end if;$q$;
  b text := $q$  if leftover <> 0 or exists (select 1 from wms_cartons where pallet_id = p.id and coalesce(units_per_carton, 0) > 0 and p.status = 'stored') then
    raise exception 'Cannot Delete — % units on this pallet are not linked to a receipt on record. Review Stock Attribution.', greatest(leftover, 1) using errcode = '55000';
  end if;
  if sp.id is null and exists (select 1 from wms_cartons where pallet_id = p.id and coalesce(units_per_carton, 0) > 0) then
    raise exception 'Cannot Delete — % was received before guided receiving: % units on its cartons count as received on booking %. Correct it where it was received.',
      p.psku, (select sum(units_per_carton) from wms_cartons where pallet_id = p.id), coalesce((select reference from inbound_shipments where id = p.inbound_id), '(none)') using errcode = '55000';
  end if;$q$;
begin
  v := pg_get_functiondef('public._rcv_delete_pallet(uuid,text)'::regprocedure);
  if position(a in v) = 0 then raise exception '_rcv_delete_pallet: block not found'; end if;
  execute replace(v, a, b);
end $r$;
