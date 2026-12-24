-- WMS Pack screen: what has been marked as assembled so far, by product and part. Written by a scan out whose note is
-- "Assembled: <drop label>". Warehouse logins only; a prep station only while a PIN has it open.
create or replace function public.wms_assembled(p_account text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from profiles where id = auth.uid() and active is not false and role in ('shipbay_admin', 'shipbay_staff', 'wms_employee'))
     and not (station_me() is not null and station_gate(auth.uid(), station_sid())) then
    return '[]'::jsonb;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('into', x.into_, 'sku', x.sku, 'qty', x.qty) order by x.into_, x.sku)
    from (select substr(ref, 12) as into_, sku, sum(qty)::int as qty from wms_log
          where account = p_account and action = 'scan_out' and status = 'done' and undone_at is null and ref like 'Assembled: %'
          group by 1, 2) x), '[]'::jsonb);
end $$;
revoke all on function public.wms_assembled(text) from public, anon;
grant execute on function public.wms_assembled(text) to authenticated;
