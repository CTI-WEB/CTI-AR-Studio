-- ============================================================
-- CTI AR Studio - Columna has_assets en projects
-- Ejecutar COMPLETO en: Supabase Dashboard > SQL Editor
--
-- Permite al Dashboard saber si un proyecto tiene assets subidos sin
-- listar los buckets de Storage por cada proyecto.
-- ============================================================

-- 1) Columna booleana con valor por defecto false
alter table public.projects
  add column if not exists has_assets boolean not null default false;

-- 2) Rellenar proyectos existentes que ya referencian archivos en Storage
update public.projects
set has_assets = true
where has_assets = false
  and (
    coalesce(scene_data::text, '') ilike '%/storage/v1/object/%'
    or coalesce(brand_logo_url, '') ilike '%/storage/v1/object/%'
  );

-- 3) Recargar la caché de esquema de PostgREST
notify pgrst, 'reload schema';
