// Progress tab: per-exercise chart + records, and a bodyweight trend.
import { fill, el, $, show, showError, fmtNum, fmtSet, effortSymbol, shortDate, dayLabel, parseLocalDate, exerciseSelect } from './ui.js';
import * as db from './db.js';

const charts = [];
const PREF_KEY = 'gainz:progress-exercise';
const INK_MUTED = '#8d97a5';
const GRID = 'rgba(141, 151, 165, 0.15)';
const ACCENT = '#4ade80';

function destroyCharts() {
  while (charts.length) charts.pop().destroy();
}

// Date range shared by both charts.
const RANGES = [['1M', 30], ['3M', 91], ['1Y', 365], ['All', null]];
const RANGE_KEY = 'gainz:progress-range';
let rangeName = 'All';
try { rangeName = localStorage.getItem(RANGE_KEY) || 'All'; } catch { /* ignore */ }
const rangeDays = () => (RANGES.find(([n]) => n === rangeName) || RANGES[3])[1];
const DAY = 86400000;

function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
function rangeStart() { const days = rangeDays(); return days == null ? null : startOfToday() - days * DAY; }
function inRange(iso) { const start = rangeStart(); return start == null || parseLocalDate(iso).getTime() >= start; }

// points: [{ t: ms timestamp, y: number, title: string, label: string }], oldest first.
// X axis is a real timeline, so gaps between workouts show as gaps.
// Readable date ticks: weekly for short spans, month starts for longer ones.
function dateTicks(minT, maxT) {
  const spanDays = (maxT - minT) / DAY;
  const ticks = [];
  if (spanDays <= 45) {
    const step = spanDays <= 14 ? 2 : 7;
    for (let t = startOfDay(minT); t <= maxT; t += step * DAY) ticks.push(t);
    return ticks;
  }
  const monthStep = spanDays <= 200 ? 1 : spanDays <= 450 ? 2 : spanDays <= 1100 ? 3 : 6;
  const d = new Date(minT); d.setDate(1); d.setHours(0, 0, 0, 0);
  if (d.getTime() < minT) d.setMonth(d.getMonth() + 1);
  while (d.getMonth() % monthStep !== 0) d.setMonth(d.getMonth() + 1);
  for (; d.getTime() <= maxT; d.setMonth(d.getMonth() + monthStep)) ticks.push(d.getTime());
  return ticks;
}
function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

// Split long text into lines for the chart tooltip (it doesn't wrap on its own).
function wrapText(text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && (line + ' ' + word).length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

// points: [{ t, y, title, label (string or lines), footer? (lines) }]
function timeChart(canvas, points) {
  const start = rangeStart();
  const minT = start ?? points[0].t;
  const maxT = start != null ? startOfToday() : points[points.length - 1].t;
  const spanDays = (maxT - minT) / DAY;
  const fmtTick = (v) => {
    const d = new Date(v);
    if (spanDays <= 45) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const month = d.toLocaleDateString(undefined, { month: 'short' });
    return spanDays > 330 ? `${month} '${String(d.getFullYear()).slice(2)}` : month;
  };
  const pad = Math.max(DAY / 2, (maxT - minT) * 0.02);
  const chart = new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [{
        data: points.map((p) => ({ x: p.t, y: p.y })),
        borderColor: ACCENT, backgroundColor: 'rgba(74, 222, 128, 0.12)', fill: true,
        borderWidth: 2, tension: 0, pointRadius: 4, pointHoverRadius: 6, pointHitRadius: 12, pointBackgroundColor: ACCENT,
        pointBorderColor: '#1b2027', pointBorderWidth: 2,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: (items) => points[items[0].dataIndex].title,
            label: (item) => points[item.dataIndex].label,
            footer: (items) => points[items[0].dataIndex].footer || [],
          },
          footerFont: { weight: 'normal', style: 'italic' },
          footerColor: '#c9d1db',
          footerMarginTop: 8,
          bodySpacing: 3,
          padding: 10,
        },
      },
      scales: {
        x: {
          type: 'linear', min: minT - pad, max: maxT + pad,
          ticks: { color: INK_MUTED, maxRotation: 0, autoSkip: true, autoSkipPadding: 12, callback: fmtTick },
          afterBuildTicks: (axis) => { axis.ticks = dateTicks(minT, maxT).map((value) => ({ value })); },
          grid: { display: false },
        },
        y: { ticks: { color: INK_MUTED, maxTicksLimit: 6 }, grid: { color: GRID }, border: { display: false } },
      },
    },
  });
  charts.push(chart);
}

let current = { exerciseId: null, label: null };

