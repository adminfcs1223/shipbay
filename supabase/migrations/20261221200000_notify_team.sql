-- Emails for what happens (Derek, 2026-12-21): Derek when a rep submits a deal and when a client books a delivery; the rep
-- when a deal is returned to them or accepted. The notify-team edge function sends; these triggers only report the moment.
-- A failure to post never blocks the save. Client delivery emails (confirmed / received) switched on: SHIPMENT_EMAILS = on.
create or replace function public.notify_team_post(p_body jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_secret text;
begin
  select value into v_secret from platform_secrets where key = 'WEBHOOK_SECRET';
  if v_secret is null then return; end if;
  perform net.http_post(url := 'https://poxlczzkpztmoiixyrth.supabase.co/functions/v1/notify-team',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', v_secret), body := p_body);
exception when others then null;
end $$;
revoke execute on function public.notify_team_post(jsonb) from public, anon, authenticated;

create or replace function public.notify_team_quote() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.inputs->>'deal_submitted_at' is not null and new.inputs->>'deal_submitted_at' is distinct from (case when tg_op = 'UPDATE' then old.inputs->>'deal_submitted_at' end) then
    perform notify_team_post(jsonb_build_object('event', 'deal_submitted', 'quote_id', new.id, 'stamp', new.inputs->>'deal_submitted_at'));
  end if;
  if tg_op = 'UPDATE' and new.inputs->>'deal_returned_at' is not null and new.inputs->>'deal_returned_at' is distinct from old.inputs->>'deal_returned_at' then
    perform notify_team_post(jsonb_build_object('event', 'deal_returned', 'quote_id', new.id, 'stamp', new.inputs->>'deal_returned_at'));
  end if;
  if tg_op = 'UPDATE' and new.status = 'accepted' and new.decided_at is not null and (old.status is distinct from 'accepted' or old.decided_at is null) and new.inputs->>'deal_submitted_at' is not null then
    perform notify_team_post(jsonb_build_object('event', 'deal_accepted', 'quote_id', new.id));
  end if;
  return new;
end $$;
revoke execute on function public.notify_team_quote() from public, anon, authenticated;

create or replace function public.notify_team_inbound() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.approved_at is null and new.status in ('expected', 'in_transit') then
    perform notify_team_post(jsonb_build_object('event', 'client_inbound', 'shipment_id', new.id));
  end if;
  return new;
end $$;
revoke execute on function public.notify_team_inbound() from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'notify_team_quote') then
    create trigger notify_team_quote after insert or update on public.quotes for each row execute function public.notify_team_quote();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'notify_team_inbound') then
    create trigger notify_team_inbound after insert on public.inbound_shipments for each row execute function public.notify_team_inbound();
  end if;
end $$;

insert into platform_secrets (key, value) values ('SHIPMENT_EMAILS', 'on') on conflict (key) do update set value = 'on';

-- Returns (Derek, 2026-12-21): the client gets an email when a return is logged and needs their decision; Derek gets one
-- when they decide. Each return gets an RMA number automatically (the column was required but never filled).
alter table returns alter column rma set default ('RMA-' || to_char(now() at time zone 'America/New_York', 'YYMMDD') || '-' || upper(substr(md5(random()::text), 1, 4)));
create or replace function public.notify_team_return() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.disposition is null and new.status in ('received', 'inspected') then
    perform notify_team_post(jsonb_build_object('event', 'return_logged', 'return_id', new.id));
  elsif tg_op = 'UPDATE' and new.disposition is not null and new.decided_at is distinct from old.decided_at then
    perform notify_team_post(jsonb_build_object('event', 'return_decided', 'return_id', new.id, 'stamp', new.decided_at));
  end if;
  return new;
end $$;
revoke execute on function public.notify_team_return() from public, anon, authenticated;
do $$ begin if not exists (select 1 from pg_trigger where tgname='notify_team_return') then
  create trigger notify_team_return after insert or update on public.returns for each row execute function public.notify_team_return(); end if; end $$;
