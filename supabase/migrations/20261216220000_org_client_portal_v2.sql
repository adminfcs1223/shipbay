-- Per-brand switch for the new client pages (dashboard, Orders, Products, Warehouse, Freight & Transfers, Accuracy, Settings).
-- Off by default, so a brand's client logins keep the earlier pages until it is turned on for that brand.
alter table public.orgs add column if not exists client_portal_v2 boolean not null default false;
