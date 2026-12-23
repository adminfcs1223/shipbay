-- station_board: also hand out delivered_at, so a prep station shows "Delivered, awaiting receival".
do $m$ declare d text := pg_get_functiondef('public.station_board()'::regprocedure); n text; begin
  n := replace(d, 'i.received_at, i.carrier', 'i.received_at, i.delivered_at, i.carrier');
  if n = d then raise exception 'station_board has changed'; end if; execute n;
end $m$;
