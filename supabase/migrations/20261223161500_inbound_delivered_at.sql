-- A delivery that is in the building but not counted yet (Derek, 2026-12-23): shown as "Delivered, awaiting receival" until receiving
-- changes its status. Staff only: _inbound_approval_guard keeps the old value on a client's own change (function body as applied live).
alter table public.inbound_shipments add column delivered_at timestamptz;
create or replace function public._inbound_approval_guard() returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    if _is_shipbay_staff() then
      new.approved_at := coalesce(new.approved_at, now()); new.approved_by := coalesce(new.approved_by, auth.uid());
      new.approved_by_name := coalesce(new.approved_by_name, (select coalesce(full_name, email) from profiles where id = auth.uid()));
    else
      new.approved_at := null; new.approved_by := null; new.approved_by_name := null; new.delivered_at := null;
    end if;
  elsif not _is_shipbay_staff() then
    new.approved_at := old.approved_at; new.approved_by := old.approved_by; new.approved_by_name := old.approved_by_name; new.delivered_at := old.delivered_at;
  end if;
  return new;
end $function$;
