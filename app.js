'use strict';

// ---------- Constants ----------
// Starter muscle groups for brand-new users. After that, groups live in the database
// (muscle_groups table) and are edited on the Groups screen.
const DEFAULT_MUSCLE_GROUPS = [
  'Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Forearms',
  'Core', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Cardio',
];
const EFFORT_LABELS = { 1: 'Easy', 2: 'Moderate', 3: 'Hard', 4: 'Max' };

// ---------- State ----------
let sb = null;            // Supabase client
let session = null;       // current auth session
let exercises = [];       // current user's exercises, each with groupIds: [muscle_group ids]
let muscleGroups = [];    // current user's muscle groups [{id, name, sort_order}], in display order
let exercisesLoaded = false;
let currentExercise = null;
let currentSets = [];     // sets for currentExercise, newest first
let selectedEffort = null;
let chart = null;
let editGroups = new Set();

// ---------- Helpers ----------
const $ = (sel) => document.querySelector(sel);

// Small DOM builder. Children may be strings (always inserted as text, so user input is never parsed as HTML).
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

let toastTimer;
function toast(text, isError = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 4000 : 1800);
}

function showError(err) {
  console.error(err);
  // Table missing = the SQL migration hasn't been run yet.
  if (err?.code === 'PGRST205' || err?.code === '42P01') {
    toast('Database not updated yet: run sql/001_muscle_groups.sql in the Supabase SQL Editor.', true);
    return;
  }
  toast(err?.message || String(err), true);
}