export async function openProgress() {
  show('progress', { title: 'Progress' });
  destroyCharts();
  const root = $('#progress-root');
  fill(root, el('p', { class: 'muted' }, 'Loading…'));
  await db.loadCore();

  const exercises = db.state.exercises.filter((e) => !db.isActivity(e)); // charts are for lifts
  let selected = null;
  try { selected = Number(localStorage.getItem(PREF_KEY)) || null; } catch { /* ignore */ }
  if (!exercises.some((e) => e.id === selected)) selected = exercises[0]?.id ?? null;

  const exerciseBox = el('div');
  const bodyweightBox = el('section', { class: 'card' });
  const rangeRow = el('div', { class: 'chips range-chips', role: 'group', 'aria-label': 'Chart date range' });
  const renderRange = () => fill(rangeRow, RANGES.map(([name]) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(name === rangeName),
    onclick: () => {
      rangeName = name;
      try { localStorage.setItem(RANGE_KEY, name); } catch { /* ignore */ }
      renderRange();
      if (current.exerciseId != null) renderExercise(exerciseBox, current.exerciseId, current.label);
      for (let i = charts.length - 1; i >= 0; i -= 1) if (bodyweightBox.contains(charts[i].canvas)) charts.splice(i, 1)[0].destroy();
      renderBodyweight(bodyweightBox);
    },
  }, name)));
  renderRange();

  fill(root, 
    exercises.length
      ? el('div', { class: 'field' }, el('span', { class: 'label' }, 'Exercise'),
        exerciseSelect(exercises, db.state.muscleGroups, selected, (id) => {
          try { localStorage.setItem(PREF_KEY, String(id)); } catch { /* ignore */ }
          renderExercise(exerciseBox, id);
        }))
      : el('p', { class: 'empty' }, 'Log a workout to see progress here.'),
    exercises.length ? rangeRow : null,
    exerciseBox,
    bodyweightBox,
  );
  if (selected != null) renderExercise(exerciseBox, selected);
  renderBodyweight(bodyweightBox);
}

async function renderExercise(box, exerciseId, chosenLabel = null) {
  current = { exerciseId, label: chosenLabel };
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

  // Heaviest set on each date (within the chosen range).
  const byDay = new Map();
  for (const s of numeric) {
    if (!inRange(s.performed_on)) continue;
    const best = byDay.get(s.performed_on);
    if (!best || Number(s.weight) > Number(best.weight) || (Number(s.weight) === Number(best.weight) && s.reps > best.reps)) byDay.set(s.performed_on, s);
  }
  const days = [...byDay.keys()].sort();
  // Tooltip: every set logged that day (this unit), with effort, plus that day's notes.
  const setsByDay = new Map();
  for (const s of same) {
    if (!byDay.has(s.performed_on)) continue;
    if (!setsByDay.has(s.performed_on)) setsByDay.set(s.performed_on, []);
    setsByDay.get(s.performed_on).push(s);
  }
  const points = days.map((d) => {
    const daySets = setsByDay.get(d).slice().sort((a, b) => a.workout_id - b.workout_id || (a.set_number || 0) - (b.set_number || 0));
    const notes = [...new Set(daySets.map((s) => (s.notes || '').trim()).filter(Boolean))];
    return {
      t: parseLocalDate(d).getTime(),
      y: Number(byDay.get(d).weight),
      title: `${dayLabel(d)} · ${daySets.length} set${daySets.length === 1 ? '' : 's'}`,
      label: daySets.map((s, i) => `${i + 1}.  ${fmtSet(s)}${s.effort ? `   ${effortSymbol(s.effort)}` : ''}`),
      footer: notes.flatMap((n) => wrapText(`“${n}”`, 34)),
    };
  });

  // Records.
  const heaviest = numeric.reduce((best, s) => (!best || Number(s.weight) > Number(best.weight) || (Number(s.weight) === Number(best.weight) && s.reps > best.reps) ? s : best), null);
  const e1rm = (s) => Number(s.weight) * (1 + s.reps / 30); // Epley estimate
  const bestE1rm = numeric.filter((s) => s.reps <= 12 && Number(s.weight) > 0)
    .reduce((best, s) => (!best || e1rm(s) > e1rm(best) ? s : best), null);
  const mostReps = same.reduce((best, s) => (!best || s.reps > best.reps ? s : best), null);
  const sessions = new Set(sets.map((s) => s.workout_id)).size;

  const tile = (name, value, sub) => el('div', { class: 'stat' },
    el('div', { class: 'stat-name' }, name), el('div', { class: 'stat-value' }, value), sub ? el('div', { class: 'stat-sub' }, sub) : null);

  const canvas = el('canvas', { 'aria-label': 'Weight over time', role: 'img' });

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
      el('h2', {}, `Weight over time${label ? ` (${label})` : ''}`),
      el('p', { class: 'muted small chart-note' }, 'Heaviest set on each date. Tap a point to see every set.'),
      days.length >= 2
        ? el('div', { class: 'chart-wrap' }, canvas)
        : el('p', { class: 'muted small' }, days.length ? 'Only one workout in this range. Try a longer range.'
          : numeric.length ? 'No workouts in this range. Try a longer range.' : 'These sets have no number to chart.'),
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
  if (days.length >= 2 && window.Chart) timeChart(canvas, points);
}

async function renderBodyweight(box) {
  let rows;
  try { rows = await db.bodyweightHistory(); } catch (err) { console.warn(err); return; }
  const canvas = el('canvas', { 'aria-label': 'Bodyweight over time', role: 'img' });
  const latest = rows[rows.length - 1];
  const shown = rows.filter((r) => inRange(r.performed_on));
  fill(box, 
    el('h2', {}, 'Bodyweight'),
    latest ? el('p', {}, el('b', {}, `${fmtNum(latest.bodyweight)} lb`), el('span', { class: 'muted small' }, ` on ${shortDate(latest.performed_on)}`)) : null,
    shown.length >= 2
      ? el('div', { class: 'chart-wrap' }, canvas)
      : el('p', { class: 'muted small' }, !rows.length ? 'Add bodyweight in “Day info” when you log a workout.'
        : rows.length === 1 ? 'Log bodyweight on another day to see a trend.' : 'Not enough entries in this range. Try a longer range.'),
  );
  if (shown.length >= 2 && window.Chart) {
    timeChart(canvas, shown.map((r) => ({ t: parseLocalDate(r.performed_on).getTime(), y: Number(r.bodyweight), title: dayLabel(r.performed_on), label: `${fmtNum(r.bodyweight)} lb` })));
  }
}
