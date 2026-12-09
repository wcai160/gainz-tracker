// All Supabase reads and writes live here.
import { localDateISO } from './ui.js';

export const DEFAULT_MUSCLE_GROUPS = [
  'Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Forearms',
  'Core', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Cardio',
];
export const COMMON_WEIGHT_LABELS = ['lb', 'kg', 'lb per side', 'lb each', 'plate #', 'pin #', 'band', 'bodyweight +'];
const PHOTO_BUCKET = 'exercise-photos';

export let sb = null;
export const state = {
  session: null,
  exercises: [],      // [{id, name, notes, default_weight_label, groupIds}]
  muscleGroups: [],   // [{id, name, sort_order}] in display order
  loaded: false,
};

export function initClient(url, key) {
  sb = window.supabase.createClient(url, key);
  return sb;
}

export function resetState() {
  state.exercises = [];
  state.muscleGroups = [];
  state.loaded = false;
  photoCache.clear();
}

const userId = () => state.session?.user?.id;

function check({ data, error }) {
  if (error) throw error;
  return data;
}

// ---------- Exercises & muscle groups ----------
export async function loadCore(force = false) {
  if (state.loaded && !force) return;
  const [exRes, mgRes, linkRes] = await Promise.all([
    sb.from('exercises').select(EXERCISE_COLS).order('name'),
    sb.from('muscle_groups').select('id, name, sort_order').order('sort_order').order('name'),
    sb.from('exercise_muscle_groups').select('exercise_id, muscle_group_id'),
  ]);
  const exercises = check(exRes);
  let groups = check(mgRes);
  const links = check(linkRes);
  if (!groups.length && !exercises.length) groups = await seedDefaultGroups();

  const byExercise = new Map();
  for (const l of links) {
    if (!byExercise.has(l.exercise_id)) byExercise.set(l.exercise_id, []);
    byExercise.get(l.exercise_id).push(l.muscle_group_id);
  }
  state.muscleGroups = groups;
  state.exercises = exercises.map((ex) => ({ ...ex, groupIds: byExercise.get(ex.id) || [] }));
  state.loaded = true;
}

async function seedDefaultGroups() {
  const { error } = await sb.from('muscle_groups').insert(DEFAULT_MUSCLE_GROUPS.map((name, i) => ({ name, sort_order: i })));
  if (error && error.code !== '23505') throw error;
  return check(await sb.from('muscle_groups').select('id, name, sort_order').order('sort_order').order('name'));
}

export const exerciseById = (id) => state.exercises.find((e) => e.id === id);
export const groupName = (id) => state.muscleGroups.find((g) => g.id === id)?.name;

export function orderedGroupIds(ids) {
  const pos = new Map(state.muscleGroups.map((g, i) => [g.id, i]));
  return ids.filter((id) => pos.has(id)).sort((a, b) => pos.get(a) - pos.get(b));
}

const EXERCISE_COLS = 'id, name, notes, default_weight_label, kind';
export const isActivity = (ex) => ex?.kind === 'activity';

function sortExercises() {
  state.exercises.sort((a, b) => a.name.localeCompare(b.name));
}

export async function createExercise({ name, notes = null, default_weight_label = 'lb', kind = 'lift', groupIds = [] }) {
  const data = check(await sb.from('exercises')
    .insert({ name, notes, default_weight_label, kind })
    .select(EXERCISE_COLS).single());
  const ex = { ...data, groupIds: [] };
  state.exercises.push(ex);
  sortExercises();
  if (groupIds.length) await setExerciseGroups(ex, groupIds);
  return ex;
}

export async function updateExercise(id, fields) {
  const data = check(await sb.from('exercises').update(fields).eq('id', id)
    .select(EXERCISE_COLS).single());
  const ex = exerciseById(id);
  if (ex) Object.assign(ex, data);
  sortExercises();
  return ex;
}

export async function setExerciseGroups(ex, groupIds) {
  const before = ex.groupIds;
  const toRemove = before.filter((id) => !groupIds.includes(id));
  const toAdd = groupIds.filter((id) => !before.includes(id));
  if (toRemove.length) {
    check(await sb.from('exercise_muscle_groups').delete().eq('exercise_id', ex.id).in('muscle_group_id', toRemove));
  }
  if (toAdd.length) {
    check(await sb.from('exercise_muscle_groups').insert(toAdd.map((id) => ({ exercise_id: ex.id, muscle_group_id: id }))));
  }
  ex.groupIds = orderedGroupIds(groupIds);
}