function fmtWeight(w) {
  const n = Number(w);
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayLabel(d) {
  const today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(yesterday)) return 'Yesterday';
  const opts = { weekday: 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

function isConfigured() {
  const c = window.APP_CONFIG || {};
  return c.SUPABASE_URL && c.SUPABASE_PUBLISHABLE_KEY &&
    !c.SUPABASE_URL.includes('YOUR-') && !c.SUPABASE_PUBLISHABLE_KEY.includes('YOUR-');
}

// ---------- View switching ----------
const VIEWS = ['config', 'auth', 'list', 'exercise', 'edit', 'groups'];

function show(view, { title = 'Lifts', back = null, action = null } = {}) {
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  $('#title').textContent = title;
  document.title = title === 'Lifts' ? 'Lifts' : `${title} · Lifts`;

  const backBtn = $('#back-btn');
  backBtn.hidden = !back;
  backBtn.onclick = back ? () => { location.hash = back; } : null;

  const actionBtn = $('#header-action');
  actionBtn.hidden = !action;
  actionBtn.textContent = action ? action.label : '';
  actionBtn.onclick = action ? action.onClick : null;

  window.scrollTo(0, 0);
}

// ---------- Router ----------
async function route() {
  try {
    if (!isConfigured()) return show('config', { title: 'Setup' });
    if (!session) return show('auth', { title: 'Lifts' });

    const h = location.hash;
    let m;
    if ((m = h.match(/^#\/ex\/(\d+)$/))) return await openExercise(Number(m[1]));
    if ((m = h.match(/^#\/edit\/(\d+)$/))) return await openEdit(Number(m[1]));
    if (h === '#/new') return await openEdit(null);
    if (h === '#/groups') return await openGroups();
    return await openList();
  } catch (err) {
    showError(err);
  }
}

// ---------- Auth ----------
function setAuthBusy(busy) {
  $('#login-btn').disabled = busy;
  $('#signup-btn').disabled = busy;
}

async function handleLogin(e) {
  e.preventDefault();
  const email = $('#auth-email').value.trim();
  const password = $('#auth-password').value;
  $('#auth-msg').textContent = '';
  setAuthBusy(true);
  const { error } = await sb.auth.signInWithPassword({ email, password });
  setAuthBusy(false);
  if (error) $('#auth-msg').textContent = error.message;
}

async function handleSignup() {
  const form = $('#auth-form');
  if (!form.reportValidity()) return;
  const email = $('#auth-email').value.trim();
  const password = $('#auth-password').value;
  $('#auth-msg').textContent = '';
  setAuthBusy(true);
  const { data, error } = await sb.auth.signUp({ email, password });
  setAuthBusy(false);
  if (error) {
    $('#auth-msg').textContent = error.message;
  } else if (!data.session) {
    // Only happens if email confirmation is turned on in Supabase.
    $('#auth-msg').textContent = 'Check your email to confirm your account, then log in.';
  }
}

async function handleLogout() {
  const { error } = await sb.auth.signOut();
  if (error) showError(error);
}

// ---------- Data: exercises + muscle groups ----------
async function loadExercises(force = false) {
  if (exercisesLoaded && !force) return;
  const [exRes, mgRes, linkRes] = await Promise.all([
    sb.from('exercises').select('id, name, notes').order('name'),
    sb.from('muscle_groups').select('id, name, sort_order').order('sort_order').order('name'),
    sb.from('exercise_muscle_groups').select('exercise_id, muscle_group_id'),
  ]);
  for (const r of [exRes, mgRes, linkRes]) if (r.error) throw r.error;

  muscleGroups = mgRes.data;
  // Brand-new user (no groups, no exercises): give them the starter list.
  if (!muscleGroups.length && !exRes.data.length) muscleGroups = await seedDefaultGroups();

  const byExercise = new Map();
  for (const l of linkRes.data) {
    if (!byExercise.has(l.exercise_id)) byExercise.set(l.exercise_id, []);
    byExercise.get(l.exercise_id).push(l.muscle_group_id);
  }
  exercises = exRes.data.map((ex) => ({ ...ex, groupIds: byExercise.get(ex.id) || [] }));
  exercisesLoaded = true;
}

async function seedDefaultGroups() {
  const rows = DEFAULT_MUSCLE_GROUPS.map((name, i) => ({ name, sort_order: i }));
  const { error } = await sb.from('muscle_groups').insert(rows);
  // 23505 = already seeded (e.g. from another tab); just re-read below.
  if (error && error.code !== '23505') throw error;
  const { data, error: e2 } = await sb.from('muscle_groups')
    .select('id, name, sort_order').order('sort_order').order('name');
  if (e2) throw e2;
  return data;
}

function groupName(id) {
  return muscleGroups.find((g) => g.id === id)?.name;
}

// Group ids in display order, ignoring any that no longer exist.
function orderedGroupIds(ids) {
  const pos = new Map(muscleGroups.map((g, i) => [g.id, i]));
  return ids.filter((id) => pos.has(id)).sort((a, b) => pos.get(a) - pos.get(b));
}

// ---------- List view ----------
async function openList() {
  show('list', {
    title: 'Exercises',
    action: { label: 'Groups', onClick: () => { location.hash = '#/groups'; } },
  });
  $('#user-email').textContent = session.user.email;
  await loadExercises(true);
  renderList();
}

function renderList() {
  const container = $('#exercise-list');
  container.replaceChildren();
  const q = $('#search').value.trim().toLowerCase();
  const visible = exercises.filter((ex) => !q || ex.name.toLowerCase().includes(q));

  if (exercises.length === 0) {
    container.append(el('div', { class: 'empty' }, 'No exercises yet.', el('br'), 'Tap “+ Exercise” to add your first one.'));
    return;
  }
  if (visible.length === 0) {
    container.append(el('div', { class: 'empty' }, 'No matches.'));
    return;
  }

  // An exercise appears under every muscle group it's tagged with; untagged ones go under "Other".
  const sections = [
    ...muscleGroups.map((g) => ({ id: g.id, name: g.name, items: visible.filter((ex) => ex.groupIds.includes(g.id)) })),
    { id: null, name: 'Other', items: visible.filter((ex) => orderedGroupIds(ex.groupIds).length === 0) },
  ];
  for (const { id: gid, name: gname, items } of sections) {
    if (!items.length) continue;
    container.append(el('div', { class: 'group-title' }, gname));
    container.append(el('div', { class: 'list' }, items.map((ex) => {
      const others = orderedGroupIds(ex.groupIds).filter((x) => x !== gid).map(groupName);
      return el('button', {
        class: 'list-item', type: 'button',
        onclick: () => { location.hash = `#/ex/${ex.id}`; },
      },
        el('div', {},
          el('div', {}, ex.name),
          others.length ? el('div', { class: 'tags' }, others.map((o) => el('span', { class: 'tag' }, o))) : null,
        ),
        el('span', { class: 'chev' }, '›'),
      );
    })));
  }
}

// ---------- Exercise view (log + chart + history) ----------
async function openExercise(id) {
  await loadExercises();
  const ex = exercises.find((e) => e.id === id);
  if (!ex) { location.hash = '#/'; return; }
  currentExercise = ex;

  renderPicker(ex.id);
  show('exercise', {
    title: 'Log',
    back: '#/',
    action: { label: 'Edit', onClick: () => { location.hash = `#/edit/${ex.id}`; } },
  });

  const notes = $('#ex-notes');
  notes.textContent = ex.notes || '';
  notes.hidden = !ex.notes;

  currentSets = [];
  renderHistory();
  renderChart();

  const { data, error } = await sb
    .from('sets')
    .select('id, weight, reps, effort, performed_at')
    .eq('exercise_id', id)
    .order('performed_at', { ascending: false })
    .limit(2000);
  if (error) throw error;
  if (currentExercise?.id !== id) return; // user navigated away meanwhile
  currentSets = data;

  // Prefill with the most recent set so repeating it is one tap.
  const last = currentSets[0];
  $('#log-weight').value = last ? fmtWeight(last.weight) : '';
  $('#log-reps').value = last ? last.reps : '';
  setEffort(null);

  renderHistory();
  renderChart();
}

// Dropdown of all exercises, grouped by primary (first) muscle group. Each exercise appears once.
function renderPicker(selectedId) {
  const picker = $('#ex-picker');
  const buckets = new Map([...muscleGroups.map((g) => [g.id, []]), [null, []]]);
  for (const ex of exercises) {
    const primary = orderedGroupIds(ex.groupIds)[0] ?? null;
    buckets.get(primary).push(ex);
  }
  picker.replaceChildren();
  for (const [gid, items] of buckets) {
    if (!items.length) continue;
    picker.append(el('optgroup', { label: gid == null ? 'Other' : groupName(gid) },
      items.map((ex) => el('option', { value: String(ex.id) }, ex.name))));
  }
  picker.value = String(selectedId);
}

function setEffort(value) {
  selectedEffort = value;
  for (const b of document.querySelectorAll('#effort-btns button')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.effort) === value));
  }
}

function stepInput(which, delta) {
  const input = which === 'weight' ? $('#log-weight') : $('#log-reps');
  const min = which === 'weight' ? 0 : 1;
  const cur = parseFloat(input.value) || 0;
  const next = Math.max(min, Math.round((cur + delta) * 100) / 100);
  input.value = which === 'weight' ? fmtWeight(next) : String(Math.round(next));
}

async function handleLogSet(e) {
  e.preventDefault();
  const weight = parseFloat($('#log-weight').value);
  const reps = parseInt($('#log-reps').value, 10);
  if (!Number.isFinite(weight) || weight < 0 || weight > 9999.99) return toast('Enter a weight (0–9999)', true);
  if (!Number.isInteger(reps) || reps < 1 || reps > 999) return toast('Enter reps (1 or more)', true);

  const btn = $('#log-btn');
  btn.disabled = true;
  const { data, error } = await sb
    .from('sets')
    .insert({ exercise_id: currentExercise.id, weight, reps, effort: selectedEffort })
    .select('id, weight, reps, effort, performed_at')
    .single();
  btn.disabled = false;
  if (error) return showError(error);

  currentSets.unshift(data);
  renderHistory();
  renderChart();
  if (navigator.vibrate) navigator.vibrate(30);
  toast(`Logged ${fmtWeight(weight)} lb × ${reps}`);
  // Keep weight/reps so the next identical set is one tap; clear effort since it's per set.
  setEffort(null);
  document.activeElement?.blur();
}

async function deleteSet(set) {
  if (!confirm(`Delete set ${fmtWeight(set.weight)} lb × ${set.reps}?`)) return;
  const { error } = await sb.from('sets').delete().eq('id', set.id);
  if (error) return showError(error);
  currentSets = currentSets.filter((s) => s.id !== set.id);
  renderHistory();
  renderChart();
  toast('Set deleted');
}

function renderHistory() {
  const container = $('#history');
  container.replaceChildren();
  if (!currentSets.length) {
    container.append(el('p', { class: 'muted small' }, 'No sets logged yet.'));
    return;
  }

  // Group by local day (sets are already newest first).
  const days = new Map();
  for (const s of currentSets) {
    const d = new Date(s.performed_at);
    const k = dayKey(d);
    if (!days.has(k)) days.set(k, { date: d, sets: [] });
    days.get(k).sets.push(s);
  }

  for (const { date, sets } of days.values()) {
    const top = Math.max(...sets.map((s) => Number(s.weight)));
    const ordered = [...sets].reverse(); // within a day, show in the order performed
    container.append(el('div', { class: 'day' },
      el('div', { class: 'day-head' },
        el('span', {}, dayLabel(date)),
        el('span', {}, `${sets.length} set${sets.length === 1 ? '' : 's'} · top ${fmtWeight(top)} lb`),
      ),
      ordered.map((s) => {
        const time = new Date(s.performed_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        const meta = [time, s.effort ? `Effort ${s.effort} · ${EFFORT_LABELS[s.effort]}` : null].filter(Boolean).join(' · ');
        return el('div', { class: 'set-row' },
          el('div', {},
            el('div', { class: 'main' }, `${fmtWeight(s.weight)} lb × ${s.reps}`),
            el('div', { class: 'meta' }, meta),
          ),
          el('button', { class: 'del', type: 'button', 'aria-label': 'Delete set', onclick: () => deleteSet(s) }, '×'),
        );
      }),
    ));
  }
}

function renderChart() {
  // Top weight per day, oldest -> newest.
  const byDay = new Map();
  for (const s of currentSets) {
    const d = new Date(s.performed_at);
    const k = dayKey(d);
    const w = Number(s.weight);
    if (!byDay.has(k) || w > byDay.get(k).w) byDay.set(k, { d, w });
  }
  const points = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v);

  const canvas = $('#chart');
  $('#chart-empty').hidden = points.length > 0;
  canvas.parentElement.hidden = points.length === 0;
  if (chart) { chart.destroy(); chart = null; }
  if (!points.length || !window.Chart) return;

  const labels = points.map(({ d }) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  chart = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Top weight (lb)',
        data: points.map((p) => p.w),
        borderColor: '#4ade80',
        backgroundColor: 'rgba(74, 222, 128, 0.15)',
        fill: true,
        tension: 0.25,
        pointRadius: 3,
        pointHoverRadius: 6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => `${fmtWeight(ctx.parsed.y)} lb` } },
      },
      scales: {
        x: { ticks: { color: '#8d97a5', maxRotation: 0, autoSkip: true, maxTicksLimit: 6 }, grid: { display: false } },
        y: { ticks: { color: '#8d97a5' }, grid: { color: 'rgba(141, 151, 165, 0.15)' } },
      },
    },
  });
}

