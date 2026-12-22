-- Prep station logins (Derek, 2026-12-22): one email + password login that stays signed in on a shared computer in the prep area
-- and opens only with its 6-digit PIN. Good for the dashboard (its own read-only pages) and the warehouse screens, nothing else.
-- The PIN is enforced here, not only on the screen: until this browser session has been opened with the PIN, station_board() and the
-- `wms` function refuse it, so the password alone shows nothing. No row-level policy names prep_station, so tables stay closed to it.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('shipbay_admin', 'shipbay_staff', 'shipbay_sales', 'shipbay_setter', 'client_admin', 'client_user', 'wms_employee', 'prep_station'));

alter table public.wms_pins add column if not exists lock_after_min int not null default 10 check (lock_after_min between 1 and 240);

create table if not exists public.station_sessions (
  session_id uuid primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  open_until timestamptz not null,
  opened_at timestamptz not null default now()
);
create index if not exists station_sessions_user on public.station_sessions(user_id);
alter table public.station_sessions enable row level security;
revoke all on public.station_sessions from anon, authenticated;

create or replace function public.station_me() returns uuid language sql stable security definer set search_path = public as $$
  select id from profiles where id = auth.uid() and role = 'prep_station' and active is not false $$;
create or replace function public.station_sid() returns uuid language sql stable set search_path = public as $$
  select nullif(auth.jwt() ->> 'session_id', '')::uuid $$;

create or replace function public.station_state() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare u uuid := station_me(); w wms_pins; s station_sessions; begin
  if u is null then return jsonb_build_object('station', false); end if;
  select * into w from wms_pins where user_id = u;
  select * into s from station_sessions where session_id = station_sid() and user_id = u;
  return jsonb_build_object('station', true, 'has_pin', w.user_id is not null, 'open', coalesce(s.open_until > now(), false), 'lock_after_min', coalesce(w.lock_after_min, 10));
end $$;

-- five wrong PINs lock the station for 15 minutes, same rule as the employee PINs
create or replace function public.station_unlock(p_pin text) returns jsonb language plpgsql security definer set search_path = public as $$
declare u uuid := station_me(); sid uuid := station_sid(); w wms_pins; begin
  if u is null or sid is null then return jsonb_build_object('ok', false, 'error', 'This login is switched off.'); end if;
  select * into w from wms_pins where user_id = u for update;
  if w.user_id is null then return jsonb_build_object('ok', false, 'error', 'No PIN has been set for this station. An admin sets it under Admin, Staff.'); end if;
  if w.locked_until is not null and w.locked_until > now() then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many wrong PINs. Try again in ' || ceil(extract(epoch from (w.locked_until - now())) / 60)::int || ' min, or have an admin set a new PIN.');
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' or w.pin_hash is distinct from extensions.crypt(p_pin, w.pin_hash) then
    update wms_pins set failed = case when failed + 1 >= 5 then 0 else failed + 1 end,
                        locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else null end where user_id = u;
    if w.failed + 1 >= 5 then return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many wrong PINs. Try again in 15 min, or have an admin set a new PIN.'); end if;
    return jsonb_build_object('ok', false, 'error', 'Wrong PIN. ' || (4 - w.failed) || ' more ' || case when w.failed = 3 then 'try' else 'tries' end || ' before it locks for 15 minutes.');
  end if;
  update wms_pins set failed = 0, locked_until = null, last_login_at = now() where user_id = u;
  update profiles set last_seen_at = now() where id = u;
  insert into station_sessions(session_id, user_id, open_until) values (sid, u, now() + make_interval(mins => w.lock_after_min + 1))
    on conflict (session_id) do update set user_id = excluded.user_id, open_until = excluded.open_until, opened_at = now();
  return jsonb_build_object('ok', true, 'lock_after_min', w.lock_after_min);
end $$;

create or replace function public.station_lock() returns void language sql security definer set search_path = public as $$
  update station_sessions set open_until = now() where session_id = station_sid() and user_id = auth.uid() $$;

