-- ShipHero becomes the source for inventory going forward.
-- shiphero_apply() pushes ShipHero counts into the portal for items that follow ShipHero (shiphero_links.following):
--   * an item received in ShipHero that the portal does not have is created (with its ShipHero picture) and followed;
--   * a portal item whose count already equals ShipHero's, or is 0, starts following ShipHero once ShipHero has stock;
--   * a portal item whose count differs from ShipHero's is left exactly as it is (listed in v_shiphero_differences).
-- Followed items get one inventory_moves row per change (ref_type 'shiphero'). Existing rows are never edited or removed.
-- A link with following = false only says "this portal item is that ShipHero item" (for renamed item numbers).
alter table public.shiphero_inventory add column if not exists image_url text;

create table if not exists public.shiphero_links (
  sku_id uuid primary key references public.skus(id),
  org_id uuid not null references public.orgs(id),
  shiphero_sku text not null,
  how text not null,
  following boolean not null default true,
  linked_at timestamptz not null default now(),
  unique (org_id, shiphero_sku)
);
alter table public.shiphero_links enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'shiphero_links' and policyname = 'shipbay_all_shiphero_links') then
    create policy shipbay_all_shiphero_links on public.shiphero_links for all using (is_shipbay()) with check (is_shipbay());
  end if;
end $$;

create or replace function public.shiphero_apply(p_org uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; v_sku uuid; v_on integer; v_how text; v_known boolean; v_follow boolean; d integer; v_n integer;
  n_created integer := 0; n_linked integer := 0; n_moved integer := 0; n_pics integer := 0; n_left integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('shiphero_apply')) then
    return jsonb_build_object('skipped', 'busy');
  end if;
  for r in
    select h.org_id, lower(h.sku) as sku_key,
           (array_agg(h.sku order by h.synced_at desc))[1] as sku,
           max(h.name) as name, max(nullif(btrim(h.barcode), '')) as barcode, max(h.image_url) as image_url,
           sum(h.on_hand)::integer as on_hand
    from shiphero_inventory h
    where (p_org is null or h.org_id = p_org)
    group by h.org_id, lower(h.sku)
  loop
    v_sku := null; v_how := null; v_known := false; v_follow := false;
    select k.sku_id, k.following into v_sku, v_follow from shiphero_links k where k.org_id = r.org_id and k.shiphero_sku = r.sku_key;
    if v_sku is not null then
      v_known := true; v_how := 'code';
    else
      v_follow := false;
      select s.id into v_sku from skus s where s.org_id = r.org_id and lower(s.sku) = r.sku_key limit 1;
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
      if r.on_hand > 0 then
        insert into skus (org_id, sku, name, barcode, image_url)
        values (r.org_id, r.sku, coalesce(nullif(btrim(r.name), ''), r.sku), r.barcode, r.image_url)
        returning id into v_sku;
        insert into shiphero_links (sku_id, org_id, shiphero_sku, how) values (v_sku, r.org_id, r.sku_key, 'created');
        insert into inventory_moves (org_id, sku_id, qty, reason, ref_type, note)
        values (r.org_id, v_sku, r.on_hand, 'receive', 'shiphero', 'Received in ShipHero');
        n_created := n_created + 1;
      end if;
      continue;
    end if;

    select coalesce(sum(m.qty), 0)::integer into v_on from inventory_moves m where m.sku_id = v_sku;

    if not v_follow then
      if r.on_hand > 0 and (v_on = r.on_hand or (v_on = 0 and v_how in ('code', 'barcode'))) then
        insert into shiphero_links (sku_id, org_id, shiphero_sku, how) values (v_sku, r.org_id, r.sku_key, v_how)
        on conflict (sku_id) do update set following = true;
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
  return jsonb_build_object('created', n_created, 'linked', n_linked, 'moved', n_moved, 'pictures', n_pics, 'left_alone', n_left);
end $$;

revoke all on function public.shiphero_apply(uuid) from public, anon, authenticated;
grant execute on function public.shiphero_apply(uuid) to service_role;

-- Staff: portal items whose count differs from ShipHero's and that do not follow ShipHero (left as they are).
create or replace view public.v_shiphero_differences with (security_invoker = true) as
select l.org_id, l.sku_id, l.sku, l.name, l.on_hand as portal_on_hand, h.on_hand as shiphero_on_hand, h.sku_key as shiphero_sku
from public.inventory_levels l
left join public.shiphero_links k on k.sku_id = l.sku_id
join (select org_id, lower(sku) as sku_key, sum(on_hand)::integer as on_hand from public.shiphero_inventory group by org_id, lower(sku)) h
  on h.org_id = l.org_id and h.sku_key = coalesce(k.shiphero_sku, lower(l.sku))
where is_shipbay() and coalesce(k.following, false) = false and l.on_hand <> h.on_hand;

-- Two Vinyl Moon items were renamed in the portal after ShipHero took the old item number; tie them so no duplicate appears.
insert into public.shiphero_links (sku_id, org_id, shiphero_sku, how, following)
select s.id, s.org_id, v.shiphero_sku, 'manual', false
from (values ('sjowgren-ST-VM', 'sjowgren'), ('vm135-booklets', 'vm135-mailers')) as v(portal_sku, shiphero_sku)
join public.skus s on s.org_id = 'b00c40ce-d8b1-4166-b148-54c10b857c88' and s.sku = v.portal_sku
on conflict do nothing;
