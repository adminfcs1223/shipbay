-- Two-way ShipHero sync (Derek, 2026-12-21: "whats entered here will show up in shiphero and whats entered there will be entered here").
-- Dashboard -> ShipHero: new or edited products (name, SKU code), new manual orders and new incoming deliveries are queued in
-- shiphero_outbox by triggers; the shiphero-sync function (cron, every 5 min) pushes them, then pulls.
-- ShipHero -> dashboard: products (new items and name changes), orders and purchase orders are pulled into skus / orders / inbound_shipments.
-- Loop guard: rows written from ShipHero carry the ShipHero id (or matching shiphero_sku/shiphero_name), so the triggers skip them.

alter table skus add column if not exists shiphero_sku text;
alter table skus add column if not exists shiphero_name text;
alter table orders add column if not exists shiphero_order_id text;
alter table inbound_shipments add column if not exists shiphero_po_id text;

create unique index if not exists orders_shiphero_uidx on orders (org_id, shiphero_order_id) where shiphero_order_id is not null;
create unique index if not exists inbound_shiphero_uidx on inbound_shipments (org_id, shiphero_po_id) where shiphero_po_id is not null;

create table if not exists shiphero_outbox (
  id bigserial primary key,
  org_id uuid not null references orgs (id) on delete cascade,
  kind text not null check (kind in ('product', 'order', 'inbound')),
  ref_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'error', 'skipped')),
  tries integer not null default 0,
  error text,
  shiphero_id text,
  note text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index if not exists shiphero_outbox_open on shiphero_outbox (kind, ref_id) where status in ('pending', 'error');
alter table shiphero_outbox enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'shiphero_outbox' and policyname = 'shipbay_read') then
    create policy shipbay_read on shiphero_outbox for select using (is_shipbay());
  end if;
end $$;

-- ShipHero SKU codes the dashboard renamed away from: shiphero_apply must not bring them back as new products.
create table if not exists shiphero_retired_skus (
  org_id uuid not null references orgs (id) on delete cascade,
  shiphero_sku text not null,
  sku_id uuid references skus (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (org_id, shiphero_sku)
);
alter table shiphero_retired_skus enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'shiphero_retired_skus' and policyname = 'shipbay_read') then
    create policy shipbay_read on shiphero_retired_skus for select using (is_shipbay());
  end if;
end $$;

-- Backfill before the triggers exist: portal items already in ShipHero remember ShipHero's code and name.
update skus s set shiphero_sku = h.sku, shiphero_name = h.name
from (select distinct on (org_id, lower(sku)) org_id, sku, name from shiphero_inventory order by org_id, lower(sku), synced_at desc) h
where h.org_id = s.org_id and lower(h.sku) = lower(s.sku) and s.shiphero_sku is null;

create or replace function shiphero_enqueue() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_kind text;
begin
  if not exists (select 1 from shiphero_accounts a where a.org_id = NEW.org_id and a.active) then return NEW; end if;
  if TG_TABLE_NAME = 'skus' then
    if NEW.kind <> 'product' then return NEW; end if;
    if NEW.shiphero_sku is not null and lower(NEW.shiphero_sku) = lower(NEW.sku) and NEW.name is not distinct from NEW.shiphero_name then return NEW; end if;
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

create or replace trigger skus_shiphero_push after insert or update of sku, name on skus for each row execute function shiphero_enqueue();
create or replace trigger orders_shiphero_push after insert on orders for each row execute function shiphero_enqueue();
create or replace trigger inbound_shiphero_push after insert on inbound_shipments for each row execute function shiphero_enqueue();

