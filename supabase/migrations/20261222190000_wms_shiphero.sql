-- ShipBay WMS on ShipHero (Derek, 2026-12-22). ShipHero keeps stock; these three tables are the WMS's own memory:
-- what each scanned code means, every change made from the floor screens (so it can be undone), and the drops being packed.
-- Only the `wms` edge function (service role) reads or writes them.
create table if not exists wms_codes (
  account text not null,            -- ShipHero customer account
  code text not null,               -- as scanned, lower case
  sku text not null,
  qty integer not null default 1,   -- units one scan stands for
  kind text not null default 'unit' check (kind in ('unit', 'case')),
  updated_at timestamptz not null default now(),
  primary key (account, code)
);
create index if not exists wms_codes_sku on wms_codes (account, sku);

create table if not exists wms_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid, user_name text,
  account text not null,
  action text not null,
  sku text, qty integer,
  location text, location_id text, to_location_id text,
  po_id text, drop_id bigint, ref text, code text,
  request_key text not null unique,
  status text not null default 'started' check (status in ('started', 'done', 'failed')),
  undone_at timestamptz, undone_by text,
  detail jsonb
);
create index if not exists wms_log_account on wms_log (account, id desc);

create table if not exists wms_drops (
  id bigint generated always as identity primary key,
  account text not null,
  label text not null,
  sku text not null,                -- the kit that one box is
  qty integer not null,             -- boxes in the drop
  order_number text, order_id text, -- the tracking order in ShipHero
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table wms_codes enable row level security;
alter table wms_log enable row level security;
alter table wms_drops enable row level security;
revoke all on wms_codes, wms_log, wms_drops from anon, authenticated;

insert into wms_drops (account, label, sku, qty, order_number, order_id)
select v.* from (values
  ('QWNjb3VudDoxMDMyODk=', 'Vol. 136 Standard', 'VMClub2027-std', 1018, 'VM136-DROP-STD', 'T3JkZXI6OTcwOTIyOTg5'),
  ('QWNjb3VudDoxMDMyODk=', 'Vol. 136 VIP', 'VMClub2027-vip', 2755, 'VM136-DROP-VIP', 'T3JkZXI6OTcwOTIzMDg3')
) as v(account, label, sku, qty, order_number, order_id)
where not exists (select 1 from wms_drops d where d.order_number = v.order_number);