export async function deleteExercise(id) {
  // Remove photo files first; the database rows cascade with the exercise.
  const photos = check(await sb.from('exercise_photos').select('storage_path').eq('exercise_id', id));
  if (photos.length) await sb.storage.from(PHOTO_BUCKET).remove(photos.map((p) => p.storage_path));
  check(await sb.from('exercises').delete().eq('id', id));
  state.exercises = state.exercises.filter((e) => e.id !== id);
  photoCache.delete(id);
}

export async function addMuscleGroup(name) {
  const sort_order = state.muscleGroups.reduce((m, g) => Math.max(m, g.sort_order), -1) + 1;
  const data = check(await sb.from('muscle_groups').insert({ name, sort_order }).select('id, name, sort_order').single());
  state.muscleGroups.push(data);
  return data;
}

export async function renameMuscleGroup(g, name) {
  check(await sb.from('muscle_groups').update({ name }).eq('id', g.id));
  g.name = name;
}

export async function saveGroupOrder() {
  const changed = state.muscleGroups.map((g, i) => ({ g, i })).filter(({ g, i }) => g.sort_order !== i);
  const results = await Promise.all(changed.map(({ g, i }) => sb.from('muscle_groups').update({ sort_order: i }).eq('id', g.id)));
  const failed = results.find((r) => r.error);
  if (failed) throw failed.error;
  for (const { g, i } of changed) g.sort_order = i;
}

export async function deleteMuscleGroup(id) {
  check(await sb.from('muscle_groups').delete().eq('id', id));
  state.muscleGroups = state.muscleGroups.filter((g) => g.id !== id);
  for (const ex of state.exercises) ex.groupIds = ex.groupIds.filter((x) => x !== id);
}

// ---------- Workouts ----------
const WORKOUT_COLS = 'id, status, performed_on, title, started_at, submitted_at, bodyweight, energy, sleep_hours, notes';

export async function getDraft() {
  return check(await sb.from('workouts').select(`${WORKOUT_COLS}, draft`).eq('status', 'draft').maybeSingle());
}

export async function startWorkout(draft) {
  const { data, error } = await sb.from('workouts')
    .insert({ performed_on: draft?.performed_on || localDateISO(), draft })
    .select(`${WORKOUT_COLS}, draft`).single();
  if (error?.code === '23505') return getDraft(); // already have one in progress
  if (error) throw error;
  return data;
}

export async function saveDraft(id, draft) {
  check(await sb.from('workouts').update({ draft, performed_on: draft.performed_on || localDateISO() }).eq('id', id));
}

export async function deleteWorkout(id) {
  check(await sb.from('workouts').delete().eq('id', id));
}

// Replace a workout's lifts/sets in one transaction (and optionally submit it).
export async function saveWorkout(id, form, submit) {
  const payload = {
    performed_on: form.performed_on,
    title: form.title || '',
    bodyweight: form.bodyweight,
    energy: form.energy,
    sleep_hours: form.sleep_hours,
    notes: form.notes,
    entries: form.entries.map((e) => ({
      exercise_id: e.exercise_id,
      notes: e.notes,
      duration_min: e.duration_min ?? '',
      effort: e.effort ?? '',
      sets: e.sets.map((s) => ({
        weight: s.weight, weight_label: s.weight_label, reps: Number(s.reps), effort: s.effort, logged_at: s.logged_at,
      })),
    })),
  };
  check(await sb.rpc('save_workout', { p_workout_id: id, p_data: payload, p_submit: !!submit }));
}

// Entries + sets for a list of workouts, joined in the browser.
async function attachEntries(workouts) {
  if (!workouts.length) return workouts;
  const entries = check(await sb.from('workout_entries')
    .select('id, workout_id, exercise_id, position, notes, duration_min, effort')
    .in('workout_id', workouts.map((w) => w.id)).order('position'));
  const sets = entries.length ? check(await sb.from('sets')
    .select('id, entry_id, set_number, weight, weight_label, reps, effort, performed_at')
    .in('entry_id', entries.map((e) => e.id)).order('set_number')) : [];
  const setsByEntry = new Map();
  for (const s of sets) {
    if (!setsByEntry.has(s.entry_id)) setsByEntry.set(s.entry_id, []);
    setsByEntry.get(s.entry_id).push(s);
  }
  const entriesByWorkout = new Map();
  for (const e of entries) {
    e.sets = setsByEntry.get(e.id) || [];
    if (!entriesByWorkout.has(e.workout_id)) entriesByWorkout.set(e.workout_id, []);
    entriesByWorkout.get(e.workout_id).push(e);
  }
  for (const w of workouts) w.entries = entriesByWorkout.get(w.id) || [];
  return workouts;
}