// ---------- Add / edit exercise ----------
let editingId = null;

async function openEdit(id) {
  await loadExercises();
  const ex = id == null ? null : exercises.find((e) => e.id === id);
  if (id != null && !ex) { location.hash = '#/'; return; }
  editingId = ex ? ex.id : null;

  show('edit', {
    title: ex ? 'Edit exercise' : 'New exercise',
    back: ex ? `#/ex/${ex.id}` : '#/',
  });

  $('#edit-name').value = ex ? ex.name : '';
  $('#edit-notes').value = ex?.notes || '';
  $('#edit-msg').textContent = '';
  $('#delete-btn').hidden = !ex;
  editGroups = new Set(ex?.groupIds || []);
  renderGroupChips();
  if (!ex) $('#edit-name').focus();
}

function renderGroupChips() {
  const container = $('#edit-groups');
  container.replaceChildren(
    ...muscleGroups.map((g) => el('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(editGroups.has(g.id)),
      onclick: (e) => {
        if (editGroups.has(g.id)) editGroups.delete(g.id); else editGroups.add(g.id);
        e.currentTarget.setAttribute('aria-pressed', String(editGroups.has(g.id)));
      },
    }, g.name)),
    el('button', {
      type: 'button', class: 'chip chip-new',
      onclick: async () => {
        const name = prompt('New muscle group name');
        if (name == null) return;
        const g = await addMuscleGroup(name);
        if (g) { editGroups.add(g.id); renderGroupChips(); }
      },
    }, '+ New group'),
  );
}

