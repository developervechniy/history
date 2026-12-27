-- HISTORY CLASSROOM PICKER — Supabase setup
-- Run this entire file once in Supabase Dashboard → SQL Editor → New query.
-- It creates a public read-only classroom state, a protected admin list,
-- an admin-only save function, and a server-side weighted draw function.

create table if not exists public.classroom_state (
  id smallint primary key check (id = 1),
  payload jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid null references auth.users(id) on delete set null
);

create table if not exists public.classroom_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.classroom_state enable row level security;
alter table public.classroom_admins enable row level security;

-- Everyone may read the public class data so the projector/browser can show it.
-- Nobody can write directly to the table through the Data API.
drop policy if exists "classroom state is readable" on public.classroom_state;
create policy "classroom state is readable"
  on public.classroom_state
  for select
  to anon, authenticated
  using (true);

grant select on public.classroom_state to anon, authenticated;
revoke insert, update, delete on public.classroom_state from anon, authenticated;
revoke all on public.classroom_admins from anon, authenticated;

-- Add the class roster once. IDs are stable and match js/config.js.
insert into public.classroom_state (id, payload)
values (
  1,
  jsonb_build_object(
    'students', jsonb_build_array(
      jsonb_build_object('id','annenkov','name','Анненков','weight',1),
      jsonb_build_object('id','bazeva','name','Базева','weight',1),
      jsonb_build_object('id','belov','name','Белов','weight',1),
      jsonb_build_object('id','blinov','name','Блинов','weight',1),
      jsonb_build_object('id','greshnyakova','name','Грешнякова','weight',1),
      jsonb_build_object('id','dunichev','name','Дуничев','weight',1),
      jsonb_build_object('id','lyapina','name','Ляпина','weight',1),
      jsonb_build_object('id','surkova','name','Суркова','weight',1),
      jsonb_build_object('id','sazonov','name','Сазонов','weight',1),
      jsonb_build_object('id','popov','name','Попов','weight',1),
      jsonb_build_object('id','semenkin','name','Семенкин','weight',1),
      jsonb_build_object('id','savrasov','name','Саврасов','weight',1),
      jsonb_build_object('id','sergatskiy','name','Сергацкий','weight',1),
      jsonb_build_object('id','khusyainov','name','Хусяинов','weight',1),
      jsonb_build_object('id','ulyanin','name','Ульянин','weight',1),
      jsonb_build_object('id','khairova','name','Хайрова','weight',1),
      jsonb_build_object('id','shcherbakov','name','Щербаков','weight',1)
    ),
    'absent', '[]'::jsonb,
    'history', '[]'::jsonb,
    'lastResult', ''
  )
)
on conflict (id) do nothing;

-- Helper functions live in a non-exposed schema. Public RPC wrappers below are invoker functions.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated;

-- Check the current user's admin membership. The membership table itself stays private.
create or replace function private.is_classroom_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.classroom_admins
    where user_id = (select auth.uid())
  );
$$;

revoke all on function private.is_classroom_admin() from public;
grant execute on function private.is_classroom_admin() to authenticated;

create or replace function public.is_classroom_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.is_classroom_admin();
$$;

revoke all on function public.is_classroom_admin() from public;
grant execute on function public.is_classroom_admin() to authenticated;

