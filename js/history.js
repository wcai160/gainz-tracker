// History tab: submitted workouts as a list or a month calendar, a detail view, and editing.
import { fill, el, $, show, toast, showError, dayLabel, fmtSet, effortSymbol, fmtDuration, fmtTime, localDateISO, parseLocalDate } from './ui.js';
import * as db from './db.js';
import { formFromWorkout, renderWorkoutForm, validateForm, saveAsTemplate, clearLastPerformance } from './workout-form.js';
import { repeatIntoToday, startWorkoutOn } from './today.js';

let cache = { items: [], done: false };
const monthCache = new Map(); // 'YYYY-MM' -> Promise<workouts[]>

export function resetHistory() {
  cache = { items: [], done: false };
  monthCache.clear();
}

// Where "Back" from a workout goes: the list, or the calendar month/day you came from.
let historyHome = '#/history';

const VIEW_KEY = 'gainz:history-view';
function savedView() { try { return localStorage.getItem(VIEW_KEY) || 'list'; } catch { return 'list'; } }
function saveView(v) { try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage unavailable */ } }

const ENERGY = ['', 'Low', 'Meh', 'OK', 'Good', 'Great'];

function dayInfoText(w) {
  return [
    w.bodyweight ? `${Number(w.bodyweight)} lb` : null,
    w.sleep_hours != null ? `${Number(w.sleep_hours)}h sleep` : null,
    w.energy ? `energy ${w.energy}/5 (${ENERGY[w.energy]})` : null,
  ].filter(Boolean).join(' · ');
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isActivityEntry = (e) => db.isActivity(db.exerciseById(e.exercise_id));

function activityText(e) {
  return [e.duration_min ? `${e.duration_min} min` : null, e.effort ? `effort ${effortSymbol(e.effort)}` : null].filter(Boolean).join(' · ');
}

// "2 lifts, 6 sets · Tennis 60 min"
function workoutSummary(w) {
  const lifts = w.entries.filter((e) => !isActivityEntry(e));
  const acts = w.entries.filter(isActivityEntry);
  const setCount = lifts.reduce((n, e) => n + e.sets.length, 0);
  return [
    lifts.length ? `${plural(lifts.length, 'lift')}, ${plural(setCount, 'set')}` : null,
    ...acts.map((e) => [db.exerciseById(e.exercise_id)?.name, e.duration_min ? `${e.duration_min} min` : null].filter(Boolean).join(' ')),
  ].filter(Boolean).join(' · ') || 'Empty';
}

// ---------- Tags (calendar) ----------
// Lifts get one green tag (the workout's name, or its main muscle group);
// each activity gets a blue tag with its own name.
function shortName(title) {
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

function workoutTags(w) {
  const lifts = w.entries.filter((e) => !isActivityEntry(e));
  const acts = w.entries.filter(isActivityEntry);
  const tags = [];
  if (lifts.length) tags.push({ kind: 'lift', label: shortName(w.title) || mainGroup(lifts) || 'Lift' });
  for (const e of acts) tags.push({ kind: 'activity', label: db.exerciseById(e.exercise_id)?.name || 'Activity' });
  if (!tags.length) tags.push({ kind: 'lift', label: shortName(w.title) || 'Workout' });
  return tags;
}

// ---------- Shared row ----------
function workoutRow(w, onDeleted) {
  const names = w.entries.filter((e) => !isActivityEntry(e)).map((e) => db.exerciseById(e.exercise_id)?.name).filter(Boolean);
  const hasActivity = w.entries.some(isActivityEntry);
  const hasLift = w.entries.some((e) => !isActivityEntry(e));
  return el('div', { class: `list-item workout-item ${hasActivity && !hasLift ? 'is-activity' : ''}` },
    el('button', {
      type: 'button', class: 'workout-open',
      onclick: () => { location.hash = `#/history/${w.id}`; },
    },
      el('div', { class: 'wi-title' }, dayLabel(w.performed_on),
        w.title ? el('span', { class: 'wi-name' }, ` · ${w.title}`) : null),
      el('div', { class: 'muted small' }, workoutSummary(w)),
      names.length ? el('div', { class: 'muted small' }, names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : '')) : null,
      dayInfoText(w) ? el('div', { class: 'muted small' }, dayInfoText(w)) : null,
    ),
    el('button', {
      type: 'button', class: 'icon-sm danger', 'aria-label': `Delete workout from ${dayLabel(w.performed_on)}`,
      onclick: async () => { if (await confirmDelete(w)) onDeleted(); },
    }, '×'),
  );
}

function viewSwitch(active) {
  return el('div', { class: 'seg', role: 'tablist', 'aria-label': 'History view' },
    [['list', 'List'], ['calendar', 'Calendar']].map(([v, label]) => el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(v === active),
      onclick: () => { if (v !== active) { saveView(v); location.hash = v === 'list' ? '#/history/list' : '#/history/calendar'; } },
    }, label)));
}