// Make exercise_muscle_groups match the chosen group ids for one exercise.
async function syncExerciseGroups(exerciseId, before, after) {
  const toRemove = before.filter((id) => !after.includes(id));
  const toAdd = after.filter((id) => !before.includes(id));
  if (toRemove.length) {
    const { error } = await sb.from('exercise_muscle_groups')
      .delete().eq('exercise_id', exerciseId).in('muscle_group_id', toRemove);
    if (error) throw error;
  }
  if (toAdd.length) {
    const { error } = await sb.from('exercise_muscle_groups')
      .insert(toAdd.map((id) => ({ exercise_id: exerciseId, muscle_group_id: id })));
    if (error) throw error;
  }
}

async function handleSaveExercise(e) {
  e.preventDefault();
  const name = $('#edit-name').value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  const row = { name, notes: $('#edit-notes').value.trim() || null };
  const existing = exercises.find((x) => x.id === editingId);
  const chosen = orderedGroupIds([...editGroups]);

  $('#save-btn').disabled = true;
  $('#edit-msg').textContent = '';
  try {
    const query = editingId == null
      ? sb.from('exercises').insert(row)
      : sb.from('exercises').update(row).eq('id', editingId);
    const { data, error } = await query.select('id, name, notes').single();
    if (error) {
      $('#edit-msg').textContent = error.code === '23505'
        ? 'You already have an exercise with that name.'
        : error.message;
      return;
    }

    try {
      await syncExerciseGroups(data.id, existing?.groupIds || [], chosen);
    } catch (err) {
      exercisesLoaded = false; // local copy may be out of sync; reload on next screen
      showError(err);
    }

    const saved = { ...data, groupIds: chosen };
    const i = exercises.findIndex((x) => x.id === data.id);
    if (i >= 0) exercises[i] = saved; else exercises.push(saved);
    exercises.sort((a, b) => a.name.localeCompare(b.name));
    toast('Saved');
    location.replace(`#/ex/${data.id}`); // replace so Back doesn't return to the form
  } finally {
    $('#save-btn').disabled = false;
  }
}

