// Today's start screen (before a workout is started): weekly-goal streak, this week's
// days, the last workout, and recent highlights. Also the Settings page.
import { fill, el, $, show, showError, dayLabel, shortDate, fmtNum, localDateISO, parseLocalDate } from './ui.js';
import * as db from './db.js';
import { workoutTags, isActivityEntry, shortName } from './tags.js';

const DAY = 86400000;
export const DEFAULT_GOAL = 3;

export function weeklyGoal() {
  const g = Number(db.prefs().weekly_goal);
  return Number.isInteger(g) && g >= 1 && g <= 7 ? g : DEFAULT_GOAL;
}

// Weeks start on Sunday (same as the calendar).
function weekStart(iso) {
  const d = parseLocalDate(iso);
  d.setDate(d.getDate() - d.getDay());
  return localDateISO(d);
}
function addDays(iso, n) {
  const d = parseLocalDate(iso);
  d.setDate(d.getDate() + n);
  return localDateISO(d);
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- Streak ----------
// A week counts when it has at least `goal` workouts. The streak is the run of
// counted weeks up to last week, plus this week once it's reached the goal.
export function streakInfo(dates, goal, today = localDateISO()) {
  const perWeek = new Map();
  for (const d of dates) { const w = weekStart(d); perWeek.set(w, (perWeek.get(w) || 0) + 1); }
  const thisWeek = weekStart(today);
  const thisCount = perWeek.get(thisWeek) || 0;
  let streak = 0;
  for (let w = addDays(thisWeek, -7); (perWeek.get(w) || 0) >= goal; w = addDays(w, -7)) streak += 1;
  if (thisCount >= goal) streak += 1;
  return { streak, thisCount, goal, lastWeekMet: (perWeek.get(addDays(thisWeek, -7)) || 0) >= goal };
}

// ---------- Highlights ----------
const e1rm = (w, r) => w * (1 + r / 30); // Epley estimate

// Per lift: one "session" per workout with its heaviest set and best estimated 1-rep max.
function liftSessions(workouts) {
  const byEx = new Map();
  for (const w of workouts) {
    for (const e of w.entries) {
      if (isActivityEntry(e)) continue;
      const sets = e.sets.filter((s) => s.weight != null && Number(s.weight) > 0 && s.reps > 0);
      if (!sets.length) continue;
      const label = sets[0].weight_label || '';
      const same = sets.filter((s) => (s.weight_label || '') === label);
      const top = same.reduce((b, s) => (Number(s.weight) > Number(b.weight) || (Number(s.weight) === Number(b.weight) && s.reps > b.reps) ? s : b));
      const best = same.filter((s) => s.reps <= 15).reduce((b, s) => (!b || e1rm(Number(s.weight), s.reps) > e1rm(Number(b.weight), b.reps) ? s : b), null) || top;
      if (!byEx.has(e.exercise_id)) byEx.set(e.exercise_id, []);
      byEx.get(e.exercise_id).push({
        date: w.performed_on, workoutId: w.id, label,
        topW: Number(top.weight), topR: top.reps,
        bestW: Number(best.weight), bestR: best.reps, e1: e1rm(Number(best.weight), best.reps),
      });
    }
  }
  for (const list of byEx.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.workoutId - b.workoutId);
  return byEx;
}

const fmtW = (w, label) => `${fmtNum(w)}${label ? ` ${label}` : ''}`;

// Rules (strongest per lift wins):
//  - New heaviest: in the last 14 days, a top set heavier than anything before it (all time, same unit)
//  - Climbing: top weight up at least 10 and 5% from the first session in the last 8 weeks
//  - On a roll: 4+ sessions in a row without going backwards, with 3+ of them improving
export function findHighlights(byEx, olderSets, today = localDateISO()) {
  const out = [];
  const recentCutoff = addDays(today, -14);
  for (const [exId, list] of byEx) {
    const ex = db.exerciseById(exId);
    if (!ex || list.length < 2) continue;
    const last = list[list.length - 1];
    if (last.date < addDays(today, -21)) continue; // not done lately
    const label = last.label;
    const same = list.filter((s) => s.label === label);
    if (same.length < 2) continue;
    const candidates = [];

    // New heaviest.
    if (last.date >= recentCutoff) {
      const before = same.slice(0, -1).map((s) => s.topW);
      for (const s of olderSets.get(exId) || []) if ((s.weight_label || '') === label) before.push(Number(s.weight));
      const prevBest = Math.max(...before);
      if (before.length && last.topW > prevBest) {
        candidates.push({
          score: 300 + (last.topW - prevBest), kind: 'pr', exId, date: last.date,
          title: `New heaviest ${ex.name}`, detail: `${fmtW(last.topW, label)} × ${last.topR} · previous best ${fmtW(prevBest, label)}`,
        });
      }
    }

    // Climbing.
    const first = same[0];
    const gain = last.topW - first.topW;
    if (gain >= 10 && gain / first.topW >= 0.05) {
      const weeks = Math.max(1, Math.round((parseLocalDate(last.date) - parseLocalDate(first.date)) / (7 * DAY)));
      candidates.push({
        score: 200 + gain, kind: 'climb', exId, date: last.date,
        title: `${ex.name} up ${fmtW(gain, label)} in ${plural(weeks, 'week')}`,
        detail: `${fmtW(first.topW, label)} → ${fmtW(last.topW, label)} (since ${shortDate(first.date)})`,
      });
    }

    // On a roll.
    let run = 1; let ups = 0;
    for (let i = same.length - 1; i > 0; i -= 1) {
      if (same[i].e1 + 0.01 < same[i - 1].e1) break;
      run += 1;
      if (same[i].e1 > same[i - 1].e1 + 0.01) ups += 1;
    }
    if (run >= 4 && ups >= 3) {
      const from = same[same.length - run];
      candidates.push({
        score: 100 + run, kind: 'roll', exId, date: last.date,
        title: `${ex.name}: improving ${run} sessions in a row`,
        detail: `${fmtW(from.bestW, label)} × ${from.bestR} → ${fmtW(last.bestW, label)} × ${last.bestR}`,
      });
    }

    // Climbing to a new best: tell the bigger story (the climb) and mention the best.
    const pr = candidates.find((c) => c.kind === 'pr');
    const climb = candidates.find((c) => c.kind === 'climb');
    if (pr && climb) {
      climb.detail += ' · new heaviest';
      climb.score = 250 + gain;
      candidates.splice(candidates.indexOf(pr), 1);
    }
    if (candidates.length) out.push(candidates.sort((a, b) => b.score - a.score)[0]);
  }
  return out.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date)).slice(0, 3);
}

