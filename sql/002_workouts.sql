-- Workouts, saved templates, flexible weight labels and exercise photos.
-- Run once in Supabase: SQL Editor -> New query -> paste all of this -> Run.
-- Only ADDS things, so the current version of the app keeps working until the new one is deployed.
--
-- BEFORE RUNNING: set your time zone on the next line. It's used once, to group the sets you
-- have already logged into one workout per day. Find yours at
-- https://en.wikipedia.org/wiki/List_of_tz_database_time_zones (e.g. America/Chicago).

begin;
set local timezone to 'America/New_York';

-- ---------------------------------------------------------------------------
-- Exercises: default weight label (e.g. "lb", "lb per side", "pin #").
-- The existing exercises.notes column is used as the per-exercise setup notes.
-- ---------------------------------------------------------------------------
alter table public.exercises
  add column default_weight_label text check (char_length(default_weight_label) <= 30);

-- ---------------------------------------------------------------------------
-- Workouts: one row per session. A session is a draft until submitted.
-- ---------------------------------------------------------------------------
create table public.workouts (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  performed_on date not null default current_date,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  bodyweight numeric(5,1) check (bodyweight > 0 and bodyweight < 1000),
  energy smallint check (energy between 1 and 5),
  sleep_hours numeric(3,1) check (sleep_hours >= 0 and sleep_hours <= 24),
  notes text,
  draft jsonb,                     -- autosaved form contents while status = 'draft'
  created_at timestamptz not null default now(),
  constraint workouts_id_user_id_key unique (id, user_id)
);
-- At most one in-progress workout per person.
create unique index workouts_one_draft_per_user on public.workouts (user_id) where status = 'draft';
create index workouts_user_date_idx on public.workouts (user_id, performed_on desc);

-- One lift within a workout.
create table public.workout_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  workout_id bigint not null,
  exercise_id bigint not null,
  position integer not null default 0,
  notes text,                      -- today-only session notes
  created_at timestamptz not null default now(),
  constraint workout_entries_id_user_id_key unique (id, user_id),
  constraint workout_entries_id_exercise_user_key unique (id, exercise_id, user_id),
  foreign key (workout_id, user_id) references public.workouts (id, user_id) on delete cascade,
  foreign key (exercise_id, user_id) references public.exercises (id, user_id) on delete cascade
);
create index workout_entries_workout_idx on public.workout_entries (workout_id);
create index workout_entries_exercise_idx on public.workout_entries (exercise_id);

-- ---------------------------------------------------------------------------
-- Sets: link to their workout entry, set number, open-ended weight label.
-- ---------------------------------------------------------------------------
alter table public.sets
  add column entry_id bigint,
  add column set_number integer check (set_number > 0),
  add column weight_label text check (char_length(weight_label) <= 30),
  -- the set's exercise must match its entry's exercise, and both must be the same user's
  add constraint sets_entry_fk foreign key (entry_id, exercise_id, user_id)
    references public.workout_entries (id, exercise_id, user_id) on delete cascade;
alter table public.sets alter column weight drop not null;   -- e.g. "red band" has no number
create index sets_entry_idx on public.sets (entry_id);
create index sets_exercise_time_idx on public.sets (exercise_id, performed_at desc);

-- ---------------------------------------------------------------------------
-- Saved workouts ("templates"): exercises + reps per set.
-- ---------------------------------------------------------------------------
create table public.workout_templates (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workout_templates_user_name_key unique (user_id, name),
  constraint workout_templates_id_user_id_key unique (id, user_id)
);

create table public.template_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  template_id bigint not null,
  exercise_id bigint not null,
  position integer not null default 0,
  set_reps integer[] not null default '{}' check (0 < all (set_reps)),  -- one item per set; null = blank
  foreign key (template_id, user_id) references public.workout_templates (id, user_id) on delete cascade,
  foreign key (exercise_id, user_id) references public.exercises (id, user_id) on delete cascade
);
create index template_entries_template_idx on public.template_entries (template_id);

-- ---------------------------------------------------------------------------
-- Exercise photos (files live in the private "exercise-photos" storage bucket).
-- ---------------------------------------------------------------------------
create table public.exercise_photos (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  exercise_id bigint not null,
  storage_path text not null unique,
  created_at timestamptz not null default now(),
  foreign key (exercise_id, user_id) references public.exercises (id, user_id) on delete cascade
);
create index exercise_photos_exercise_idx on public.exercise_photos (exercise_id);

-- ---------------------------------------------------------------------------
-- Row level security: only your own rows, same as the other tables.
-- ---------------------------------------------------------------------------
alter table public.workouts enable row level security;
alter table public.workout_entries enable row level security;
alter table public.workout_templates enable row level security;
alter table public.template_entries enable row level security;
alter table public.exercise_photos enable row level security;

create policy "Users manage their own workouts" on public.workouts for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own workout entries" on public.workout_entries for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own templates" on public.workout_templates for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own template entries" on public.template_entries for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own exercise photos" on public.exercise_photos for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on
  public.workouts, public.workout_entries, public.workout_templates,
  public.template_entries, public.exercise_photos
  to authenticated;

