-- A warehouse manager on each account, beside the sales rep and the account operations manager.
alter table public.orgs add column if not exists warehouse_manager text;
alter table public.orgs add column if not exists warehouse_manager_phone text;
alter table public.orgs add column if not exists warehouse_manager_email text;
