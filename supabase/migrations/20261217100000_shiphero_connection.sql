-- ShipHero warehouse data, kept BESIDE the portal's own numbers.
-- Nothing here reads into or writes to skus, inventory_moves or orders. The shiphero-sync function only writes shiphero_* tables.
create table if not exists public.shiphero_accounts (
  org_id uuid primary key references public.orgs(id),
  customer_account_id text not null unique,
  legacy_id integer,
  name text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.shiphero_inventory (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  customer_account_id text not null,
  warehouse_id text not null default '',
  shiphero_id text,
  sku text not null,
  name text,
  barcode text,
  on_hand integer not null default 0,
  available integer not null default 0,
  allocated integer not null default 0,
  backorder integer not null default 0,
  reserve integer not null default 0,
  non_sellable integer not null default 0,
  bin text,
  active boolean,
  shiphero_updated_at timestamptz,
  synced_at timestamptz not null default now(),
  source text not null default 'sync',
  unique (org_id, warehouse_id, sku)
);
create index if not exists shiphero_inventory_org_sku on public.shiphero_inventory (org_id, sku);

create table if not exists public.shiphero_sync_log (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  org_id uuid references public.orgs(id),
  source text,
  status text,
  rows integer,
  error text
);

alter table public.shiphero_accounts enable row level security;
alter table public.shiphero_inventory enable row level security;
alter table public.shiphero_sync_log enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'shiphero_accounts' and policyname = 'shipbay_all_shiphero_accounts') then
    create policy shipbay_all_shiphero_accounts on public.shiphero_accounts for all using (is_shipbay()) with check (is_shipbay());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'shiphero_inventory' and policyname = 'shipbay_all_shiphero_inventory') then
    create policy shipbay_all_shiphero_inventory on public.shiphero_inventory for all using (is_shipbay()) with check (is_shipbay());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'shiphero_sync_log' and policyname = 'shipbay_all_shiphero_sync_log') then
    create policy shipbay_all_shiphero_sync_log on public.shiphero_sync_log for all using (is_shipbay()) with check (is_shipbay());
  end if;
end $$;

insert into public.shiphero_accounts (org_id, customer_account_id, legacy_id, name) values
  ('295fc94e-a2fe-45a4-a08d-f2adad7c28fe', 'QWNjb3VudDoxMDMxMDc=', 103107, 'Momiji'),
  ('a1b2c3d4-0000-4000-8000-000000000001', 'QWNjb3VudDoxMDMyODY=', 103286, 'Steel Horse'),
  ('b00c40ce-d8b1-4166-b148-54c10b857c88', 'QWNjb3VudDoxMDMyODk=', 103289, 'Vinyl Moon')
on conflict (org_id) do nothing;

create or replace view public.v_shiphero_vs_portal with (security_invoker = true) as
select
  coalesce(l.org_id, h.org_id) as org_id,
  coalesce(l.sku, h.sku) as sku,
  coalesce(l.name, h.name) as name,
  l.sku_id,
  l.on_hand as portal_on_hand,
  l.reserved as portal_reserved,
  h.on_hand as shiphero_on_hand,
  h.available as shiphero_available,
  h.allocated as shiphero_allocated,
  h.backorder as shiphero_backorder,
  h.shiphero_updated_at,
  h.synced_at,
  case
    when l.sku_id is null then 'shiphero_only'
    when h.sku is null then 'portal_only'
    when l.on_hand = h.on_hand then 'match'
    else 'differs'
  end as status
from public.inventory_levels l
full join (
  select org_id, lower(sku) as sku_key, max(sku) as sku, max(name) as name,
         sum(on_hand)::integer as on_hand, sum(available)::integer as available,
         sum(allocated)::integer as allocated, sum(backorder)::integer as backorder,
         max(shiphero_updated_at) as shiphero_updated_at, max(synced_at) as synced_at
  from public.shiphero_inventory
  group by org_id, lower(sku)
) h on h.org_id = l.org_id and h.sku_key = lower(l.sku)
where is_shipbay();
