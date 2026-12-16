-- A SKU is either a product the brand sells or packaging we hold for it (shipping boxes and the like).
-- Packaging shows in its own group on the client Products page and is left out of the units on hand total.
alter table public.skus add column if not exists kind text not null default 'product';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'skus_kind_check') then
    alter table public.skus add constraint skus_kind_check check (kind in ('product', 'packaging'));
  end if;
end $$;
