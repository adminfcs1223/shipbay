-- Drops (Derek, 2026-12-21): a brand (Vinyl Moon first) builds a drop: the products that go together in each order,
-- and how many orders. Switched on per brand with orgs.drops_enabled.
alter table orgs add column if not exists drops_enabled boolean not null default false;
create table if not exists order_drops (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  name text not null,
  ship_date date,
  order_qty integer not null check (order_qty > 0),
  items jsonb not null default '[]',
  notes text,
  status text not null default 'submitted' check (status in ('draft','submitted','scheduled','shipped','cancelled')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists order_drops_org on order_drops(org_id, created_at desc);
alter table order_drops enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename='order_drops' and policyname='shipbay_all') then
    create policy shipbay_all on order_drops for all using (is_shipbay()) with check (is_shipbay()); end if;
  if not exists (select 1 from pg_policies where tablename='order_drops' and policyname='client_read') then
    create policy client_read on order_drops for select using (org_id = current_org_id()); end if;
  if not exists (select 1 from pg_policies where tablename='order_drops' and policyname='client_insert') then
    create policy client_insert on order_drops for insert with check (org_id = current_org_id()); end if;
  if not exists (select 1 from pg_policies where tablename='order_drops' and policyname='client_update') then
    create policy client_update on order_drops for update using (org_id = current_org_id() and status in ('draft','submitted')) with check (org_id = current_org_id()); end if;
end $$;
update orgs set drops_enabled = true where name ilike 'vinyl moon%';
