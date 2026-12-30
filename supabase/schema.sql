-- ============================================================
-- CTI AR Studio - Esquema de persistencia (Supabase / PostgreSQL)
-- Ejecutar en: Supabase Dashboard > SQL Editor > New query
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid default auth.uid() references auth.users (id) on delete set null,
  name        text not null,
  scene_data  jsonb not null default '[]'::jsonb,
  target_src  text,
  is_template boolean not null default false,
  has_assets  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists projects_created_at_idx
  on public.projects (created_at desc);

create index if not exists projects_user_id_created_at_idx
  on public.projects (user_id, created_at desc);

-- Row Level Security
alter table public.projects enable row level security;

-- NOTA: estas políticas son abiertas para el rol anon (prototipo sin login).
-- Si añades autenticación, reemplázalas por políticas basadas en auth.uid().
drop policy if exists "projects_select_public" on public.projects;
create policy "projects_select_public"
  on public.projects for select
  using (true);

drop policy if exists "projects_insert_public" on public.projects;
create policy "projects_insert_public"
  on public.projects for insert
  with check (true);

drop policy if exists "projects_update_public" on public.projects;
create policy "projects_update_public"
  on public.projects for update
  using (true)
  with check (true);

drop policy if exists "projects_delete_public" on public.projects;
create policy "projects_delete_public"
  on public.projects for delete
  using (true);

grant select, insert, update, delete on public.projects to anon, authenticated;

-- Mantener updated_at sincronizado en cada update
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

-- ============================================================
-- Storage para targets MindAR (.mind) y assets (imágenes/videos)
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit)
values
  ('ar-targets', 'ar-targets', true, 52428800),
  ('ar-assets', 'ar-assets', true, 52428800)
on conflict (id) do update
  set public = true,
      file_size_limit = 52428800;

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
