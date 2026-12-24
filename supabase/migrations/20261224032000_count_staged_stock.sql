-- Stock received into a staging spot (STG-01 etc.) is in the building, but ShipHero reports it as non-sellable, so the
-- dashboard showed 0 until it was put away. The dashboard's on hand now follows ShipHero on hand + non-sellable.
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.shiphero_apply(uuid)'::regprocedure);
  if position('non_sellable' in d) > 0 then return; end if;
  n := replace(d, 'sum(h.on_hand)::integer as on_hand', 'sum(h.on_hand + h.non_sellable)::integer as on_hand');
  n := replace(n, '(select sum(h.on_hand) from shiphero_inventory h', '(select sum(h.on_hand + h.non_sellable) from shiphero_inventory h');
  if (length(n) - length(replace(n, 'h.on_hand + h.non_sellable', ''))) <> 2 * length('h.on_hand + h.non_sellable') then
    raise exception 'shiphero_apply is not as expected';
  end if;
  execute n;
end $$;
