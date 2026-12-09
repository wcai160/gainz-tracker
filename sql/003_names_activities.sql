-- 003: workout names, and activities (tennis, volleyball...) alongside lifts.
-- Run once in Supabase: SQL Editor → New query → paste → Run.
-- Safe to run again (every change checks whether it is already there).
begin;

-- A short name for each workout ("Push", "Tennis"), shown in History and the calendar.
alter table public.workouts
  add column if not exists title text check (char_length(title) <= 60);

-- Each exercise is a lift (sets of weight × reps) or an activity (minutes + effort).
alter table public.exercises
  add column if not exists kind text not null default 'lift' check (kind in ('lift', 'activity'));

-- What an activity entry records: how long, and how hard (1 = −, 2 = =, 3 = +).
alter table public.workout_entries
  add column if not exists duration_min integer check (duration_min between 1 and 1440),
  add column if not exists effort smallint check (effort between 1 and 3);

-- Speeds up loading one month at a time for the calendar.
create index if not exists workouts_user_status_date_idx on public.workouts (user_id, status, performed_on);

-- Same as before, plus the workout name and each entry's minutes and effort.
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
    title        = nullif(btrim(coalesce(p_data->>'title', '')), ''),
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
    insert into workout_entries (workout_id, exercise_id, position, notes, duration_min, effort)
    values (
      p_workout_id, v_exercise_id, v_pos,
      nullif(btrim(coalesce(v_entry->>'notes', '')), ''),
      nullif(v_entry->>'duration_min', '')::integer,
      nullif(v_entry->>'effort', '')::smallint
    )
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

commit;
