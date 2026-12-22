-- ============================================================
-- CTI AR Studio - Analíticas básicas de escaneos
-- Ejecutar COMPLETO en: Supabase Dashboard > SQL Editor
-- (después de schema.sql; es idempotente, se puede repetir)
-- ============================================================

-- 1) Contador acumulado de escaneos en cada proyecto
alter table public.projects
  add column if not exists scan_count integer not null default 0;

-- Salvaguarda por si la columna ya existía sin default o con nulos
update public.projects set scan_count = 0 where scan_count is null;
alter table public.projects alter column scan_count set default 0;
alter table public.projects alter column scan_count set not null;

-- 2) Historial de escaneos (últimos escaneos por proyecto)
create table if not exists public.project_analytics (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects(id) on delete cascade,
  scanned_at    timestamptz not null default now(),
  country_code  text
);

create index if not exists project_analytics_project_scanned_at_idx
  on public.project_analytics (project_id, scanned_at desc);

-- 3) RLS: lectura pública del historial y solo inserción desde el cliente
alter table public.project_analytics enable row level security;

drop policy if exists "project_analytics_public_read" on public.project_analytics;
create policy "project_analytics_public_read"
  on public.project_analytics for select
  using (true);

drop policy if exists "project_analytics_anon_insert" on public.project_analytics;
create policy "project_analytics_anon_insert"
  on public.project_analytics for insert
  to anon, authenticated
  with check (true);

grant select, insert on public.project_analytics to anon, authenticated;

-- 4) Función atómica: suma 1 a scan_count e inserta el registro.
--    Evita condiciones de carrera cuando dos personas escanean a la vez.
create or replace function public.record_project_scan(
  p_project_id uuid,
  p_country_code text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_country text;
begin
  v_country := upper(nullif(btrim(p_country_code), ''));
  if v_country is not null and v_country !~ '^[A-Z]{2}$' then
    v_country := null;
  end if;

  update public.projects
     set scan_count = coalesce(scan_count, 0) + 1
   where id = p_project_id
  returning scan_count into v_count;

  if v_count is null then
    return null; -- proyecto inexistente: no crear analítica huérfana
  end if;

  insert into public.project_analytics (project_id, country_code)
  values (p_project_id, v_country);

  return v_count;
end;
$$;

revoke all on function public.record_project_scan(uuid, text) from public;
grant execute on function public.record_project_scan(uuid, text) to anon, authenticated;

-- 5) Evitar que contar un escaneo modifique updated_at del proyecto
--    (solo se actualiza cuando cambian otros campos).
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  if (to_jsonb(new) - 'scan_count' - 'updated_at')
     is not distinct from (to_jsonb(old) - 'scan_count' - 'updated_at') then
    new.updated_at = old.updated_at;
  else
    new.updated_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row
  execute function public.set_updated_at();

-- 6) Recargar la caché de esquema de PostgREST
notify pgrst, 'reload schema';
