-- ============================================================
-- CTI AR Studio - Plantillas de proyectos
-- Ejecutar COMPLETO en: Supabase Dashboard > SQL Editor
-- ============================================================

-- 1) Columna que marca un proyecto como plantilla reutilizable
alter table public.projects
  add column if not exists is_template boolean not null default false;

-- 2) Índice parcial para listar plantillas rápidamente
create index if not exists projects_is_template_idx
  on public.projects (created_at desc)
  where is_template = true;

-- 3) Recargar la caché de esquema de PostgREST
notify pgrst, 'reload schema';
