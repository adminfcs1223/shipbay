-- Guided receiving (Derek, 2026-12-22). One row per receival, one row per carton counted. Only the wms function reads and writes these.
create table public.wms_receivals (
  id uuid primary key default gen_random_uuid(),
  account text not null, org_id uuid references public.orgs(id) on delete set null,
  po_id text, po_number text, inbound_id uuid references public.inbound_shipments(id) on delete set null,
  kind text not null check (kind in ('pallet','mixed','loose')), pallets int not null default 0 check (pallets >= 0),
  damaged boolean, damage_note text, damaged_cartons int not null default 0 check (damaged_cartons >= 0),
  lines jsonb not null default '[]', step text not null default 'damage',
  status text not null default 'counting' check (status in ('counting','counted','done','cancelled')),
  final boolean, bill boolean not null default false, finish jsonb not null default '{}',
  started_by text, started_at timestamptz not null default now(), completed_by text, completed_at timestamptz, emailed_at timestamptz, emailed_to text);
create index on public.wms_receivals (account, status);
create table public.wms_receival_cartons (
  id bigint generated always as identity primary key,
  receival_id uuid not null references public.wms_receivals(id) on delete cascade,
  sku text not null, qty int not null check (qty > 0), code text, request_key text not null, n int not null default 1,
  user_name text, at timestamptz not null default now(),
  put_key text, location_id text, location text, stored_at timestamptz, log_id bigint,
  unique (request_key, n));
create index on public.wms_receival_cartons (receival_id);
alter table public.wms_receivals enable row level security;
alter table public.wms_receival_cartons enable row level security;
revoke all on public.wms_receivals, public.wms_receival_cartons from anon, authenticated;
