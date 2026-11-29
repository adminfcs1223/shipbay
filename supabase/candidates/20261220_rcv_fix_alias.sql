-- Fix for slice 6 (dev): in rcv_book_pallet_trusted the case-size query used the alias "g", which is also a variable of that
-- function (ambiguous). Only the aliases change.
do $r$ declare v text;
  a text := $q$      from (select y ->> 'lineId' lid, min((g ->> 'perCase')::int) per, count(distinct (g ->> 'perCase')::int) n
              from jsonb_array_elements(orig) y, jsonb_array_elements(y -> 'groups') g where (g ->> 'cases')::int > 0 group by 1) z$q$;
  b text := $q$      from (select oy ->> 'lineId' lid, min((og ->> 'perCase')::int) per, count(distinct (og ->> 'perCase')::int) n
              from jsonb_array_elements(orig) oy, jsonb_array_elements(oy -> 'groups') og where (og ->> 'cases')::int > 0 group by 1) z$q$;
begin
  v := pg_get_functiondef('public.rcv_book_pallet_trusted(uuid,text,uuid,jsonb,jsonb,text,text)'::regprocedure);
  if position(a in v) = 0 then raise exception 'rcv_book_pallet_trusted: line not found'; end if;
  execute replace(v, a, b);
end $r$;
