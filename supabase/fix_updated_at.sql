-- ============================================================
-- CTI AR Studio - Arreglo de updated_at en public.projects
-- Ejecutar COMPLETO en: Supabase Dashboard > SQL Editor
-- ============================================================

-- 1) Añadir la columna si no existe (equivalente al ALTER TABLE pedido)
alter table public.projects
  add column if not exists updated_at timestamptz;

-- 2) Rellenar filas existentes antes de aplicar NOT NULL
update public.projects
   set updated_at = coalesce(updated_at, created_at, now())
 where updated_at is null;

-- 3) Dejar default now() y NOT NULL
alter table public.projects
  alter column updated_at set default now(),
  alter column updated_at set not null;

-- 4) Trigger para mantener updated_at actualizado (idempotente)
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row
  execute function public.set_updated_at();

-- 5) Recargar la caché de esquema de PostgREST
notify pgrst, 'reload schema';