-- ShipHero -> dashboard for products: every active ShipHero product gets a dashboard item (not only ones with stock),
-- code matches link at zero stock, and name changes made in ShipHero flow back unless a dashboard edit is waiting to go out.
create or replace function public.shiphero_apply(p_org uuid default null::uuid)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  r record; v_sku uuid; v_on integer; v_how text; v_known boolean; v_follow boolean; d integer; v_n integer;
  n_created integer := 0; n_linked integer := 0; n_moved integer := 0; n_pics integer := 0; n_left integer := 0; n_named integer := 0; n_relinked integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('shiphero_apply')) then
    return jsonb_build_object('skipped', 'busy');
  end if;

  -- A renamed item follows its new ShipHero code once the old code holds no stock.
  update shiphero_links k set shiphero_sku = lower(s.shiphero_sku)
  from skus s
  where s.id = k.sku_id and s.shiphero_sku is not null and k.shiphero_sku <> lower(s.shiphero_sku)
    and (p_org is null or k.org_id = p_org)
    and coalesce((select sum(h.on_hand) from shiphero_inventory h where h.org_id = k.org_id and lower(h.sku) = k.shiphero_sku), 0) = 0;
  get diagnostics n_relinked = row_count;

  for r in
    select h.org_id, lower(h.sku) as sku_key,
           (array_agg(h.sku order by h.synced_at desc))[1] as sku,
           max(h.name) as name, max(nullif(btrim(h.barcode), '')) as barcode, max(h.image_url) as image_url,
           sum(h.on_hand)::integer as on_hand, bool_or(coalesce(h.active, true)) as active
    from shiphero_inventory h
    where (p_org is null or h.org_id = p_org)
      and not exists (select 1 from shiphero_retired_skus x where x.org_id = h.org_id and x.shiphero_sku = lower(h.sku)
                        and not exists (select 1 from shiphero_links k2 where k2.org_id = h.org_id and k2.shiphero_sku = lower(h.sku)))
    group by h.org_id, lower(h.sku)
  loop
    v_sku := null; v_how := null; v_known := false; v_follow := false;
    select k.sku_id, k.following into v_sku, v_follow from shiphero_links k where k.org_id = r.org_id and k.shiphero_sku = r.sku_key;
    if v_sku is not null then
      v_known := true; v_how := 'code';
    else
      v_follow := false;
      select s.id into v_sku from skus s where s.org_id = r.org_id and (lower(s.sku) = r.sku_key or lower(s.shiphero_sku) = r.sku_key) limit 1;
      if v_sku is not null then v_how := 'code'; end if;
      if v_sku is null and r.barcode is not null then
        select count(*), (array_agg(s.id))[1] into v_n, v_sku from skus s where s.org_id = r.org_id and btrim(s.barcode) = r.barcode;
        if v_n = 1 then v_how := 'barcode'; else v_sku := null; end if;
      end if;
      if v_sku is null and nullif(btrim(r.name), '') is not null then
        select count(*), (array_agg(s.id))[1] into v_n, v_sku from skus s where s.org_id = r.org_id and lower(btrim(s.name)) = lower(btrim(r.name));
        if v_n = 1 then v_how := 'name'; else v_sku := null; end if;
      end if;
      if v_sku is not null and exists (select 1 from shiphero_links k where k.sku_id = v_sku) then
        n_left := n_left + 1;
        continue;
      end if;
    end if;

    if v_sku is null then
      if r.on_hand > 0 or r.active then
        insert into skus (org_id, sku, name, barcode, image_url, shiphero_sku, shiphero_name)
        values (r.org_id, r.sku, coalesce(nullif(btrim(r.name), ''), r.sku), r.barcode, r.image_url, r.sku, coalesce(nullif(btrim(r.name), ''), r.sku))
        on conflict (org_id, sku) do nothing
        returning id into v_sku;
        if v_sku is null then continue; end if;
        insert into shiphero_links (sku_id, org_id, shiphero_sku, how) values (v_sku, r.org_id, r.sku_key, 'created');
        if r.on_hand > 0 then
          insert into inventory_moves (org_id, sku_id, qty, reason, ref_type, note)
          values (r.org_id, v_sku, r.on_hand, 'receive', 'shiphero', 'Received in ShipHero');
        end if;
        n_created := n_created + 1;
      end if;
      continue;
    end if;

    select coalesce(sum(m.qty), 0)::integer into v_on from inventory_moves m where m.sku_id = v_sku;

    if not v_follow then
      if v_on = r.on_hand or (v_on = 0 and v_how in ('code', 'barcode')) then
        insert into shiphero_links (sku_id, org_id, shiphero_sku, how) values (v_sku, r.org_id, r.sku_key, v_how)
        on conflict (sku_id) do update set following = true;
        update skus set shiphero_sku = r.sku, shiphero_name = coalesce(shiphero_name, r.name) where id = v_sku and shiphero_sku is null;
        v_follow := true;
        n_linked := n_linked + 1;
      elsif r.on_hand <> v_on then
        n_left := n_left + 1;
      end if;
    end if;

    if v_follow then
      d := r.on_hand - v_on;
      if d <> 0 then
        insert into inventory_moves (org_id, sku_id, qty, reason, ref_type, note)
        values (r.org_id, v_sku, d, case when d > 0 then 'receive' else 'adjust' end, 'shiphero', 'ShipHero count ' || r.on_hand);
        n_moved := n_moved + 1;
      end if;
    end if;

    if r.image_url is not null and (v_follow or v_known or v_how in ('code', 'barcode')) then
      update skus set image_url = r.image_url where id = v_sku and (image_url is null or image_url = '');
      if found then n_pics := n_pics + 1; end if;
    end if;
  end loop;

  -- Names changed in ShipHero (ShipHero's name differs from the last one we knew) come over, unless a dashboard edit is queued.
  update skus s set name = h.name, shiphero_name = h.name
  from (select distinct on (org_id, lower(sku)) org_id, lower(sku) as k, name from shiphero_inventory
        where nullif(btrim(name), '') is not null and (p_org is null or org_id = p_org)
        order by org_id, lower(sku), synced_at desc) h
  where h.org_id = s.org_id and s.shiphero_sku is not null and h.k = lower(s.shiphero_sku)
    and s.shiphero_name is distinct from h.name
    and not exists (select 1 from shiphero_outbox o where o.kind = 'product' and o.ref_id = s.id and o.status in ('pending', 'error'));
  get diagnostics n_named = row_count;

  return jsonb_build_object('created', n_created, 'linked', n_linked, 'moved', n_moved, 'pictures', n_pics,
                            'left_alone', n_left, 'renamed_from_shiphero', n_named, 'relinked', n_relinked);
end $function$;
