-- Product pictures (2026-12-16). A private bucket; files live under <org id>/<file> and the path is kept on skus.image_url.
-- ShipBay staff add and change pictures (staff SKUs page); a brand's own logins can only read their org's folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-photos', 'product-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'product-photos staff all') then
    create policy "product-photos staff all" on storage.objects for all
      using (bucket_id = 'product-photos' and is_shipbay()) with check (bucket_id = 'product-photos' and is_shipbay());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'product-photos own org read') then
    create policy "product-photos own org read" on storage.objects for select
      using (bucket_id = 'product-photos' and (storage.foldername(name))[1] = (current_org_id())::text);
  end if;
end $$;
