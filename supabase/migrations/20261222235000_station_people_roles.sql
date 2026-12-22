-- People and roles on the prep stations (Derek, 2026-12-22). A station is a signed-in computer (role prep_station); a person opens it with
-- their own 6-digit PIN, and what they can do comes from their role: warehouse manager or packer. Admin settings, Prep stations.
-- A station can also have one shared PIN: it opens as a packer under the station's name.
alter table public.wms_pins alter column pin_hash drop not null;

create table if not exists public.station_roles (
  role text primary key check (role in ('manager', 'packer')),
  can text[] not null default '{}' check (can <@ array['receive','scan','pack','move','close','products','undo_any']),
  updated_at timestamptz not null default now()
);
insert into public.station_roles(role, can) values ('manager', array['receive','scan','pack','move','close','products','undo_any']), ('packer', array['scan','pack']) on conflict (role) do nothing;

create table if not exists public.station_people (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  role text not null references public.station_roles(role),
  station_ids uuid[],              -- null = every station
  pin_hash text not null,
  active boolean not null default true,
  last_open_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.station_roles enable row level security;
alter table public.station_people enable row level security;
revoke all on public.station_roles, public.station_people from anon, authenticated;
alter table public.station_sessions add column if not exists person_id uuid references public.station_people(id) on delete cascade;
alter table public.wms_log add column if not exists person_id uuid;

create or replace function public.station_allows(p_person station_people, p_station uuid) returns boolean language sql immutable set search_path = public as $$
  select p_person.active and (p_person.station_ids is null or p_station = any(p_person.station_ids)) $$;

-- open for this session? keeps it open for another idle period. A person switched off, or taken off this station, is shut out at once.
create or replace function public.station_gate(p_user uuid, p_session uuid) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update station_sessions s set open_until = greatest(s.open_until, now() + make_interval(mins => w.lock_after_min + 1))
    from wms_pins w, profiles p
   where s.session_id = p_session and s.user_id = p_user and s.open_until > now() and w.user_id = p_user
     and p.id = p_user and p.role = 'prep_station' and p.active is not false
     and case when s.person_id is null then w.pin_hash is not null
              else exists (select 1 from station_people x where x.id = s.person_id and station_allows(x, p_user)) end;
  return found;
end $$;

create or replace function public.station_card(p_user uuid, p_person uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('person_id', x.id, 'person', coalesce(x.name, p.full_name, p.email), 'role', coalesce(x.role, 'packer'), 'shared', x.id is null,
    'can', to_jsonb((select r.can from station_roles r where r.role = coalesce(x.role, 'packer'))))
  from profiles p left join station_people x on x.id = p_person where p.id = p_user $$;

-- for the wms function: who has this screen open, or null when it is locked
create or replace function public.station_who(p_user uuid, p_session uuid) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not station_gate(p_user, p_session) then return null; end if;
  return (select station_card(p_user, s.person_id) from station_sessions s where s.session_id = p_session);
end $$;

create or replace function public.station_state() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare u uuid := station_me(); w wms_pins; s station_sessions; o boolean; begin
  if u is null then return jsonb_build_object('station', false); end if;
  select * into w from wms_pins where user_id = u;
  select * into s from station_sessions where session_id = station_sid() and user_id = u;
  o := coalesce(s.open_until > now(), false) and case when s.person_id is null then w.pin_hash is not null
       else exists (select 1 from station_people x where x.id = s.person_id and station_allows(x, u)) end;
  return jsonb_build_object('station', true, 'open', o, 'lock_after_min', coalesce(w.lock_after_min, 10),
    'has_pin', w.pin_hash is not null or exists (select 1 from station_people x where station_allows(x, u)))
    || case when o then station_card(u, s.person_id) else '{}'::jsonb end;
end $$;

create or replace function public.station_unlock(p_pin text) returns jsonb language plpgsql security definer set search_path = public as $$
declare u uuid := station_me(); sid uuid := station_sid(); w wms_pins; x station_people; hit boolean := false; begin
  if u is null or sid is null then return jsonb_build_object('ok', false, 'error', 'This login is switched off.'); end if;
  insert into wms_pins(user_id) values (u) on conflict (user_id) do nothing;
  select * into w from wms_pins where user_id = u for update;
  if w.pin_hash is null and not exists (select 1 from station_people z where station_allows(z, u)) then
    return jsonb_build_object('ok', false, 'error', 'Nobody has a PIN for this station yet. An admin adds people under Admin, Prep stations.'); end if;
  if w.locked_until is not null and w.locked_until > now() then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many wrong PINs. Try again in ' || ceil(extract(epoch from (w.locked_until - now())) / 60)::int || ' min, or have an admin unlock this station.');
  end if;
  if coalesce(p_pin, '') ~ '^[0-9]{6}$' then
    select z.* into x from station_people z where station_allows(z, u) and z.pin_hash = extensions.crypt(p_pin, z.pin_hash) limit 1;
    hit := x.id is not null or coalesce(w.pin_hash = extensions.crypt(p_pin, w.pin_hash), false);
  end if;
  if not hit then
    update wms_pins set failed = case when failed + 1 >= 5 then 0 else failed + 1 end,
                        locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else null end where user_id = u;
    if w.failed + 1 >= 5 then return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many wrong PINs. Try again in 15 min, or have an admin unlock this station.'); end if;
    return jsonb_build_object('ok', false, 'error', 'Wrong PIN. ' || (4 - w.failed) || ' more ' || case when w.failed = 3 then 'try' else 'tries' end || ' before it locks for 15 minutes.');
  end if;
  update wms_pins set failed = 0, locked_until = null, last_login_at = now() where user_id = u;
  update profiles set last_seen_at = now() where id = u;
  if x.id is not null then update station_people set last_open_at = now() where id = x.id; end if;
  insert into station_sessions(session_id, user_id, person_id, open_until) values (sid, u, x.id, now() + make_interval(mins => w.lock_after_min + 1))
    on conflict (session_id) do update set user_id = excluded.user_id, person_id = excluded.person_id, open_until = excluded.open_until, opened_at = now();
  return jsonb_build_object('ok', true, 'lock_after_min', w.lock_after_min) || station_card(u, x.id);
end $$;

-- ---------- Admin settings, Prep stations (ShipBay admins only). No PIN or hash is ever returned. ----------
create or replace function public.station_admin_list() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not _is_shipbay_admin() then raise exception 'Only shipbay admins can manage prep stations.' using errcode = '42501'; end if;
  return jsonb_build_object(
    'stations', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email, 'active', p.active is not false, 'lock_after_min', coalesce(w.lock_after_min, 10),
        'shared_pin', w.pin_hash is not null, 'locked', coalesce(w.locked_until > now(), false), 'last_open_at', w.last_login_at) order by p.full_name) from profiles p left join wms_pins w on w.user_id = p.id where p.role = 'prep_station'), '[]'),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'role', x.role, 'station_ids', x.station_ids, 'active', x.active, 'last_open_at', x.last_open_at) order by x.active desc, x.name) from station_people x), '[]'),
    'roles', (select jsonb_object_agg(role, can) from station_roles));
