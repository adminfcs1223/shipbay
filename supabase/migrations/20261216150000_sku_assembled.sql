-- 2026-12-16 (Derek, 9:52 AM: "Build the checkbox"): a product can be marked assembled.
-- ShipBay ticks it on the Stock and Products lists; the brand sees the mark and cannot change it.
-- Applied live with execute_sql on 12-16.

alter table skus add column if not exists assembled boolean not null default false;

-- A brand may edit its own products (client_update_skus), so the mark is held here: only ShipBay logins change it.
-- The service role (edge functions, no signed-in user) is let through.
create or replace function skus_assembled_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and not is_shipbay() then
    if tg_op = 'INSERT' then
      new.assembled := false;
    elsif new.assembled is distinct from old.assembled then
      raise exception 'Only ShipBay can mark a product assembled.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create or replace trigger skus_assembled_guard before insert or update of assembled on skus
  for each row execute function skus_assembled_guard();

-- The stock view lists its columns, so the new one is appended (never reorder a view's columns).
-- security_invoker is repeated because create or replace resets a view's options.
create or replace view inventory_levels with (security_invoker = true) as
select s.id as sku_id, s.org_id, s.sku, s.name, s.variant, s.packaging, s.low_stock_threshold, s.active, s.is_physical,
  coalesce((select sum(m.qty) from inventory_moves m where m.sku_id = s.id), 0)::integer as on_hand,
  coalesce((select sum(ol.qty) from order_lines ol join orders o on o.id = ol.order_id
    where ol.sku_id = s.id and ol.picked_at is null and o.closed_at is null
      and o.status = any (array['new', 'on_hold', 'backordered', 'picked', 'packed'])), 0)::integer as reserved,
  s.assembled
from skus s;
