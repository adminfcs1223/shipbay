-- Assembled tick and dashboard pictures go to ShipHero (Derek, 2026-12-22).
-- A product is queued for ShipHero when its Assembled mark changes or it gets a picture stored on the dashboard
-- (pictures that came from ShipHero are web addresses and are never sent back).
create or replace function shiphero_enqueue() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_kind text; v_more boolean := false;
begin
  if not exists (select 1 from shiphero_accounts a where a.org_id = NEW.org_id and a.active) then return NEW; end if;
  if TG_TABLE_NAME = 'skus' then
    if NEW.kind <> 'product' then return NEW; end if;
    if TG_OP = 'UPDATE' then
      v_more := NEW.assembled is distinct from OLD.assembled
        or (NEW.image_url is distinct from OLD.image_url and NEW.image_url is not null and NEW.image_url !~* '^https?://');
    end if;
    if not v_more and NEW.shiphero_sku is not null and lower(NEW.shiphero_sku) = lower(NEW.sku) and NEW.name is not distinct from NEW.shiphero_name then return NEW; end if;
    v_kind := 'product';
  elsif TG_TABLE_NAME = 'orders' then
    if NEW.shiphero_order_id is not null or NEW.channel <> 'manual' then return NEW; end if;
    v_kind := 'order';
  else
    if NEW.shiphero_po_id is not null then return NEW; end if;
    v_kind := 'inbound';
  end if;
  insert into shiphero_outbox (org_id, kind, ref_id) values (NEW.org_id, v_kind, NEW.id)
  on conflict (kind, ref_id) where status in ('pending', 'error')
  do update set status = 'pending', tries = 0, error = null;
  return NEW;
end $$;

create or replace trigger skus_shiphero_push after insert or update of sku, name, assembled, image_url on skus for each row execute function shiphero_enqueue();