-- Save the full admin-managed state. Only user IDs listed in classroom_admins can call it.
create or replace function private.save_classroom_state(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_student jsonb;
  v_weight numeric;
begin
  if (select auth.uid()) is null or not private.is_classroom_admin() then
    raise exception 'admin_required' using errcode = '42501';
  end if;

  if p_payload is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or jsonb_typeof(p_payload->'students') is distinct from 'array'
     or jsonb_typeof(p_payload->'absent') is distinct from 'array'
     or jsonb_typeof(p_payload->'history') is distinct from 'array' then
    raise exception 'invalid_state_payload' using errcode = '22023';
  end if;

  if jsonb_array_length(p_payload->'students') > 100 then
    raise exception 'too_many_students' using errcode = '22023';
  end if;

  for v_student in select value from jsonb_array_elements(p_payload->'students') as items(value)
  loop
    if coalesce(v_student->>'id','') = '' or coalesce(v_student->>'name','') = '' then
      raise exception 'invalid_student' using errcode = '22023';
    end if;
    begin
      v_weight := coalesce((v_student->>'weight')::numeric, 0);
    exception when others then
      raise exception 'invalid_student_weight' using errcode = '22023';
    end;
    if v_weight < 0 or v_weight > 100 then
      raise exception 'student_weight_out_of_range' using errcode = '22023';
    end if;
  end loop;

  update public.classroom_state
  set payload = p_payload,
      updated_at = now(),
      updated_by = (select auth.uid())
  where id = 1;

  if not found then
    raise exception 'classroom_state_missing' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function private.save_classroom_state(jsonb) from public;
grant execute on function private.save_classroom_state(jsonb) to authenticated;

create or replace function public.save_classroom_state(p_payload jsonb)
returns void
language sql
set search_path = ''
as $$
  select private.save_classroom_state(p_payload);
$$;

revoke all on function public.save_classroom_state(jsonb) from public;
grant execute on function public.save_classroom_state(jsonb) to authenticated;

-- Draw on the server so every device uses the exact same weights and absence list.
-- The draw is atomic: it also updates the shared result history in the same transaction.
create or replace function private.draw_classroom_student()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_student jsonb;
  v_weight numeric;
  v_total numeric := 0;
  v_roll numeric;
  v_history jsonb;
  v_now_ms bigint;
begin
  select payload
  into v_payload
  from public.classroom_state
  where id = 1
  for update;

  if not found then
    raise exception 'classroom_state_missing' using errcode = 'P0002';
  end if;

  select coalesce(sum((item->>'weight')::numeric), 0)
  into v_total
  from jsonb_array_elements(v_payload->'students') as rows(item)
  where not (coalesce(v_payload->'absent', '[]'::jsonb) @> jsonb_build_array(item->>'id'))
    and coalesce((item->>'weight')::numeric, 0) > 0;

  if v_total <= 0 then
    raise exception 'no_available_students' using errcode = '22023';
  end if;

  v_roll := random()::numeric * v_total;

  for v_student in
    select item
    from jsonb_array_elements(v_payload->'students') as rows(item)
    where not (coalesce(v_payload->'absent', '[]'::jsonb) @> jsonb_build_array(item->>'id'))
      and coalesce((item->>'weight')::numeric, 0) > 0
  loop
    v_weight := (v_student->>'weight')::numeric;
    v_roll := v_roll - v_weight;
    if v_roll < 0 then
      exit;
    end if;
  end loop;

  if v_student is null then
    raise exception 'draw_failed' using errcode = 'P0001';
  end if;

  v_now_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_history := jsonb_build_array(
    jsonb_build_object('name', v_student->>'name', 'time', v_now_ms)
  ) || coalesce(v_payload->'history', '[]'::jsonb);

  select coalesce(jsonb_agg(entry order by ordinality), '[]'::jsonb)
  into v_history
  from jsonb_array_elements(v_history) with ordinality as history_rows(entry, ordinality)
  where ordinality <= 12;

  v_payload := jsonb_set(v_payload, '{history}', v_history, true);
  v_payload := jsonb_set(v_payload, '{lastResult}', to_jsonb(v_student->>'name'), true);

  update public.classroom_state
  set payload = v_payload,
      updated_at = now(),
      updated_by = null
  where id = 1;

  return jsonb_build_object('winner', v_student, 'payload', v_payload);
end;
$$;

revoke all on function private.draw_classroom_student() from public;
grant execute on function private.draw_classroom_student() to anon, authenticated;

create or replace function public.draw_classroom_student()
returns jsonb
language sql
set search_path = ''
as $$
  select private.draw_classroom_student();
$$;

revoke all on function public.draw_classroom_student() from public;
grant execute on function public.draw_classroom_student() to anon, authenticated;

-- Turn on Realtime for the shared row. Safe to re-run if already added.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'classroom_state'
  ) then
    alter publication supabase_realtime add table public.classroom_state;
  end if;
end;
$$;

alter table public.classroom_state replica identity full;

-- After creating your Supabase Auth user, run this separately with your email:
-- insert into public.classroom_admins (user_id)
-- select id from auth.users where lower(email) = lower('you@example.com')
-- on conflict do nothing;