// #/history: open whichever view you used last.
export async function openHistoryHome() {
  if (savedView() === 'calendar') { location.replace('#/history/calendar'); return; }
  return openHistory();
}

// ---------- List ----------
export async function openHistory() {
  saveView('list');
  historyHome = '#/history/list';
  show('history', { title: 'History' });
  const root = $('#history-root');
  await db.loadCore();
  // Always refresh on open so a workout submitted from Today shows up right away.
  if (!cache.items.length) fill(root, viewSwitch('list'), el('p', { class: 'muted' }, 'Loading…'));
  else renderList(root);
  try {
    cache.items = await db.listWorkouts();
    cache.done = cache.items.length < 15;
  } catch (err) { showError(err); if (!cache.items.length) fill(root, viewSwitch('list'), el('p', { class: 'empty' }, 'Could not load history.')); return; }
  renderList(root);
}

function renderList(root) {
  if (!cache.items.length) {
    fill(root, viewSwitch('list'), el('div', { class: 'empty' }, 'No workouts yet.', el('br'), 'Submit one from the Today tab and it shows up here.'));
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
    viewSwitch('list'),
    el('div', { class: 'list' }, cache.items.map((w) => workoutRow(w, () => {
      cache.items = cache.items.filter((x) => x.id !== w.id);
      renderList(root);
    }))),
    more,
  );
}

// ---------- Calendar ----------
const pad2 = (n) => String(n).padStart(2, '0');
const ymOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
const isoOf = (d) => localDateISO(d);

function monthWorkouts(ym) {
  if (!monthCache.has(ym)) {
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    const p = db.listWorkoutsBetween(`${ym}-01`, `${ym}-${pad2(last)}`);
    p.catch(() => monthCache.delete(ym)); // retry next time if it failed
    monthCache.set(ym, p);
  }
  return monthCache.get(ym);
}

