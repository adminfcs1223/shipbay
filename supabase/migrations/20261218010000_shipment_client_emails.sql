-- Email the client (via the notify-shipment edge function -> Resend) when ShipBay confirms their delivery
-- and when it is received. The function decides who gets it and whether sending is switched on
-- (platform_secrets SHIPMENT_EMAILS = 'on'); this trigger only reports the two moments.
--   confirmed: approved_at goes from empty to set on a delivery that is still expected or in transit.
--              A delivery ShipBay adds itself is approved on insert, so it sends nothing.
--   received:  status moves to received or discrepancy from anything else.
-- A failure to post never blocks the confirm or the receive.
create or replace function public.notify_shipment_email()
returns trigger
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_event text;
  v_secret text;
begin
  if new.status in ('received', 'discrepancy') and coalesce(old.status, '') not in ('received', 'discrepancy') then
    v_event := 'received';
  elsif new.approved_at is not null and old.approved_at is null and new.status in ('expected', 'in_transit') then
    v_event := 'confirmed';
  end if;
  if v_event is null then return new; end if;
  begin
    select value into v_secret from platform_secrets where key = 'WEBHOOK_SECRET';
    if v_secret is not null then
      perform net.http_post(
        url := 'https://poxlczzkpztmoiixyrth.supabase.co/functions/v1/notify-shipment',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', v_secret),
        body := jsonb_build_object('shipment_id', new.id, 'event', v_event)
      );
    end if;
  exception when others then
    null;
  end;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname = 'inbound_client_email' and c.relname = 'inbound_shipments'
  ) then
    create trigger inbound_client_email
      after update on public.inbound_shipments
      for each row execute function public.notify_shipment_email();
  end if;
end $$;
