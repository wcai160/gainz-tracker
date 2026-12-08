// Progress tab: per-exercise chart + records, and a bodyweight trend.
import { fill, el, $, show, showError, fmtNum, fmtSet, shortDate, dayLabel, exerciseSelect, SETTINGS_ACTION } from './ui.js';
import * as db from './db.js';

const charts = [];
const PREF_KEY = 'gainz:progress-exercise';
const INK_MUTED = '#8d97a5';
const GRID = 'rgba(141, 151, 165, 0.15)';
const ACCENT = '#4ade80';

function destroyCharts() {
  while (charts.length) charts.pop().destroy();
}

function lineChart(canvas, labels, values, unit) {
  // One series: no legend; crosshair-style tooltip on hover/tap anywhere along x.
  const chart = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        data: values, borderColor: ACCENT, backgroundColor: 'rgba(74, 222, 128, 0.12)', fill: true,
        borderWidth: 2, tension: 0.2, pointRadius: 4, pointHoverRadius: 6, pointBackgroundColor: ACCENT,
        pointBorderColor: '#1b2027', pointBorderWidth: 2,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { displayColors: false, callbacks: { label: (ctx) => `${fmtNum(ctx.parsed.y)} ${unit}` } },
      },
      scales: {
        x: { ticks: { color: INK_MUTED, maxRotation: 0, autoSkip: true, maxTicksLimit: 6 }, grid: { display: false } },
        y: { ticks: { color: INK_MUTED, maxTicksLimit: 6 }, grid: { color: GRID }, border: { display: false } },
      },
    },
  });
  charts.push(chart);
}

export async function openProgress() {
  show('progress', { title: 'Progress', action: SETTINGS_ACTION });
  destroyCharts();
  const root = $('#progress-root');
  fill(root, el('p', { class: 'muted' }, 'Loading…'));
  await db.loadCore();

  const exercises = db.state.exercises;
  let selected = null;
  try { selected = Number(localStorage.getItem(PREF_KEY)) || null; } catch { /* ignore */ }
  if (!exercises.some((e) => e.id === selected)) selected = exercises[0]?.id ?? null;

  const exerciseBox = el('div');
  const bodyweightBox = el('section', { class: 'card' });

  fill(root, 
    exercises.length
      ? el('div', { class: 'field' }, el('span', { class: 'label' }, 'Exercise'),
        exerciseSelect(exercises, db.state.muscleGroups, selected, (id) => {
          try { localStorage.setItem(PREF_KEY, String(id)); } catch { /* ignore */ }
          renderExercise(exerciseBox, id);
        }))
      : el('p', { class: 'empty' }, 'Log a workout to see progress here.'),
    exerciseBox,
    bodyweightBox,
  );
  if (selected != null) renderExercise(exerciseBox, selected);
  renderBodyweight(bodyweightBox);
}