-- ---------------------------------------------------------------------------
-- save_workout: replace a workout's lifts and sets in one step (all or nothing).
-- Used to submit the Today form and to save edits from History.
-- Runs with the caller's permissions, so row level security still applies.
-- ---------------------------------------------------------------------------
create or replace function public.save_workout(p_workout_id bigint, p_data jsonb, p_submit boolean default false)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry jsonb;
  v_set jsonb;
  v_entry_id bigint;
  v_exercise_id bigint;
  v_pos integer := 0;
  v_num integer;
begin
  update workouts set
    performed_on = coalesce(nullif(p_data->>'performed_on', '')::date, performed_on),
    bodyweight   = nullif(p_data->>'bodyweight', '')::numeric,
    energy       = nullif(p_data->>'energy', '')::smallint,
    sleep_hours  = nullif(p_data->>'sleep_hours', '')::numeric,
    notes        = nullif(btrim(coalesce(p_data->>'notes', '')), ''),
    status       = case when p_submit then 'submitted' else status end,
    submitted_at = case when p_submit and submitted_at is null then now() else submitted_at end,
    draft        = null
  where id = p_workout_id;
  if not found then
    raise exception 'Workout % not found', p_workout_id using errcode = 'P0002';
  end if;

  delete from workout_entries where workout_id = p_workout_id;   -- cascades to its sets

  for v_entry in select value from jsonb_array_elements(coalesce(p_data->'entries', '[]'::jsonb)) loop
    v_exercise_id := (v_entry->>'exercise_id')::bigint;
    insert into workout_entries (workout_id, exercise_id, position, notes)
    values (p_workout_id, v_exercise_id, v_pos, nullif(btrim(coalesce(v_entry->>'notes', '')), ''))
    returning id into v_entry_id;
    v_pos := v_pos + 1;
    v_num := 0;
    for v_set in select value from jsonb_array_elements(coalesce(v_entry->'sets', '[]'::jsonb)) loop
      v_num := v_num + 1;
      insert into sets (entry_id, exercise_id, set_number, weight, weight_label, reps, effort, performed_at)
      values (
        v_entry_id, v_exercise_id, v_num,
        nullif(v_set->>'weight', '')::numeric,
        nullif(btrim(coalesce(v_set->>'weight_label', '')), ''),
        (v_set->>'reps')::integer,
        nullif(v_set->>'effort', '')::smallint,
        coalesce(nullif(v_set->>'logged_at', '')::timestamptz, now())
      );
    end loop;
  end loop;
end;
$$;

-- save_template: create or overwrite a saved workout by name (all or nothing).
create or replace function public.save_template(p_name text, p_entries jsonb)
returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id bigint;
  v_entry jsonb;
  v_pos integer := 0;
begin
  insert into workout_templates (name) values (btrim(p_name))
  on conflict (user_id, name) do update set updated_at = now()
  returning id into v_id;

  delete from template_entries where template_id = v_id;

  for v_entry in select value from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) loop
    insert into template_entries (template_id, exercise_id, position, set_reps)
    values (
      v_id, (v_entry->>'exercise_id')::bigint, v_pos,
      coalesce(array(select nullif(x, '')::integer from jsonb_array_elements_text(v_entry->'set_reps') as x), '{}')
    );
    v_pos := v_pos + 1;
  end loop;
  return v_id;
end;
$$;

revoke execute on function public.save_workout(bigint, jsonb, boolean) from public, anon;
revoke execute on function public.save_template(text, jsonb) from public, anon;
grant execute on function public.save_workout(bigint, jsonb, boolean) to authenticated;
grant execute on function public.save_template(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Private photo storage: each person can only touch files in their own folder ({user_id}/...).
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exercise-photos', 'exercise-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "Users read their own exercise photos" on storage.objects for select to authenticated
  using (bucket_id = 'exercise-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Users upload their own exercise photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'exercise-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Users delete their own exercise photos" on storage.objects for delete to authenticated
  using (bucket_id = 'exercise-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- Backfill: group sets you've already logged into one submitted workout per day.
-- ---------------------------------------------------------------------------
insert into public.workouts (user_id, status, performed_on, started_at, submitted_at)
select user_id, 'submitted', performed_at::date, min(performed_at), max(performed_at)
from public.sets
where entry_id is null
group by user_id, performed_at::date;

insert into public.workout_entries (user_id, workout_id, exercise_id, position)
select w.user_id, w.id, x.exercise_id,
       (row_number() over (partition by w.id order by x.first_at) - 1)::integer
from (
  select user_id, performed_at::date as day, exercise_id, min(performed_at) as first_at
  from public.sets where entry_id is null
  group by user_id, performed_at::date, exercise_id
) x
join public.workouts w on w.user_id = x.user_id and w.performed_on = x.day;

update public.sets s
set entry_id = e.id,
    set_number = n.rn,
    weight_label = coalesce(s.weight_label, 'lb')
from (
  select id, user_id, exercise_id, performed_at::date as day,
         row_number() over (partition by user_id, exercise_id, performed_at::date order by performed_at, id) as rn
  from public.sets where entry_id is null
) n
join public.workouts w on w.user_id = n.user_id and w.performed_on = n.day
join public.workout_entries e on e.workout_id = w.id and e.exercise_id = n.exercise_id
where s.id = n.id;

update public.exercises set default_weight_label = 'lb' where default_weight_label is null;

commit;
