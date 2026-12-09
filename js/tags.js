// Short labels for a workout, used by the History calendar and the Today week strip.
// Lifts get one green tag (the workout's name, or its main muscle group);
// each activity gets a blue tag with its own name.
import * as db from './db.js';

export const isActivityEntry = (e) => db.isActivity(db.exerciseById(e.exercise_id));

// "Push day" -> "Push"
export function shortName(title) {
  return String(title || '').trim().replace(/\s+(day|workout)$/i, '');
}

function mainGroup(entries) {
  const counts = new Map();
  for (const e of entries) {
    for (const id of db.exerciseById(e.exercise_id)?.groupIds || []) counts.set(id, (counts.get(id) || 0) + 1);
  }
  if (!counts.size) return null;
  const order = new Map(db.state.muscleGroups.map((g, i) => [g.id, i]));
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1] || (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))[0];
  return db.groupName(best);
}

export function workoutTags(w) {
  const lifts = w.entries.filter((e) => !isActivityEntry(e));
  const acts = w.entries.filter(isActivityEntry);
  const tags = [];
  if (lifts.length) tags.push({ kind: 'lift', label: shortName(w.title) || mainGroup(lifts) || 'Lift' });
  for (const e of acts) tags.push({ kind: 'activity', label: db.exerciseById(e.exercise_id)?.name || 'Activity' });
  if (!tags.length) tags.push({ kind: 'lift', label: shortName(w.title) || 'Workout' });
  return tags;
}
