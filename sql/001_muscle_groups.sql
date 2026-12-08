-- Editable muscle groups.
-- Run once in Supabase: SQL Editor -> New query -> paste all of this -> Run.
-- Safe for existing data: copies each exercise's current muscle_groups tags into the new tables.

begin;

-- Lets the link table use composite foreign keys, which guarantee an exercise can only be
-- linked to muscle groups owned by the same user.
alter table public.exercises
  add constraint exercises_id_user_id_key unique (id, user_id);

-- One row per muscle group, per user.
create table public.muscle_groups (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint muscle_groups_user_name_key unique (user_id, name),
  constraint muscle_groups_id_user_id_key unique (id, user_id)
);

-- Which exercise belongs to which muscle groups (many-to-many).
create table public.exercise_muscle_groups (
  exercise_id bigint not null,
  muscle_group_id bigint not null,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  primary key (exercise_id, muscle_group_id),
  foreign key (exercise_id, user_id) references public.exercises (id, user_id) on delete cascade,
  foreign key (muscle_group_id, user_id) references public.muscle_groups (id, user_id) on delete cascade
);
create index exercise_muscle_groups_group_idx on public.exercise_muscle_groups (muscle_group_id);
create index exercise_muscle_groups_user_idx on public.exercise_muscle_groups (user_id);

-- Row level security: same rule as your other tables (only your own rows).
alter table public.muscle_groups enable row level security;
alter table public.exercise_muscle_groups enable row level security;

create policy "Users manage their own muscle groups"
  on public.muscle_groups for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage their own exercise links"
  on public.exercise_muscle_groups for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.muscle_groups to authenticated;
grant select, insert, update, delete on public.exercise_muscle_groups to authenticated;

-- Backfill 1: default groups for every existing user.
insert into public.muscle_groups (user_id, name, sort_order)
select u.id, d.name, d.ord::int - 1
from auth.users u
cross join unnest(array[
  'Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Forearms',
  'Core', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Cardio'
]) with ordinality as d(name, ord)
on conflict (user_id, name) do nothing;

-- Backfill 2: any other names already used in exercises.muscle_groups.
insert into public.muscle_groups (user_id, name, sort_order)
select distinct e.user_id, btrim(g.name), 100
from public.exercises e
cross join unnest(e.muscle_groups) as g(name)
where btrim(g.name) <> ''
on conflict (user_id, name) do nothing;

-- Backfill 3: link exercises to their groups.
insert into public.exercise_muscle_groups (exercise_id, muscle_group_id, user_id)
select e.id, mg.id, e.user_id
from public.exercises e
cross join unnest(e.muscle_groups) as g(name)
join public.muscle_groups mg on mg.user_id = e.user_id and mg.name = btrim(g.name)
on conflict do nothing;

commit;

-- The old exercises.muscle_groups column is no longer used by the app. It's left in place
-- as a backup. Once everything works you can remove it with:
--   alter table public.exercises drop column muscle_groups;