export async function listWorkouts({ offset = 0, pageSize = 15 } = {}) {
  const q = sb.from('workouts').select(WORKOUT_COLS).eq('status', 'submitted')
    .order('performed_on', { ascending: false }).order('started_at', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + pageSize - 1);
  return attachEntries(check(await q));
}

// Submitted workouts between two dates (inclusive, 'YYYY-MM-DD'), for the calendar.
export async function listWorkoutsBetween(from, to) {
  const q = sb.from('workouts').select(WORKOUT_COLS).eq('status', 'submitted')
    .gte('performed_on', from).lte('performed_on', to)
    .order('performed_on').order('started_at').order('id').limit(400);
  return attachEntries(check(await q));
}

// Dates of submitted workouts since a date (for the weekly-goal streak).
export async function workoutDates(from) {
  const rows = check(await sb.from('workouts').select('performed_on').eq('status', 'submitted')
    .gte('performed_on', from).order('performed_on').limit(2000));
  return rows.map((r) => r.performed_on);
}

// Heaviest numeric set per exercise logged before a moment: Map(exercise_id -> [{weight, weight_label}...]).
export async function setsBefore(exerciseIds, beforeISO) {
  const out = new Map();
  if (!exerciseIds.length) return out;
  const rows = check(await sb.from('sets').select('exercise_id, weight, weight_label')
    .in('exercise_id', exerciseIds).lt('performed_at', beforeISO).not('weight', 'is', null)
    .order('weight', { ascending: false }).limit(3000));
  for (const r of rows) {
    if (!out.has(r.exercise_id)) out.set(r.exercise_id, []);
    out.get(r.exercise_id).push(r);
  }
  return out;
}

// ---------- Preferences (kept on the login itself, so they follow you across devices) ----------
export function prefs() {
  return state.session?.user?.user_metadata || {};
}
export async function savePrefs(fields) {
  const { data, error } = await sb.auth.updateUser({ data: fields });
  if (error) throw error;
  if (state.session && data?.user) state.session = { ...state.session, user: data.user };
  return data.user.user_metadata;
}

// Most recent submitted minutes/effort for activity exercises: Map(exercise_id -> {duration_min, effort, performed_on}).
export async function lastActivity(exerciseIds) {
  const result = new Map();
  if (!exerciseIds.length) return result;
  const entries = check(await sb.from('workout_entries').select('workout_id, exercise_id, duration_min, effort')
    .in('exercise_id', exerciseIds).order('id', { ascending: false }).limit(200));
  if (!entries.length) return result;
  const workouts = check(await sb.from('workouts').select('id, performed_on')
    .in('id', [...new Set(entries.map((e) => e.workout_id))]).eq('status', 'submitted'));
  const dateOf = new Map(workouts.map((w) => [w.id, w.performed_on]));
  for (const e of entries) {
    if (!dateOf.has(e.workout_id)) continue;
    const prev = result.get(e.exercise_id);
    if (!prev || dateOf.get(e.workout_id) > prev.performed_on) result.set(e.exercise_id, { ...e, performed_on: dateOf.get(e.workout_id) });
  }
  return result;
}

export async function getWorkout(id) {
  const w = check(await sb.from('workouts').select(WORKOUT_COLS).eq('id', id).maybeSingle());
  if (!w) return null;
  return (await attachEntries([w]))[0];
}

// Most recent submitted performance of each exercise: Map(exercise_id -> {sets, performed_at}).
export async function lastPerformance(exerciseIds) {
  const result = new Map();
  if (!exerciseIds.length) return result;
  const rows = check(await sb.from('sets')
    .select('exercise_id, entry_id, set_number, weight, weight_label, reps, effort, performed_at')
    .in('exercise_id', exerciseIds).not('entry_id', 'is', null)
    .order('performed_at', { ascending: false }).limit(500));
  const latestEntry = new Map();
  for (const r of rows) if (!latestEntry.has(r.exercise_id)) latestEntry.set(r.exercise_id, r.entry_id);
  for (const [exId, entryId] of latestEntry) {
    const sets = rows.filter((r) => r.entry_id === entryId).sort((a, b) => (a.set_number || 0) - (b.set_number || 0));
    result.set(exId, { sets, performed_at: sets[0]?.performed_at });
  }
  return result;
}

