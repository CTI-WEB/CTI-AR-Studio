-- ============================================================
-- CTI AR Studio - Target MindAR por proyecto
-- Ejecutar COMPLETO en: Supabase Dashboard > SQL Editor
-- ============================================================

-- 1) Columna que guarda la URL pública del archivo .mind
alter table public.projects
  add column if not exists target_src text;

-- 2) Bucket público para los archivos .mind
insert into storage.buckets (id, name, public, file_size_limit)
values ('ar-targets', 'ar-targets', true, 52428800)
on conflict (id) do update
  set public = true,
      file_size_limit = 52428800;

-- 3) Políticas de Storage (prototipo sin login)
drop policy if exists "ar_targets_public_read" on storage.objects;
create policy "ar_targets_public_read"
  on storage.objects for select
  using (bucket_id = 'ar-targets');

drop policy if exists "ar_targets_anon_insert" on storage.objects;
create policy "ar_targets_anon_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id = 'ar-targets');

drop policy if exists "ar_targets_anon_update" on storage.objects;
create policy "ar_targets_anon_update"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id = 'ar-targets')
  with check (bucket_id = 'ar-targets');

drop policy if exists "ar_targets_anon_delete" on storage.objects;
create policy "ar_targets_anon_delete"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = 'ar-targets');

-- 4) Recargar la caché de esquema de PostgREST
notify pgrst, 'reload schema';