async function renderExercise(box, exerciseId, chosenLabel = null) {
  fill(box, el('p', { class: 'muted' }, 'Loading…'));
  let sets;
  try { sets = await db.exerciseHistory(exerciseId); } catch (err) { showError(err); fill(box, ); return; }
  // Destroy only this box's chart (bodyweight chart lives elsewhere).
  for (let i = charts.length - 1; i >= 0; i -= 1) {
    if (box.contains(charts[i].canvas)) charts.splice(i, 1)[0].destroy();
  }
  if (!sets.length) {
    fill(box, el('section', { class: 'card' }, el('p', { class: 'muted' }, 'No submitted sets for this exercise yet.')));
    return;
  }

  // Sets can use different units (lb, lb per side, pin #...). Compare like with like.
  const labelOf = (s) => s.weight_label || '';
  const labelCounts = new Map();
  for (const s of sets) labelCounts.set(labelOf(s), (labelCounts.get(labelOf(s)) || 0) + 1);
  const labels = [...labelCounts.keys()];
  const label = chosenLabel != null && labelCounts.has(chosenLabel) ? chosenLabel : labelOf(sets[0]); // most recent
  const same = sets.filter((s) => labelOf(s) === label);
  const numeric = same.filter((s) => s.weight != null && s.weight !== '');

  // Top weight per workout day.
  const byDay = new Map();
  for (const s of numeric) {
    const w = Number(s.weight);
    if (!byDay.has(s.performed_on) || w > byDay.get(s.performed_on)) byDay.set(s.performed_on, w);
  }
  const days = [...byDay.keys()].sort();

  // Records.
  const heaviest = numeric.reduce((best, s) => (!best || Number(s.weight) > Number(best.weight) || (Number(s.weight) === Number(best.weight) && s.reps > best.reps) ? s : best), null);
  const e1rm = (s) => Number(s.weight) * (1 + s.reps / 30); // Epley estimate
  const bestE1rm = numeric.filter((s) => s.reps <= 12 && Number(s.weight) > 0)
    .reduce((best, s) => (!best || e1rm(s) > e1rm(best) ? s : best), null);
  const mostReps = same.reduce((best, s) => (!best || s.reps > best.reps ? s : best), null);
  const sessions = new Set(sets.map((s) => s.workout_id)).size;

  const tile = (name, value, sub) => el('div', { class: 'stat' },
    el('div', { class: 'stat-name' }, name), el('div', { class: 'stat-value' }, value), sub ? el('div', { class: 'stat-sub' }, sub) : null);

  const canvas = el('canvas', { 'aria-label': 'Top weight per workout', role: 'img' });

  // Recent sessions (also serves as the table view of the chart's data).
  const sessionsByWorkout = new Map();
  for (const s of sets) {
    if (!sessionsByWorkout.has(s.workout_id)) sessionsByWorkout.set(s.workout_id, { date: s.performed_on, sets: [], notes: s.notes });
    sessionsByWorkout.get(s.workout_id).sets.push(s);
  }
  const recent = [...sessionsByWorkout.entries()]
    .sort((a, b) => b[1].date.localeCompare(a[1].date)).slice(0, 12);

  fill(box, 
    labels.length > 1 ? el('div', { class: 'chips label-chips' }, labels.map((l) => el('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(l === label),
      onclick: () => renderExercise(box, exerciseId, l),
    }, `${l || 'no unit'} (${labelCounts.get(l)})`))) : null,
    el('div', { class: 'stats' },
      tile('Heaviest', heaviest ? fmtSet(heaviest) : '—', heaviest ? shortDate(heaviest.performed_on) : null),
      tile('Est. 1-rep max', bestE1rm ? `${fmtNum(Math.round(e1rm(bestE1rm)))} ${label}` : '—', bestE1rm ? `from ${fmtSet(bestE1rm)}` : null),
      tile('Most reps', mostReps ? `${mostReps.reps}` : '—', mostReps ? fmtSet(mostReps) : null),
      tile('Sessions', String(sessions), `${sets.length} sets`),
    ),
    el('section', { class: 'card' },
      el('h2', {}, `Top weight per workout${label ? ` (${label})` : ''}`),
      days.length >= 2
        ? el('div', { class: 'chart-wrap' }, canvas)
        : el('p', { class: 'muted small' }, days.length ? 'Log this lift on one more day to see a trend.' : 'These sets have no number to chart.'),
    ),
    el('section', { class: 'card' },
      el('h2', {}, 'Recent sessions'),
      recent.map(([, r]) => el('div', { class: 'session-line' },
        el('div', { class: 'session-date' }, dayLabel(r.date)),
        el('div', {}, r.sets.sort((a, b) => (a.set_number || 0) - (b.set_number || 0)).map(fmtSet).join(', ')),
        r.notes ? el('div', { class: 'muted small' }, r.notes) : null,
      )),
    ),
  );
  if (days.length >= 2 && window.Chart) lineChart(canvas, days.map(shortDate), days.map((d) => byDay.get(d)), label);
}

async function renderBodyweight(box) {
  let rows;
  try { rows = await db.bodyweightHistory(); } catch (err) { console.warn(err); return; }
  const canvas = el('canvas', { 'aria-label': 'Bodyweight over time', role: 'img' });
  const latest = rows[rows.length - 1];
  fill(box, 
    el('h2', {}, 'Bodyweight'),
    latest ? el('p', {}, el('b', {}, `${fmtNum(latest.bodyweight)} lb`), el('span', { class: 'muted small' }, ` on ${shortDate(latest.performed_on)}`)) : null,
    rows.length >= 2
      ? el('div', { class: 'chart-wrap' }, canvas)
      : el('p', { class: 'muted small' }, rows.length ? 'Log bodyweight on another day to see a trend.' : 'Add bodyweight in “Day info” when you log a workout.'),
  );
  if (rows.length >= 2 && window.Chart) lineChart(canvas, rows.map((r) => shortDate(r.performed_on)), rows.map((r) => Number(r.bodyweight)), 'lb');
}
