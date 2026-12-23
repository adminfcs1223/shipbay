-- One shipment can arrive as pallets, mixed pallets and loose cartons together (Derek, 2026-12-22). pallets = one-product pallets.
alter table public.wms_receivals alter column kind drop not null,
  add column mixed_pallets int not null default 0 check (mixed_pallets >= 0), add column loose boolean not null default false, add column note text;
alter table public.wms_receival_cartons add column source text check (source in ('pallet','mixed','loose'));
update public.wms_receival_cartons c set source = r.kind from public.wms_receivals r where r.id = c.receival_id;
update public.wms_receivals set loose = (kind = 'loose'), mixed_pallets = case when kind = 'mixed' then pallets else 0 end, pallets = case when kind = 'pallet' then pallets else 0 end;