async function handleDeleteExercise() {
  const ex = exercises.find((x) => x.id === editingId);
  if (!ex) return;
  if (!confirm(`Delete “${ex.name}” and ALL of its logged sets? This can't be undone.`)) return;
  const { error } = await sb.from('exercises').delete().eq('id', ex.id);
  if (error) return showError(error);
  exercises = exercises.filter((x) => x.id !== ex.id);
  toast('Exercise deleted');
  location.replace('#/');
}

// ---------- Muscle groups screen (add / rename / reorder / delete) ----------
async function openGroups() {
  show('groups', { title: 'Muscle groups', back: '#/' });
  await loadExercises();
  renderGroups();
}

function renderGroups() {
  const container = $('#group-list');
  container.replaceChildren();
  if (!muscleGroups.length) {
    container.append(el('div', { class: 'empty' }, 'No muscle groups yet. Add one below.'));
    return;
  }
  muscleGroups.forEach((g, i) => {
    const count = exercises.filter((ex) => ex.groupIds.includes(g.id)).length;
    const input = el('input', {
      type: 'text', value: g.name, maxlength: '40', 'aria-label': `Rename ${g.name}`,
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      onchange: (e) => renameMuscleGroup(g, e.target),
    });
    container.append(el('div', { class: 'group-row' },
      el('div', { class: 'group-name' }, input,
        el('div', { class: 'meta' }, `${count} exercise${count === 1 ? '' : 's'}`)),
      el('button', { type: 'button', class: 'sq', 'aria-label': 'Move up', onclick: () => moveMuscleGroup(i, -1) }, '↑'),
      el('button', { type: 'button', class: 'sq', 'aria-label': 'Move down', onclick: () => moveMuscleGroup(i, 1) }, '↓'),
      el('button', { type: 'button', class: 'sq del', 'aria-label': `Delete ${g.name}`, onclick: () => deleteMuscleGroup(g) }, '×'),
    ));
  });
}

function cleanGroupName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
}

// Returns the new group, or null if it couldn't be added.
async function addMuscleGroup(rawName) {
  const name = cleanGroupName(rawName);
  if (!name) return null;
  const existing = muscleGroups.find((g) => g.name.toLowerCase() === name.toLowerCase());
  if (existing) { toast(`“${existing.name}” already exists`); return existing; }
  const sort_order = muscleGroups.reduce((m, g) => Math.max(m, g.sort_order), -1) + 1;
  const { data, error } = await sb.from('muscle_groups')
    .insert({ name, sort_order }).select('id, name, sort_order').single();
  if (error) {
    toast(error.code === '23505' ? 'That muscle group already exists.' : error.message, true);
    return null;
  }
  muscleGroups.push(data);
  toast(`Added ${data.name}`);
  return data;
}