-- is this session open? if so keep it open for another full idle period. Called by the `wms` function and by station_board().
create or replace function public.station_gate(p_user uuid, p_session uuid) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update station_sessions s set open_until = greatest(s.open_until, now() + make_interval(mins => w.lock_after_min + 1))
    from wms_pins w, profiles p
   where s.session_id = p_session and s.user_id = p_user and s.open_until > now() and w.user_id = p_user
     and p.id = p_user and p.role = 'prep_station' and p.active is not false;
  return found;
end $$;
create or replace function public.station_touch() returns boolean language sql security definer set search_path = public as $$
  select station_gate(auth.uid(), station_sid()) $$;

-- a new PIN shuts every open screen of that login
create or replace function public.wms_set_pin(p_user uuid, p_pin text) returns void language plpgsql security definer set search_path = public as $$
begin
  if p_pin !~ '^[0-9]{6}$' then raise exception 'The PIN is 6 digits.'; end if;
  insert into wms_pins (user_id, pin_hash) values (p_user, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, failed = 0, locked_until = null, updated_at = now();
  update station_sessions set open_until = now() where user_id = p_user;
end $$;

-- what a station sees on the dashboard: deliveries, stock and drops for the live clients. No prices, billing, contacts, orders or addresses.
create or replace function public.station_board() returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; begin
  if not station_gate(auth.uid(), station_sid()) then return jsonb_build_object('ok', false, 'locked', true); end if;
  with c as (select a.org_id, a.customer_account_id, o.name from shiphero_accounts a join orgs o on o.id = a.org_id where a.active)
  select jsonb_build_object('ok', true,
    'clients', coalesce((select jsonb_agg(jsonb_build_object('id', org_id, 'name', name) order by name) from c), '[]'),
    'deliveries', coalesce((select jsonb_agg(d order by d.done, d.expected_at nulls last, d.received_at desc) from (
      select i.id, i.org_id, c.name client, i.reference, i.status, (i.status = 'received') done, i.expected_at, i.received_at, i.carrier, i.tracking, i.pallets, i.cartons,
        (select coalesce(jsonb_agg(jsonb_build_object('sku', s.sku, 'name', s.name, 'expected', l.qty_expected, 'received', l.qty_received, 'per_case', coalesce(l.units_per_case, s.units_per_case)) order by s.name), '[]')
           from inbound_lines l join skus s on s.id = l.sku_id where l.inbound_id = i.id) lines
      from inbound_shipments i join c on c.org_id = i.org_id
      where i.status not in ('cancelled') and (i.status <> 'received' or i.received_at > now() - interval '14 days')) d), '[]'),
    'stock', coalesce((select jsonb_agg(jsonb_build_object('id', v.sku_id, 'org_id', v.org_id, 'sku', v.sku, 'name', v.name, 'on_hand', v.on_hand, 'per_case', s.units_per_case, 'assembled', s.assembled, 'image', s.image_url, 'bin', h.bin) order by v.name)
      from inventory_levels v join c on c.org_id = v.org_id join skus s on s.id = v.sku_id
      left join lateral (select bin from shiphero_inventory x where x.org_id = v.org_id and x.sku = coalesce(s.shiphero_sku, s.sku) limit 1) h on true
      where v.active and v.on_hand > 0), '[]'),
    'drops', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'org_id', c.org_id, 'client', c.name, 'label', d.label, 'qty', d.qty,
        'packed', (select coalesce(sum(l.qty), 0) from wms_log l where l.drop_id = d.id and l.action = 'pack' and l.status = 'done' and l.undone_at is null)) order by d.id)
      from wms_drops d join c on c.customer_account_id = d.account where d.active), '[]')) into r;
  return r;
end $$;

revoke all on function public.station_me(), public.station_sid(), public.station_state(), public.station_unlock(text), public.station_lock(), public.station_gate(uuid, uuid), public.station_touch(), public.station_board(), public.wms_set_pin(uuid, text) from public, anon, authenticated;
grant execute on function public.station_state(), public.station_unlock(text), public.station_lock(), public.station_touch(), public.station_board() to authenticated;
grant execute on function public.station_sid() to authenticated;
grant execute on function public.station_gate(uuid, uuid), public.wms_set_pin(uuid, text) to service_role;