// #/history/calendar, #/history/calendar/2026-11 (a month), #/history/calendar/2026-11-07 (a day)
export async function openCalendar(arg = '') {
  saveView('calendar');
  show('history', { title: 'History' });
  const root = $('#history-root');
  await db.loadCore();

  const today = localDateISO();
  let selected = /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : null;
  const ym = selected ? selected.slice(0, 7) : /^\d{4}-\d{2}$/.test(arg) ? arg : today.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);

  if (!monthCache.has(ym)) fill(root, viewSwitch('calendar'), el('p', { class: 'muted' }, 'Loading…'));
  let workouts;
  try { workouts = await monthWorkouts(ym); } catch (err) {
    showError(err);
    fill(root, viewSwitch('calendar'), el('p', { class: 'empty' }, 'Could not load this month.'));
    return;
  }

  const byDay = new Map();
  for (const w of workouts) {
    if (!byDay.has(w.performed_on)) byDay.set(w.performed_on, []);
    byDay.get(w.performed_on).push(w);
  }
  // No day picked: today if this is the current month, else the last day with a workout.
  if (!selected) {
    if (ym === today.slice(0, 7)) {
      const past = [...byDay.keys()].filter((d) => d <= today).sort();
      selected = byDay.has(today) || !past.length ? today : past[past.length - 1];
    } else {
      const days = [...byDay.keys()].sort();
      selected = days.length ? days[days.length - 1] : null;
    }
  }
  historyHome = selected ? `#/history/calendar/${selected}` : `#/history/calendar/${ym}`;

  const goMonth = (delta) => location.replace(`#/history/calendar/${ymOf(new Date(y, m - 1 + delta, 1))}`);
  const pick = (iso) => location.replace(`#/history/calendar/${iso}`);

  // Grid: Sunday-first weeks covering the whole month.
  const first = new Date(y, m - 1, 1);
  const start = new Date(y, m - 1, 1 - first.getDay());
  const lastDay = new Date(y, m, 0);
  const end = new Date(y, m - 1, lastDay.getDate() + (6 - lastDay.getDay()));
  const cells = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const iso = isoOf(d);
    const inMonth = d.getMonth() === m - 1;
    const dayWorkouts = inMonth ? byDay.get(iso) || [] : [];
    const tags = dayWorkouts.flatMap(workoutTags);
    const shown = tags.slice(0, 2);
    const extra = tags.length - shown.length;
    cells.push(el('button', {
      type: 'button',
      class: ['cal-day', inMonth ? '' : 'out', iso === today ? 'today' : '', iso === selected ? 'selected' : '', iso > today ? 'future' : ''].filter(Boolean).join(' '),
      'aria-label': `${parseLocalDate(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${tags.length ? `: ${tags.map((t) => t.label).join(', ')}` : ''}`,
      'aria-pressed': String(iso === selected),
      onclick: () => pick(iso),
    },
      el('span', { class: 'cal-num' }, String(d.getDate())),
      shown.map((t) => el('span', { class: `cal-tag ${t.kind}` }, t.label)),
      extra > 0 ? el('span', { class: 'cal-more' }, `+${extra}`) : null,
    ));
  }

  const grid = el('div', { class: 'cal-grid' },
    ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => el('div', { class: 'cal-dow', 'aria-hidden': 'true' }, d)),
    cells,
  );
  // Swipe left/right to change months.
  let touch = null;
  grid.addEventListener('touchstart', (e) => { const t = e.touches[0]; touch = { x: t.clientX, y: t.clientY }; }, { passive: true });
  grid.addEventListener('touchend', (e) => {
    if (!touch) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touch.x; const dy = t.clientY - touch.y;
    touch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) goMonth(dx < 0 ? 1 : -1);
  });

  // Month summary.
  const daysCounted = ym === today.slice(0, 7) ? Number(today.slice(8)) : ym < today.slice(0, 7) ? lastDay.getDate() : 0;
  const perWeek = daysCounted ? (workouts.length / (daysCounted / 7)) : 0;
  const summary = workouts.length
    ? `${plural(workouts.length, 'workout')}${daysCounted ? ` · ${perWeek.toFixed(1).replace(/\.0$/, '')} / week` : ''}`
    : 'No workouts this month';

  const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  fill(root,
    viewSwitch('calendar'),
    el('div', { class: 'card cal-card' },
      el('div', { class: 'cal-head' },
        el('button', { type: 'button', class: 'icon-sm', 'aria-label': 'Previous month', onclick: () => goMonth(-1) }, '‹'),
        el('button', {
          type: 'button', class: 'cal-title', title: 'Back to this month',
          onclick: () => location.replace('#/history/calendar'),
        }, monthName),
        el('button', { type: 'button', class: 'icon-sm', 'aria-label': 'Next month', onclick: () => goMonth(1) }, '›'),
      ),
      grid,
      el('p', { class: 'muted small cal-summary' }, summary),
    ),
    selected ? dayPanel(selected, byDay.get(selected) || [], today) : el('p', { class: 'muted small center' }, 'Tap a day to see its workouts.'),
  );
}

function dayPanel(iso, dayWorkouts, today) {
  const heading = el('h2', { class: 'section-title' }, dayLabel(iso));
  if (dayWorkouts.length) {
    return el('section', {}, heading,
      el('div', { class: 'list' }, dayWorkouts.map((w) => workoutRow(w, () => { resetHistory(); location.replace(`#/history/calendar/${iso}`); }))));
  }
  if (iso < today) {
    return el('section', {}, heading,
      el('div', { class: 'card center' },
        el('p', { class: 'muted' }, 'Rest day'),
        el('button', { type: 'button', class: 'btn', onclick: () => startWorkoutOn(iso) }, 'Log a workout for this day'),
      ));
  }
  if (iso === today) {
    return el('section', {}, heading,
      el('div', { class: 'card center' },
        el('p', { class: 'muted' }, 'Nothing logged yet today.'),
        el('button', { type: 'button', class: 'btn btn-primary', onclick: () => { location.hash = '#/today'; } }, 'Go to Today'),
      ));
  }
  return el('section', {}, heading, el('p', { class: 'muted small center' }, 'Nothing here yet.'));
}