// ---------- Rendering ----------
const ICON = { pr: '🏆', climb: '📈', roll: '⚡' };

// Fills the two placeholders the Today start screen gives us: `top` (goal + week) and `bottom` (highlights).
export async function renderHome(top, bottom) {
  const today = localDateISO();
  const goal = weeklyGoal();
  try {
    await db.loadCore();
    const [dates, recent] = await Promise.all([
      db.workoutDates(addDays(weekStart(today), -7 * 53)),
      db.listWorkoutsBetween(addDays(today, -56), today),
    ]);
    const info = streakInfo(dates, goal, today);
    fill(top, weekCard(info, recent, today));

    const byEx = liftSessions(recent);
    const windowStart = parseLocalDate(addDays(today, -56)).toISOString();
    const older = await db.setsBefore([...byEx.keys()], windowStart);
    const highlights = findHighlights(byEx, older, today);
    fill(bottom, highlights.length ? el('section', { class: 'card highlights' },
      el('h2', {}, 'Recent highlights'),
      highlights.map((h) => el('button', {
        type: 'button', class: `highlight ${h.kind}`,
        onclick: () => { try { localStorage.setItem('gainz:progress-exercise', String(h.exId)); } catch { /* ignore */ } location.hash = '#/progress'; },
      },
        el('span', { class: 'hl-icon', 'aria-hidden': 'true' }, ICON[h.kind]),
        el('span', { class: 'hl-text' }, el('b', {}, h.title), el('span', { class: 'muted small' }, h.detail)),
        el('span', { class: 'chev', 'aria-hidden': 'true' }, '›'),
      )),
    ) : null);
  } catch (err) {
    console.warn('Home summary unavailable', err);
    fill(top); fill(bottom);
  }
}

