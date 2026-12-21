-- Deal setup portal (Derek, 2026-12-21): onboarding drops Paperwork and Shipping Label Access, gains the ShipHero client
-- login and a packing video; clients request freight quotes.

create or replace function public.ensure_onboarding(p_org_id uuid)
 returns void language sql security definer set search_path to 'public' as $function$
  insert into onboarding_tasks (org_id, key, label, phase, sort, kind, optional, accept) values
    (p_org_id, 'portal_login',     'Client Portal',                          'systems',   100, 'portal',      false, null),
    (p_org_id, 'shiphero_login',   'ShipHero client login',                  'systems',   105, 'shiphero',    false, null),
    (p_org_id, 'shopify_connected','Commerce Channel Access',                'systems',   120, 'integration', false, null),
    (p_org_id, 'sku_catalog',      'SKU Catalog',                            'inventory', 210, 'catalog',  false, null),
    (p_org_id, 'packaging_spec',   'Packaging spec',                         'inventory', 220, 'document', false, 'pdf,doc,image'),
    (p_org_id, 'returns_rules',    'Returns / exchange rules',               'inventory', 230, 'document', false, 'pdf,doc,image'),
    (p_org_id, 'packing_sops',     'Packing methods & general SOPs',         'inventory', 240, 'document', false, 'pdf,doc,image'),
    (p_org_id, 'packing_video',    'Packing video',                          'inventory', 242, 'document', true,  'video'),
    (p_org_id, 'packing_slip',     'Packing slip template',                  'inventory', 245, 'document', true,  'pdf,doc,image'),
    (p_org_id, 'inbound_scheduled','Initial inbound transfer',               'inventory', 250, 'schedule', false, null),
    (p_org_id, 'inbound_received', 'Initial inventory received & counted',   'inventory', 260, 'manual',   false, null),
    (p_org_id, 'test_orders',      'Test orders shipped end to end',         'go_live',   310, 'manual', false, null),
    (p_org_id, 'go_live_date',     'Go-live date set',                       'go_live',   320, 'manual', false, null),
    (p_org_id, 'go_live',          'Live — first real orders shipped',       'go_live',   330, 'manual', false, null)
  on conflict (org_id, key) do nothing;
$function$;

insert into onboarding_tasks (org_id, key, label, phase, sort, kind, optional, accept)
  select o.id, 'shiphero_login', 'ShipHero client login', 'systems', 105, 'shiphero', false, null from orgs o
  where exists (select 1 from onboarding_tasks t where t.org_id = o.id)
  on conflict (org_id, key) do nothing;
insert into onboarding_tasks (org_id, key, label, phase, sort, kind, optional, accept)
  select o.id, 'packing_video', 'Packing video', 'inventory', 242, 'document', true, 'video' from orgs o
  where exists (select 1 from onboarding_tasks t where t.org_id = o.id)
  on conflict (org_id, key) do nothing;

-- what ShipBay typed into ShipHero's new-client form, and what the login check found
alter table public.orgs add column if not exists shiphero_invite jsonb;

create table if not exists public.freight_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'quoted', 'accepted', 'booked', 'cancelled')),
  details jsonb not null default '{}'::jsonb,
  quote_amount numeric,
  quote_notes text,
  quote_path text,
  quoted_at timestamptz,
  emailed_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.freight_requests enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'freight_requests' and policyname = 'shipbay_all_freight_requests') then
    create policy shipbay_all_freight_requests on public.freight_requests for all using (is_shipbay()) with check (is_shipbay());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'freight_requests' and policyname = 'client_read_freight_requests') then
    create policy client_read_freight_requests on public.freight_requests for select using (org_id = current_org_id());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'freight_requests' and policyname = 'client_insert_freight_requests') then
    create policy client_insert_freight_requests on public.freight_requests for insert with check (org_id = current_org_id() and status = 'pending');
  end if;
end $$;
