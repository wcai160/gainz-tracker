// History tab: submitted workouts, a detail view, and editing.
import { fill, el, $, show, toast, showError, dayLabel, fmtSet, effortSymbol, fmtDuration, fmtTime } from './ui.js';
import * as db from './db.js';
import { formFromWorkout, renderWorkoutForm, validateForm, saveAsTemplate, clearLastPerformance } from './workout-form.js';
import { repeatIntoToday } from './today.js';

let cache = { items: [], done: false };

export function resetHistory() { cache = { items: [], done: false }; }

const ENERGY = ['', 'Low', 'Meh', 'OK', 'Good', 'Great'];

function dayInfoText(w) {
  return [
    w.bodyweight ? `${Number(w.bodyweight)} lb` : null,
    w.sleep_hours != null ? `${Number(w.sleep_hours)}h sleep` : null,
    w.energy ? `energy ${w.energy}/5 (${ENERGY[w.energy]})` : null,
  ].filter(Boolean).join(' · ');
}

// ---------- List ----------
export async function openHistory() {
  show('history', { title: 'History' });
  const root = $('#history-root');
  await db.loadCore();
  // Always refresh on open so a workout submitted from Today shows up right away.
  if (!cache.items.length) fill(root, el('p', { class: 'muted' }, 'Loading…'));
  else renderList(root);
  try {
    cache.items = await db.listWorkouts();
    cache.done = cache.items.length < 15;
  } catch (err) { showError(err); if (!cache.items.length) fill(root, el('p', { class: 'empty' }, 'Could not load history.')); return; }
  renderList(root);
}

function renderList(root) {
  if (!cache.items.length) {
    fill(root, el('div', { class: 'empty' }, 'No workouts yet.', el('br'), 'Submit one from the Today tab and it shows up here.'));
    return;
  }
  const more = cache.done ? null : el('button', {
    type: 'button', class: 'btn',
    onclick: async (e) => {
      e.currentTarget.disabled = true;
      try {
        const next = await db.listWorkouts({ offset: cache.items.length });
        cache.items.push(...next);
        cache.done = next.length < 15;
      } catch (err) { showError(err); }
      renderList(root);
    },
  }, 'Load older workouts');

  fill(root, 
    el('div', { class: 'list' }, cache.items.map((w) => {
      const setCount = w.entries.reduce((n, e) => n + e.sets.length, 0);
      const names = w.entries.map((e) => db.exerciseById(e.exercise_id)?.name).filter(Boolean);
      return el('div', { class: 'list-item workout-item' },
        el('button', {
          type: 'button', class: 'workout-open',
          onclick: () => { location.hash = `#/history/${w.id}`; },
        },
          el('div', { class: 'wi-title' }, dayLabel(w.performed_on),
            el('span', { class: 'muted small' }, ` · ${w.entries.length} lift${w.entries.length === 1 ? '' : 's'}, ${setCount} set${setCount === 1 ? '' : 's'}`)),
          el('div', { class: 'muted small' }, names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : '')),
          dayInfoText(w) ? el('div', { class: 'muted small' }, dayInfoText(w)) : null,
        ),
        el('button', {
          type: 'button', class: 'icon-sm danger', 'aria-label': `Delete workout from ${dayLabel(w.performed_on)}`,
          onclick: async () => {
            if (!(await confirmDelete(w))) return;
            cache.items = cache.items.filter((x) => x.id !== w.id);
            renderList(root);
          },
        }, '×'),
      );
    })),
    more,
  );
}

// Confirm, then delete a workout. Resolves true if it was deleted.
async function confirmDelete(w) {
  const setCount = w.entries.reduce((n, e) => n + e.sets.length, 0);
  if (!confirm(`Delete the workout from ${dayLabel(w.performed_on)} (${w.entries.length} lift${w.entries.length === 1 ? '' : 's'}, ${setCount} set${setCount === 1 ? '' : 's'})? This can’t be undone.`)) return false;
  try {
    await db.deleteWorkout(w.id);
    clearLastPerformance();
    toast('Workout deleted');
    return true;
  } catch (err) { showError(err); return false; }
}