function weekCard({ streak, thisCount }, recent, today) {
  const goal = weeklyGoal();
  const ws = weekStart(today);
  const byDay = new Map();
  for (const w of recent) {
    if (w.performed_on < ws) continue;
    if (!byDay.has(w.performed_on)) byDay.set(w.performed_on, []);
    byDay.get(w.performed_on).push(w);
  }
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const strip = el('div', { class: 'week-strip' }, days.map((iso) => {
    const tags = (byDay.get(iso) || []).flatMap(workoutTags);
    const d = parseLocalDate(iso);
    return el('button', {
      type: 'button', class: ['cal-day', iso === today ? 'today' : '', iso > today ? 'future' : ''].filter(Boolean).join(' '),
      'aria-label': `${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${tags.length ? `: ${tags.map((t) => t.label).join(', ')}` : ''}`,
      onclick: () => { location.hash = `#/history/calendar/${iso}`; },
    },
      el('span', { class: 'cal-dow-sm' }, 'SMTWTFS'[d.getDay()]),
      el('span', { class: 'cal-num' }, String(d.getDate())),
      tags.slice(0, 2).map((t) => el('span', { class: `cal-tag ${t.kind}` }, t.label)),
      tags.length > 2 ? el('span', { class: 'cal-more' }, `+${tags.length - 2}`) : null,
    );
  }));

  const pips = el('span', { class: 'pips', 'aria-hidden': 'true' },
    Array.from({ length: goal }, (_, i) => el('span', { class: `pip ${i < thisCount ? 'on' : ''}` })));
  const streakLine = streak
    ? el('div', { class: 'streak' }, el('span', { class: 'streak-n' }, `🔥 ${streak}-week streak`))
    : el('div', { class: 'streak' }, el('span', { class: 'streak-n' }, `Goal: ${goal} a week`));
  const left = Math.max(0, goal - thisCount);
  const sub = thisCount >= goal ? 'Goal reached this week 💪'
    : `${left} more this week to ${streak ? 'keep the streak going' : 'start a streak'}`;

  // Most recent workout (any day before or including today).
  const last = [...recent].filter((w) => w.performed_on <= today).sort((a, b) => b.performed_on.localeCompare(a.performed_on) || b.id - a.id)[0];
  let lastLine = null;
  if (last) {
    const ago = Math.round((parseLocalDate(today) - parseLocalDate(last.performed_on)) / DAY);
    const what = shortName(last.title) || workoutTags(last).map((t) => t.label).join(' + ');
    lastLine = el('button', {
      type: 'button', class: 'last-workout', onclick: () => { location.hash = `#/history/${last.id}`; },
    }, el('span', { class: 'lw-text small' }, el('span', { class: 'muted' }, 'Last workout: '), `${what} · ${dayLabel(last.performed_on)}${ago > 1 ? ` (${ago} days ago)` : ''}`),
    el('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
  }

  return el('section', { class: 'card week-card' },
    el('div', { class: 'week-head' },
      streakLine,
      el('div', { class: 'week-progress' }, el('span', { class: 'small' }, `${thisCount} of ${goal} this week`), pips),
    ),
    el('p', { class: 'muted small week-sub' }, sub),
    strip,
    lastLine,
  );
}

// ---------- Settings (#/settings) ----------
export async function openPrefs({ logOut }) {
  show('prefs', { title: 'Settings', back: '#/today' });
  const root = $('#prefs-root');
  await db.loadCore();
  let goal = weeklyGoal();
  const status = el('span', { class: 'muted small' }, '');
  const chips = el('div', { class: 'chips goal-chips', role: 'group', 'aria-label': 'Workouts per week' });
  const render = () => fill(chips, [1, 2, 3, 4, 5, 6, 7].map((n) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(n === goal),
    onclick: async () => {
      if (n === goal) return;
      const before = goal; goal = n; render(); status.textContent = 'Saving…';
      try { await db.savePrefs({ weekly_goal: n }); status.textContent = 'Saved'; } catch (err) { goal = before; render(); status.textContent = ''; showError(err); }
    },
  }, String(n))));
  render();

  const email = db.state.session?.user?.email || '';
  fill(root,
    el('section', { class: 'card' },
      el('h2', {}, 'Weekly goal'),
      el('p', { class: 'muted small' }, 'Workouts per week. Weeks you hit the goal build your streak on the Today screen. Activities like tennis count too.'),
      chips,
      el('div', { class: 'goal-status' }, status),
    ),
    el('section', { class: 'card' },
      el('h2', {}, 'Account'),
      el('p', { class: 'muted small' }, `Signed in as ${email.replace(/@example\.com$/, '')}`),
      el('button', { type: 'button', class: 'btn btn-danger', onclick: logOut }, 'Log out'),
    ),
  );
}

