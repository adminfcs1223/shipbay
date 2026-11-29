-- (dev_049) The release confirmation looks for a release Nexus accepted after the deletion (not merely the newest journal row,
-- which can tie); the release state prefers an open request, then a release, when rows share a timestamp.
do $r$ declare v text;
  a text := $q$  select * into op from wms_nexus_ops where pallet_id = p.id order by created_at desc limit 1;
  if p.location_id is not null or op.kind is distinct from 'release' or op.state is distinct from 'done' then$q$;
  b text := $q$  select * into op from wms_nexus_ops where pallet_id = p.id and kind = 'release' and state = 'done'
     and created_at >= (select min(c2.created_at) from rcv_corrections c2 where p.id = any(c2.pallet_ids) and c2.outcome = 'pending_physical')
   order by created_at desc limit 1;
  if p.location_id is not null or op.id is null then$q$;
begin
  v := pg_get_functiondef('public.rcv_confirm_release(uuid,text)'::regprocedure);
  if position(a in v) = 0 then raise exception 'rcv_confirm_release: line not found'; end if;
  execute replace(v, a, b);
  v := pg_get_functiondef('public.rcv_release_state(uuid)'::regprocedure);
  a := $q$from wms_nexus_ops o where o.pallet_id = p_pallet order by o.created_at desc limit 1$q$;
  b := $q$from wms_nexus_ops o where o.pallet_id = p_pallet order by o.created_at desc, (o.state in ('pending', 'out_of_sync')) desc, (o.kind = 'release') desc limit 1$q$;
  if position(a in v) = 0 then raise exception 'rcv_release_state: line not found'; end if;
  execute replace(v, a, b);
end $r$;