end $$;

create or replace function public.station_person_save(p_id uuid, p_name text, p_role text, p_stations uuid[], p_pin text, p_active boolean) returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid := p_id; h text; begin
  if not _is_shipbay_admin() then raise exception 'Only shipbay admins can manage prep stations.' using errcode = '42501'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'Enter the person''s name.'; end if;
  if p_role is null or p_role not in ('manager', 'packer') then raise exception 'Pick a role.'; end if;
  if p_stations is not null and cardinality(p_stations) = 0 then raise exception 'Pick at least one station.'; end if;
  if p_id is null and coalesce(p_pin, '') = '' then raise exception 'Give them a PIN.'; end if;
  if coalesce(p_pin, '') <> '' then
    if p_pin !~ '^[0-9]{6}$' then raise exception 'The PIN is 6 digits.'; end if;
    if exists (select 1 from station_people z where z.id is distinct from p_id and z.pin_hash = extensions.crypt(p_pin, z.pin_hash))
       or exists (select 1 from wms_pins w join profiles p on p.id = w.user_id and p.role = 'prep_station' where w.pin_hash = extensions.crypt(p_pin, w.pin_hash)) then
      raise exception 'That PIN is already in use. Pick another.'; end if;
    h := extensions.crypt(p_pin, extensions.gen_salt('bf', 8));
  end if;
  if p_id is null then
    insert into station_people(name, role, station_ids, pin_hash, active) values (btrim(p_name), p_role, p_stations, h, coalesce(p_active, true)) returning id into v;
  else
    update station_people set name = btrim(p_name), role = p_role, station_ids = p_stations, active = coalesce(p_active, active), pin_hash = coalesce(h, pin_hash) where id = p_id;
    if not found then raise exception 'That person is no longer on the list.'; end if;
    if h is not null then update station_sessions set open_until = now() where person_id = p_id; end if;
  end if;
  return v;
end $$;

create or replace function public.station_role_save(p_role text, p_can text[]) returns void language plpgsql security definer set search_path = public as $$
begin
  if not _is_shipbay_admin() then raise exception 'Only shipbay admins can manage prep stations.' using errcode = '42501'; end if;
  update station_roles set can = coalesce(p_can, '{}'), updated_at = now() where role = p_role;
  if not found then raise exception 'No such role.'; end if;
end $$;

-- p_shared_pin: null keeps it, '' takes it away, six digits set it. Also clears a wrong-PIN lock.
create or replace function public.station_save(p_station uuid, p_lock int, p_shared_pin text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not _is_shipbay_admin() then raise exception 'Only shipbay admins can manage prep stations.' using errcode = '42501'; end if;
  if not exists (select 1 from profiles where id = p_station and role = 'prep_station') then raise exception 'That login is not a prep station.'; end if;
  if coalesce(p_shared_pin, '') <> '' then
    if p_shared_pin !~ '^[0-9]{6}$' then raise exception 'The PIN is 6 digits.'; end if;
    if exists (select 1 from station_people z where z.pin_hash = extensions.crypt(p_shared_pin, z.pin_hash)) then raise exception 'That PIN is already in use. Pick another.'; end if;
    perform wms_set_pin(p_station, p_shared_pin);
  end if;
  insert into wms_pins(user_id) values (p_station) on conflict (user_id) do nothing;
  update wms_pins set lock_after_min = coalesce(p_lock, lock_after_min), failed = 0, locked_until = null, pin_hash = case when p_shared_pin = '' then null else pin_hash end where user_id = p_station;
end $$;

revoke all on function public.station_allows(station_people, uuid), public.station_card(uuid, uuid), public.station_who(uuid, uuid), public.station_gate(uuid, uuid), public.station_admin_list(), public.station_person_save(uuid, text, text, uuid[], text, boolean), public.station_role_save(text, text[]), public.station_save(uuid, int, text) from public, anon, authenticated;
grant execute on function public.station_who(uuid, uuid), public.station_gate(uuid, uuid), public.station_card(uuid, uuid), public.station_allows(station_people, uuid) to service_role;
grant execute on function public.station_admin_list(), public.station_person_save(uuid, text, text, uuid[], text, boolean), public.station_role_save(text, text[]), public.station_save(uuid, int, text) to authenticated;
