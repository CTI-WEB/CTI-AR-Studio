-- ============================================================
-- CTI AR Studio - Propiedad de proyectos por usuario (Supabase Auth)
-- Ejecutar en: Supabase Dashboard > SQL Editor > New query
--
-- Añade `projects.user_id`, lo enlaza con auth.users y crea el índice
-- usado por las consultas del Dashboard:
--   .from('projects').select('*').eq('user_id', user.id)
-- ============================================================

alter table public.projects
  add column if not exists user_id uuid;

-- Default auth.uid(): si el cliente no envía user_id, la fila queda
-- asociada al usuario autenticado que hace el insert.
alter table public.projects
  alter column user_id set default auth.uid();

-- FK opcional (se ignora si ya existe una con otro nombre).
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.projects'::regclass
      and conname = 'projects_user_id_fkey'
  ) then
    alter table public.projects
      add constraint projects_user_id_fkey
      foreign key (user_id) references auth.users (id) on delete set null;
  end if;
end
$$;

create index if not exists projects_user_id_created_at_idx
  on public.projects (user_id, created_at desc);

-- Las políticas RLS abiertas existentes (prototipo/Player público) se
-- mantienen para no romper el acceso anónimo del Player. El filtrado por
-- propietario se realiza en las consultas del Dashboard/Proyectos.