// ---------- Detail ----------
export async function openWorkout(id) {
  show('workout', { title: 'Workout', back: '#/history', tabs: true, action: { label: 'Edit', onClick: () => { location.hash = `#/history/${id}/edit`; } } });
  const root = $('#workout-root');
  fill(root, el('p', { class: 'muted' }, 'Loading…'));
  await db.loadCore();
  let w;
  try { w = await db.getWorkout(id); } catch (err) { showError(err); return; }
  if (!w) { location.hash = '#/history'; return; }
  $('#title').textContent = dayLabel(w.performed_on);

  const duration = fmtDuration(w.started_at, w.submitted_at);
  fill(root, 
    el('div', { class: 'card' },
      el('div', { class: 'muted small' }, [
        w.started_at ? `Started ${fmtTime(w.started_at)}` : null, duration || null,
      ].filter(Boolean).join(' · ')),
      dayInfoText(w) ? el('p', {}, dayInfoText(w)) : null,
      w.notes ? el('p', { class: 'pre' }, w.notes) : null,
      !dayInfoText(w) && !w.notes ? el('p', { class: 'muted small' }, 'No day info logged.') : null,
    ),
    ...w.entries.map((e) => {
      const ex = db.exerciseById(e.exercise_id);
      return el('section', { class: 'card' },
        el('h3', { class: 'lift-title' }, ex?.name || 'Deleted exercise'),
        e.notes ? el('p', { class: 'muted small pre' }, e.notes) : null,
        el('div', { class: 'sets-readonly' }, e.sets.map((s) => el('div', { class: 'set-line' },
          el('span', { class: 'set-num' }, String(s.set_number || '')),
          el('span', {}, fmtSet(s)),
          s.effort ? el('span', { class: 'tag effort-tag', dataset: { e: s.effort } }, effortSymbol(s.effort)) : null,
        ))),
      );
    }),
    el('div', { class: 'btn-row' },
      el('button', {
        type: 'button', class: 'btn btn-primary',
        onclick: () => repeatIntoToday(w.entries.map((e) => ({
          exercise_id: e.exercise_id,
          sets: e.sets.map((s) => ({ weight: s.weight, weight_label: s.weight_label, reps: s.reps })),
        }))),
      }, 'Do again today'),
      el('button', { type: 'button', class: 'btn', onclick: () => saveAsTemplate(formFromWorkout(w)) }, 'Save workout'),
    ),
    el('button', {
      type: 'button', class: 'link-danger',
      onclick: async () => { if (await confirmDelete(w)) { resetHistory(); location.replace('#/history'); } },
    }, 'Delete workout'),
  );
}

// ---------- Edit ----------
export async function openWorkoutEdit(id) {
  await db.loadCore();
  let w;
  try { w = await db.getWorkout(id); } catch (err) { showError(err); return; }
  if (!w) { location.hash = '#/history'; return; }

  const form = formFromWorkout(w);
  let dirty = false;
  const leave = () => {
    if (dirty && !confirm('Discard your changes?')) return;
    location.hash = `#/history/${id}`;
  };
  show('workout', { title: 'Edit workout', back: leave, tabs: false });

  const actions = el('div', { class: 'form-actions' },
    el('div', { class: 'btn-row' },
      el('button', { type: 'button', class: 'btn', onclick: leave }, 'Cancel'),
      el('button', {
        type: 'button', class: 'btn btn-primary',
        onclick: async (e) => {
          const { form: clean, errors } = validateForm(form);
          if (errors.length) { toast(errors[0], true); return; }
          if (!clean.entries.length) { toast('A workout needs at least one lift. Delete it instead?', true); return; }
          e.currentTarget.disabled = true;
          try {
            await db.saveWorkout(id, clean, false);
            resetHistory(); clearLastPerformance();
            toast('Workout updated');
            dirty = false;
            location.replace(`#/history/${id}`);
          } catch (err) { showError(err); e.currentTarget.disabled = false; }
        },
      }, 'Save changes'),
    ),
    el('button', {
      type: 'button', class: 'link-danger',
      onclick: async () => {
        if (!confirm('Delete this workout and all its sets? This can’t be undone.')) return;
        try {
          await db.deleteWorkout(id);
          resetHistory(); clearLastPerformance();
          toast('Workout deleted');
          location.replace('#/history');
        } catch (err) { showError(err); }
      },
    }, 'Delete workout'),
  );
  renderWorkoutForm($('#workout-root'), form, { onChange: () => { dirty = true; }, actions, dayInfoOpen: true });
}
