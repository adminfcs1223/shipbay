-- Keep the rep's name, email and phone on a client in step with sales_rep_id (Derek, 2026-12-21: PRIVATES showed Derek
-- as rep while assigned to Camilo). Applied through the Supabase connector the same day.
create or replace function public.orgs_rep_details() returns trigger language plpgsql security definer set search_path = public as $$
declare p profiles%rowtype;
begin
  if new.sales_rep_id is not null and (tg_op = 'INSERT' or new.sales_rep_id is distinct from old.sales_rep_id or new.sales_rep is null or new.sales_rep = 'Derek Harrison') then
    select * into p from profiles where id = new.sales_rep_id;
    if found then
      new.sales_rep := coalesce(p.full_name, p.email);
      new.sales_rep_email := p.email;
      if tg_op = 'INSERT' or new.sales_rep_id is distinct from old.sales_rep_id then new.sales_rep_phone := coalesce(p.phone, case when p.id = '2ad97f56-03f5-453b-99a0-5b7523ef5c8a' then '(610) 478-5432' end); end if;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.orgs_rep_details() from public, anon, authenticated;
do $$ begin if not exists (select 1 from pg_trigger where tgname='orgs_rep_details') then
  create trigger orgs_rep_details before insert or update of sales_rep_id, sales_rep on public.orgs for each row execute function public.orgs_rep_details(); end if; end $$;