// Confirm, then delete a workout. Resolves true if it was deleted.
async function confirmDelete(w) {
  if (!confirm(`Delete the workout from ${dayLabel(w.performed_on)} (${workoutSummary(w)})? This can’t be undone.`)) return false;
  try {
    await db.deleteWorkout(w.id);
    clearLastPerformance();
    monthCache.delete(w.performed_on.slice(0, 7));
    toast('Workout deleted');
    return true;
  } catch (err) { showError(err); return false; }
}

// ---------- Detail ----------
export async function openWorkout(id) {
  show('workout', { title: 'Workout', back: historyHome, tabs: true, action: { label: 'Edit', onClick: () => { location.hash = `#/history/${id}/edit`; } } });
  const root = $('#workout-root');
  fill(root, el('p', { class: 'muted' }, 'Loading…'));
  await db.loadCore();
  let w;
  try { w = await db.getWorkout(id); } catch (err) { showError(err); return; }
  if (!w) { location.hash = historyHome; return; }
  $('#title').textContent = dayLabel(w.performed_on);

  const duration = fmtDuration(w.started_at, w.submitted_at);
  fill(root,
    el('div', { class: 'card' },
      w.title ? el('h2', { class: 'workout-name' }, w.title) : null,
      el('div', { class: 'muted small' }, [
        w.started_at ? `Started ${fmtTime(w.started_at)}` : null, duration || null,
      ].filter(Boolean).join(' · ')),
      dayInfoText(w) ? el('p', {}, dayInfoText(w)) : null,
      w.notes ? el('p', { class: 'pre' }, w.notes) : null,
      !dayInfoText(w) && !w.notes ? el('p', { class: 'muted small' }, 'No day info logged.') : null,
    ),
    ...w.entries.map((e) => {
      const ex = db.exerciseById(e.exercise_id);
      const activity = db.isActivity(ex);
      return el('section', { class: `card ${activity ? 'lift activity' : ''}` },
        el('h3', { class: 'lift-title' }, ex?.name || 'Deleted exercise'),
        activity && activityText(e) ? el('p', {}, activityText(e)) : null,
        e.notes ? el('p', { class: 'muted small pre' }, e.notes) : null,
        e.sets.length ? el('div', { class: 'sets-readonly' }, e.sets.map((s) => el('div', { class: 'set-line' },
          el('span', { class: 'set-num' }, String(s.set_number || '')),
          el('span', {}, fmtSet(s)),
          s.effort ? el('span', { class: 'tag effort-tag', dataset: { e: s.effort } }, effortSymbol(s.effort)) : null,
        ))) : null,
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
      el('button', { type: 'button', class: 'btn', onclick: () => saveAsTemplate(formFromWorkout(w), w.title || '') }, 'Save workout'),
    ),
    el('button', {
      type: 'button', class: 'link-danger',
      onclick: async () => { if (await confirmDelete(w)) { resetHistory(); location.replace(historyHome); } },
    }, 'Delete workout'),
  );
}

// ---------- Edit ----------
export async function openWorkoutEdit(id) {
  await db.loadCore();
  let w;
  try { w = await db.getWorkout(id); } catch (err) { showError(err); return; }
  if (!w) { location.hash = historyHome; return; }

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
          if (!clean.entries.length) { toast('A workout needs at least one lift or activity. Delete it instead?', true); return; }
          e.currentTarget.disabled = true;
          try {
            await db.saveWorkout(id, clean, false);
            resetHistory(); clearLastPerformance();
            toast('Workout updated');
            dirty = false;
            // If the date changed, the calendar should land on the new day.
            if (historyHome.startsWith('#/history/calendar/')) historyHome = `#/history/calendar/${clean.performed_on}`;
            location.replace(`#/history/${id}`);
          } catch (err) { showError(err); e.currentTarget.disabled = false; }
        },
      }, 'Save changes'),
    ),
    el('button', {
      type: 'button', class: 'link-danger',
      onclick: async () => {
        if (!confirm('Delete this workout and everything in it? This can’t be undone.')) return;
        try {
          await db.deleteWorkout(id);
          resetHistory(); clearLastPerformance();
          toast('Workout deleted');
          location.replace(historyHome);
        } catch (err) { showError(err); }
      },
    }, 'Delete workout'),
  );
  renderWorkoutForm($('#workout-root'), form, { onChange: () => { dirty = true; }, actions, dayInfoOpen: true });
}