// Labels you've used before, most common first, plus the common defaults.
export async function weightLabels() {
  const rows = check(await sb.from('sets').select('weight_label').not('weight_label', 'is', null)
    .order('performed_at', { ascending: false }).limit(1000));
  const counts = new Map();
  for (const { weight_label: l } of rows) counts.set(l, (counts.get(l) || 0) + 1);
  for (const ex of state.exercises) if (ex.default_weight_label) counts.set(ex.default_weight_label, (counts.get(ex.default_weight_label) || 0) + 1);
  const used = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
  return [...new Set([...used, ...COMMON_WEIGHT_LABELS])];
}

// ---------- Progress ----------
// All submitted sets of one exercise, each tagged with its workout date.
export async function exerciseHistory(exerciseId) {
  const entries = check(await sb.from('workout_entries').select('id, workout_id, notes').eq('exercise_id', exerciseId));
  if (!entries.length) return [];
  const workouts = check(await sb.from('workouts').select('id, performed_on, status')
    .in('id', [...new Set(entries.map((e) => e.workout_id))]).eq('status', 'submitted'));
  const dateByWorkout = new Map(workouts.map((w) => [w.id, w.performed_on]));
  const entryInfo = new Map(entries.filter((e) => dateByWorkout.has(e.workout_id))
    .map((e) => [e.id, { performed_on: dateByWorkout.get(e.workout_id), workout_id: e.workout_id, notes: e.notes }]));
  if (!entryInfo.size) return [];
  const sets = check(await sb.from('sets')
    .select('id, entry_id, set_number, weight, weight_label, reps, effort, performed_at')
    .in('entry_id', [...entryInfo.keys()]).order('performed_at', { ascending: false }).limit(1000));
  return sets.map((s) => ({ ...s, ...entryInfo.get(s.entry_id) }));
}

export async function bodyweightHistory() {
  return check(await sb.from('workouts').select('performed_on, bodyweight')
    .eq('status', 'submitted').not('bodyweight', 'is', null)
    .order('performed_on', { ascending: true }).limit(1000));
}

// ---------- Saved workouts (templates) ----------
export async function listTemplates() {
  const templates = check(await sb.from('workout_templates').select('id, name, updated_at').order('name'));
  if (!templates.length) return [];
  const entries = check(await sb.from('template_entries').select('template_id, exercise_id, position, set_reps')
    .in('template_id', templates.map((t) => t.id)).order('position'));
  for (const t of templates) t.entries = entries.filter((e) => e.template_id === t.id);
  return templates;
}

export async function saveTemplate(name, entries) {
  return check(await sb.rpc('save_template', { p_name: name, p_entries: entries }));
}

export async function deleteTemplate(id) {
  check(await sb.from('workout_templates').delete().eq('id', id));
}

// ---------- Exercise photos ----------
const photoCache = new Map(); // exercise_id -> {photos, expires}

export async function listPhotos(exerciseId, { force = false } = {}) {
  const cached = photoCache.get(exerciseId);
  if (cached && !force && cached.expires > Date.now()) return cached.photos;
  const rows = check(await sb.from('exercise_photos').select('id, exercise_id, storage_path, created_at')
    .eq('exercise_id', exerciseId).order('created_at'));
  let photos = rows;
  if (rows.length) {
    const { data, error } = await sb.storage.from(PHOTO_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), 3600);
    if (error) throw error;
    const urlByPath = new Map(data.map((d) => [d.path, d.signedUrl]));
    photos = rows.map((r) => ({ ...r, url: urlByPath.get(r.storage_path) }));
  }
  photoCache.set(exerciseId, { photos, expires: Date.now() + 50 * 60 * 1000 });
  return photos;
}

export async function addPhoto(exerciseId, blob) {
  const path = `${userId()}/${exerciseId}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  const { error: rowError } = await sb.from('exercise_photos').insert({ exercise_id: exerciseId, storage_path: path });
  if (rowError) {
    await sb.storage.from(PHOTO_BUCKET).remove([path]);
    throw rowError;
  }
  return listPhotos(exerciseId, { force: true });
}

export async function deletePhoto(photo) {
  const { error } = await sb.storage.from(PHOTO_BUCKET).remove([photo.storage_path]);
  if (error) throw error;
  check(await sb.from('exercise_photos').delete().eq('id', photo.id));
  return listPhotos(photo.exercise_id, { force: true });
}
