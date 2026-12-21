-- ============================================================
-- CTI AR Studio - Bucket de assets (imágenes y videos)
-- Ejecutar COMPLETO en: Supabase Dashboard > SQL Editor
-- ============================================================

-- 1) Buckets públicos: targets .mind y assets multimedia
insert into storage.buckets (id, name, public, file_size_limit)
values
  ('ar-targets', 'ar-targets', true, 52428800),
  ('ar-assets', 'ar-assets', true, 52428800)
on conflict (id) do update
  set public = true,
      file_size_limit = 52428800;

-- 2) Eliminar las políticas antiguas (solo cubrían ar-targets)
drop policy if exists "ar_targets_public_read" on storage.objects;
drop policy if exists "ar_targets_anon_insert" on storage.objects;
drop policy if exists "ar_targets_anon_update" on storage.objects;
drop policy if exists "ar_targets_anon_delete" on storage.objects;

-- 3) Políticas para ambos buckets (prototipo sin login)
drop policy if exists "ar_storage_public_read" on storage.objects;
create policy "ar_storage_public_read"
  on storage.objects for select
  using (bucket_id in ('ar-targets', 'ar-assets'));

drop policy if exists "ar_storage_anon_insert" on storage.objects;
create policy "ar_storage_anon_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id in ('ar-targets', 'ar-assets'));

drop policy if exists "ar_storage_anon_update" on storage.objects;
create policy "ar_storage_anon_update"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id in ('ar-targets', 'ar-assets'))
  with check (bucket_id in ('ar-targets', 'ar-assets'));

drop policy if exists "ar_storage_anon_delete" on storage.objects;
create policy "ar_storage_anon_delete"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id in ('ar-targets', 'ar-assets'));

-- 4) Recargar la caché de esquema de PostgREST
notify pgrst, 'reload schema';