async function handleAddGroup(e) {
  e.preventDefault();
  const input = $('#group-new-name');
  const g = await addMuscleGroup(input.value);
  if (g) { input.value = ''; renderGroups(); }
}

async function renameMuscleGroup(g, input) {
  const name = cleanGroupName(input.value);
  if (!name || name === g.name) { input.value = g.name; return; }
  const { error } = await sb.from('muscle_groups').update({ name }).eq('id', g.id);
  if (error) {
    toast(error.code === '23505' ? 'That name is already used.' : error.message, true);
    input.value = g.name;
    return;
  }
  g.name = name;
  input.value = name;
  toast('Renamed');
}

async function moveMuscleGroup(index, dir) {
  const j = index + dir;
  if (j < 0 || j >= muscleGroups.length) return;
  [muscleGroups[index], muscleGroups[j]] = [muscleGroups[j], muscleGroups[index]];
  renderGroups();
  // Save positions for any group whose stored order no longer matches its place.
  const changed = muscleGroups.map((g, i) => ({ g, i })).filter(({ g, i }) => g.sort_order !== i);
  const results = await Promise.all(changed.map(({ g, i }) =>
    sb.from('muscle_groups').update({ sort_order: i }).eq('id', g.id)));
  const failed = results.find((r) => r.error);
  if (failed) { exercisesLoaded = false; return showError(failed.error); }
  for (const { g, i } of changed) g.sort_order = i;
}

async function deleteMuscleGroup(g) {
  const count = exercises.filter((ex) => ex.groupIds.includes(g.id)).length;
  const detail = count
    ? `\n\n${count} exercise${count === 1 ? '' : 's'} will lose this tag. The exercises and their sets are kept.`
    : '';
  if (!confirm(`Delete muscle group “${g.name}”?${detail}`)) return;
  const { error } = await sb.from('muscle_groups').delete().eq('id', g.id);
  if (error) return showError(error);
  muscleGroups = muscleGroups.filter((x) => x.id !== g.id);
  for (const ex of exercises) ex.groupIds = ex.groupIds.filter((id) => id !== g.id);
  renderGroups();
  toast('Deleted');
}

// ---------- Wire up ----------
function bindEvents() {
  $('#auth-form').addEventListener('submit', handleLogin);
  $('#signup-btn').addEventListener('click', handleSignup);
  $('#logout-btn').addEventListener('click', handleLogout);
  $('#search').addEventListener('input', renderList);
  $('#add-exercise-btn').addEventListener('click', () => { location.hash = '#/new'; });

  $('#ex-picker').addEventListener('change', (e) => { location.hash = `#/ex/${e.target.value}`; });
  $('#log-form').addEventListener('submit', handleLogSet);
  for (const b of document.querySelectorAll('[data-step]')) {
    b.addEventListener('click', () => stepInput(b.dataset.step, Number(b.dataset.delta)));
  }
  for (const b of document.querySelectorAll('#effort-btns button')) {
    b.addEventListener('click', () => {
      const v = Number(b.dataset.effort);
      setEffort(selectedEffort === v ? null : v); // tap again to clear
    });
  }

  $('#edit-form').addEventListener('submit', handleSaveExercise);
  $('#delete-btn').addEventListener('click', handleDeleteExercise);
  $('#group-add-form').addEventListener('submit', handleAddGroup);

  window.addEventListener('hashchange', route);
}

async function init() {
  bindEvents();
  if (!isConfigured()) return route();
  if (!window.supabase) {
    toast('Could not load Supabase library — check your connection.', true);
    return;
  }

  sb = window.supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_PUBLISHABLE_KEY);

  const { data } = await sb.auth.getSession();
  session = data.session;

  sb.auth.onAuthStateChange((_event, newSession) => {
    const changedUser = (newSession?.user?.id || null) !== (session?.user?.id || null);
    session = newSession;
    if (changedUser) {
      exercises = [];
      muscleGroups = [];
      exercisesLoaded = false;
      currentExercise = null;
      if (!newSession) history.replaceState(null, '', location.pathname);
      // Defer: supabase-js recommends not awaiting other calls inside this callback.
      setTimeout(route, 0);
    }
  });

  route();
}

init();
