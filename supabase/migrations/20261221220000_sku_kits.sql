-- Kits (Derek, 2026-12-21): a kit SKU is made of other SKUs and holds no stock of its own; ShipHero takes each part when a
-- kit ships. First kits: Vinyl Moon Vol-135-complete-STD / -VIP = the Vol 135 record + 135 Slipmat + VM Boxes mailer.
create table if not exists sku_components (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  kit_sku_id uuid not null references skus(id) on delete cascade,
  component_sku_id uuid not null references skus(id) on delete cascade,
  qty integer not null default 1 check (qty > 0),
  created_at timestamptz not null default now(),
  unique (kit_sku_id, component_sku_id));
alter table sku_components enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename='sku_components' and policyname='shipbay_all_sku_components') then
    create policy shipbay_all_sku_components on sku_components for all using (is_shipbay()) with check (is_shipbay()); end if;
  if not exists (select 1 from pg_policies where tablename='sku_components' and policyname='client_read_sku_components') then
    create policy client_read_sku_components on sku_components for select using (org_id = current_org_id()); end if;
end $$;
alter table skus add column if not exists is_kit boolean not null default false;
