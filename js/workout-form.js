// The workout form: day info + lifts, each with indented set rows.
// Used by the Today tab (as an autosaved draft) and by History (editing a submitted workout).
import {
  fill, el, $, $$, toast, showError, fmtNum, fmtSet, effortSymbol, effortName, localDateISO, shortDate, debounce, uid,
  pickExercise, viewPhoto, resizeImage, choose, openSheet,
} from './ui.js';
import * as db from './db.js';

// ---------- Form data ----------
// form = { performed_on, title, bodyweight, energy, sleep_hours, notes,
//          entries: [{ key, exercise_id, notes, duration_min, effort,     <- minutes/effort: activities only
//                      sets: [{ key, weight, weight_label, reps, effort, logged_at }] }] }  <- sets: lifts only
export function emptyForm() {
  return { performed_on: localDateISO(), title: '', bodyweight: '', energy: null, sleep_hours: '', notes: '', entries: [] };
}

export function formFromWorkout(w) {
  return {
    performed_on: w.performed_on,
    title: w.title || '',
    bodyweight: fmtNum(w.bodyweight),
    energy: w.energy,
    sleep_hours: fmtNum(w.sleep_hours),
    notes: w.notes || '',
    entries: w.entries.map((e) => ({
      key: uid(),
      exercise_id: e.exercise_id,
      notes: e.notes || '',
      duration_min: e.duration_min != null ? String(e.duration_min) : '',
      effort: e.effort ?? null,
      sets: e.sets.map((s) => ({
        key: uid(), weight: fmtNum(s.weight), weight_label: s.weight_label || '', reps: String(s.reps),
        effort: s.effort, logged_at: s.performed_at,
      })),
    })),
  };
}

export function hasLifts(form) {
  return form.entries.length > 0;
}

function newSet(prev, ex) {
  return {
    key: uid(),
    weight: prev ? fmtNum(prev.weight) : '',
    weight_label: 'lb', // other weight schemes go in the exercise's setup notes
    reps: prev?.reps != null && prev.reps !== '' ? String(prev.reps) : '',
    effort: null,
    logged_at: null,
  };
}

// Check the form before saving. Returns { form: cleaned copy, dropped, errors }.
export function validateForm(form) {
  const errors = [];
  let droppedSets = 0;
  let droppedLifts = 0;
  const isNum = (v) => v !== '' && v != null && Number.isFinite(Number(v));

  const entries = [];
  for (const e of form.entries) {
    const ex = db.exerciseById(e.exercise_id);
    if (!ex) { droppedLifts += 1; continue; }
    if (db.isActivity(ex)) {
      // Activities: minutes and/or effort and/or a note; no sets.
      const mins = String(e.duration_min ?? '').trim();
      if (!mins && !e.effort && !String(e.notes || '').trim()) { droppedLifts += 1; continue; }
      if (mins && (!/^\d+$/.test(mins) || Number(mins) < 1 || Number(mins) > 1440)) { errors.push(`${ex.name}: minutes must be a whole number`); continue; }
      entries.push({ ...e, duration_min: mins, sets: [] });
      continue;
    }
    const sets = [];
    e.sets.forEach((s, i) => {
      const weight = String(s.weight ?? '').trim();
      const reps = String(s.reps ?? '').trim();
      if (!weight && !reps) { droppedSets += 1; return; }
      const where = `${ex.name}, set ${i + 1}`;
      if (!reps) { errors.push(`${where}: add reps or clear the set`); return; }
      if (!/^\d+$/.test(reps) || Number(reps) < 1 || Number(reps) > 999) { errors.push(`${where}: reps must be a whole number`); return; }
      if (weight && (!isNum(weight) || Math.abs(Number(weight)) > 9999)) { errors.push(`${where}: weight must be a number (put words like “per side” in the setup notes)`); return; }
      sets.push({ ...s, weight, reps, weight_label: String(s.weight_label || '').trim() });
    });
    if (!sets.length) { droppedLifts += 1; continue; }
    entries.push({ ...e, sets, duration_min: '', effort: null });
  }
  const bw = String(form.bodyweight ?? '').trim();
  if (bw && (!isNum(bw) || Number(bw) <= 0 || Number(bw) >= 1000)) errors.push('Bodyweight must be a number');
  const sleep = String(form.sleep_hours ?? '').trim();
  if (sleep && (!isNum(sleep) || Number(sleep) < 0 || Number(sleep) > 24)) errors.push('Sleep must be 0–24 hours');

  return {
    form: { ...form, title: String(form.title || '').trim().slice(0, 60), bodyweight: bw, sleep_hours: sleep, entries },
    droppedSets, droppedLifts, errors,
  };
}

// ---------- Last-performance cache ----------
const lastPerfCache = new Map(); // exercise_id -> {sets, performed_at} | null

export function clearLastPerformance() { lastPerfCache.clear(); lastActCache.clear(); }

async function getLastPerformance(ids) {
  const missing = ids.filter((id) => !lastPerfCache.has(id));
  if (missing.length) {
    try {
      const fetched = await db.lastPerformance(missing);
      for (const id of missing) lastPerfCache.set(id, fetched.get(id) || null);
    } catch (err) {
      console.warn('Could not load last performance', err);
    }
  }
  return new Map(ids.map((id) => [id, lastPerfCache.get(id) || null]));
}

const lastActCache = new Map(); // exercise_id -> {duration_min, effort, performed_on} | null
async function getLastActivity(id) {
  if (!lastActCache.has(id)) {
    try { lastActCache.set(id, (await db.lastActivity([id])).get(id) || null); } catch (err) { console.warn(err); return null; }
  }
  return lastActCache.get(id);
}

// Add lifts from a plan (saved workout or a past workout).
// plan: [{ exercise_id, set_reps?: [reps...], sets?: [{weight, weight_label, reps}] }]
export async function applyPlan(form, plan, mode) {
  const valid = plan.filter((p) => db.exerciseById(p.exercise_id));
  const last = await getLastPerformance([...new Set(valid.map((p) => p.exercise_id))]);
  const entries = valid.map((p) => {
    const ex = db.exerciseById(p.exercise_id);
    const prevSets = last.get(p.exercise_id)?.sets || [];
    const count = p.sets?.length || p.set_reps?.length || 1;
    // Same number of sets as the plan, but blank: you fill in today's numbers
    // (the "Last" line on the card shows what you did last time).
    const sets = db.isActivity(ex) ? []
      : Array.from({ length: p.sets || p.set_reps ? count : Math.max(prevSets.length, 1) }, () => newSet(null, ex));
    return { key: uid(), exercise_id: p.exercise_id, notes: '', duration_min: '', effort: null, sets };
  });
  if (mode === 'replace') form.entries = entries;
  else form.entries.push(...entries);
  return plan.length - valid.length; // number skipped (exercise deleted)
}

// ---------- Rendering ----------
// Renders the whole form into root. opts: { onChange(), actions: Node, title }
// Lifts folded shut on the form (by entry key; lasts until the page reloads).
const collapsedLifts = new Set();

function liftSummary(entry) {
  if (db.isActivity(db.exerciseById(entry.exercise_id))) {
    const bits = [String(entry.duration_min || '').trim() ? `${entry.duration_min} min` : null, entry.effort ? effortSymbol(entry.effort) : null].filter(Boolean);
    return bits.join(' · ') || 'Not filled in';
  }
  const done = entry.sets.filter((s) => String(s.reps).trim() !== '');
  if (!done.length) return entry.sets.length ? `${entry.sets.length} set${entry.sets.length === 1 ? '' : 's'}, not filled in` : 'No sets';
  const num = (v) => (String(v).trim() === '' || Number.isNaN(Number(v)) ? -Infinity : Number(v));
  const top = done.reduce((b, s) => (num(s.weight) > num(b.weight) ? s : b));
  const topText = String(top.weight).trim() ? `${top.weight}${top.weight_label ? ` ${top.weight_label}` : ''} × ${top.reps}` : `${top.reps} reps`;
  return `${done.length} set${done.length === 1 ? '' : 's'} · top ${topText}`;
}

export function renderWorkoutForm(root, form, opts) {
  const changed = () => opts.onChange?.();
  const rerender = () => renderWorkoutForm(root, form, opts);

  // Day info (collapsible).
  const summaryBits = () => [
    form.bodyweight ? `${form.bodyweight} lb` : null,
    form.sleep_hours ? `${form.sleep_hours}h sleep` : null,
    form.energy ? `energy ${form.energy}/5` : null,
  ].filter(Boolean).join(' · ') || 'Bodyweight, sleep, energy, notes';
  const summaryText = el('span', { class: 'muted small' }, summaryBits());
  const refreshSummary = () => { summaryText.textContent = summaryBits(); };

  const energyBtns = el('div', { class: 'effort five' }, [1, 2, 3, 4, 5].map((n) => el('button', {
    type: 'button', 'aria-pressed': String(form.energy === n),
    onclick: (e) => {
      form.energy = form.energy === n ? null : n;
      $$('button', e.currentTarget.parentElement).forEach((b, i) => b.setAttribute('aria-pressed', String(form.energy === i + 1)));
      refreshSummary(); changed();
    },
  }, el('b', {}, String(n)), el('span', {}, ['Low', '', 'OK', '', 'Great'][n - 1]))));

  const field = (label, input) => el('label', { class: 'field' }, el('span', {}, label), input);
  const bind = (key, after) => (e) => { form[key] = e.target.value; after?.(); changed(); };

  const dayInfo = el('details', { class: 'card day-info', open: opts.dayInfoOpen ? true : null },
    el('summary', {}, el('span', {}, 'Day info'), summaryText),
    el('div', { class: 'day-grid' },
      el('label', { class: 'field field-date' }, el('span', {}, 'Date'),
        el('input', { type: 'date', value: form.performed_on, required: true, oninput: bind('performed_on') })),
      field('Bodyweight (lb)', el('input', { type: 'text', inputmode: 'decimal', value: form.bodyweight, placeholder: '—', oninput: bind('bodyweight', refreshSummary) })),
      field('Sleep (hours)', el('input', { type: 'text', inputmode: 'decimal', value: form.sleep_hours, placeholder: '—', oninput: bind('sleep_hours', refreshSummary) })),
    ),
    el('div', { class: 'field' }, el('span', { class: 'label' }, 'Energy'), energyBtns),
    field('Workout notes', el('textarea', { rows: 2, placeholder: 'How do you feel? How did the workout go?', value: form.notes, oninput: bind('notes') })),
  );
  dayInfo.addEventListener('toggle', () => { opts.dayInfoOpen = dayInfo.open; });

  const titleField = el('label', { class: 'field workout-title' }, el('span', {}, 'Name (optional)'),
    el('input', { type: 'text', maxlength: '60', value: form.title || '', placeholder: 'e.g. Push day, Tennis', oninput: bind('title') }));

  const liftCards = form.entries.map((entry, idx) => liftCard(entry, idx));

  const addRow = el('div', { class: 'add-lift-row' },
    el('button', { type: 'button', class: 'btn btn-primary', onclick: openAddLift }, '+ Add exercise'),
    el('button', { type: 'button', class: 'btn', onclick: () => openLoadSaved() }, 'Load saved'),
  );

  fill(root, 
    titleField,
    dayInfo,
    form.entries.length ? null : el('p', { class: 'empty small' }, 'Nothing added yet. Add a lift or activity, or load a saved workout.'),
    ...liftCards,
    addRow,
    opts.actions || null,
  );

  // ----- Lift card -----
  function liftCard(entry, idx) {
    const ex = db.exerciseById(entry.exercise_id);
    const card = el('section', { class: 'card lift', dataset: { key: entry.key } });
    if (!ex) {
      card.append(el('p', { class: 'muted' }, 'This exercise was deleted.'),
        el('button', { type: 'button', class: 'btn', onclick: () => { form.entries.splice(idx, 1); changed(); rerender(); } }, 'Remove'));
      return card;
    }

    const activity = db.isActivity(ex);
    if (activity) card.classList.add('activity');
    const lastLine = el('div', { class: 'last-line muted small' });
    if (activity) {
      getLastActivity(ex.id).then((la) => {
        if (!la) { lastLine.textContent = 'First time logging this'; return; }
        const bits = [la.duration_min ? `${la.duration_min} min` : null, la.effort ? `effort ${effortSymbol(la.effort)}` : null].filter(Boolean);
        lastLine.textContent = `Last (${shortDate(la.performed_on)})${bits.length ? `: ${bits.join(', ')}` : ''}`;
      });
    } else getLastPerformance([ex.id]).then((m) => {
      const lp = m.get(ex.id);
      if (!lp?.sets?.length) { lastLine.textContent = 'First time logging this lift'; return; }
      const when = lp.performed_at ? shortDate(localDateISO(new Date(lp.performed_at))) : '';
      lastLine.textContent = `Last${when ? ` (${when})` : ''}: ${lp.sets.map((x) => `${fmtSet(x)}${x.effort ? ` ${effortSymbol(x.effort)}` : ''}`).join(', ')}`;
    });

    // Setup notes: saved on the exercise itself (shown every time you pick it).
    const saveSetup = debounce(async (value) => {
      try { await db.updateExercise(ex.id, { notes: value.trim() || null }); setupStatus.textContent = 'saved'; } catch (err) { showError(err); }
    }, 900);
    const setupStatus = el('span', { class: 'muted small' }, '');
    const setup = el('textarea', {
      class: 'setup', rows: 1, placeholder: 'Seat height, pin, grip…', value: ex.notes || '',
      oninput: (e) => { setupStatus.textContent = 'saving…'; saveSetup(e.target.value); },
    });

    const photosRow = el('div', { class: 'photos' });
    if (!activity) renderPhotos(photosRow, ex.id);

    const setsBox = el('div', { class: 'sets' });
    // Once a lift is underway, sets go in order: highlight the first set not done yet.
    const refreshCurrent = () => {
      const started = entry.sets.some((x) => x.logged_at);
      const next = started ? entry.sets.findIndex((x) => !x.logged_at) : -1;
      [...setsBox.children].forEach((row, i) => {
        row.classList.toggle('current', i === next);
        row.classList.toggle('done', Boolean(entry.sets[i]?.logged_at));
      });
    };
    const renderSets = () => {
      fill(setsBox, ...entry.sets.map((s, i) => setRow(entry, s, i, renderSets, refreshCurrent)));
      refreshCurrent();
    };
    renderSets();

    // Collapsible: tap the name to fold the card down to a one-line summary.
    const summary = el('span', { class: 'lift-summary muted small' });
    const body = el('div', { class: 'lift-body' });
    const toggle = el('button', { type: 'button', class: 'lift-toggle' },
      el('span', { class: 'chev', 'aria-hidden': 'true' }), el('span', { class: 'lift-name' }, ex.name), summary);
    const applyCollapsed = () => {
      const collapsed = collapsedLifts.has(entry.key);
      card.classList.toggle('collapsed', collapsed);
      body.hidden = collapsed;
      toggle.setAttribute('aria-expanded', String(!collapsed));
      summary.textContent = collapsed ? liftSummary(entry) : '';
    };
    toggle.addEventListener('click', () => {
      if (collapsedLifts.has(entry.key)) collapsedLifts.delete(entry.key); else collapsedLifts.add(entry.key);
      applyCollapsed();
    });

    card.append(
      el('div', { class: 'lift-head' },
        toggle,
        el('div', { class: 'lift-tools' },
          idx > 0 ? el('button', { type: 'button', class: 'icon-sm', 'aria-label': 'Move up', onclick: () => move(idx, -1) }, '↑') : null,
          idx < form.entries.length - 1 ? el('button', { type: 'button', class: 'icon-sm', 'aria-label': 'Move down', onclick: () => move(idx, 1) }, '↓') : null,
          el('button', { type: 'button', class: 'icon-sm danger', 'aria-label': `Remove ${ex.name}`, onclick: () => removeLift(idx) }, '×'),
        ),
      ),
      body,
    );
    const sessionNotes = el('input', {
      type: 'text', class: 'session-notes', placeholder: 'Notes for today (e.g. taking it easy)', value: entry.notes,
      oninput: (e) => { entry.notes = e.target.value; changed(); },
    });
    if (activity) {
      // Activity: minutes + how hard it felt, instead of sets.
      const effortRow = el('div', { class: 'effort three', role: 'group', 'aria-label': 'Effort' }, [1, 2, 3].map((n) => el('button', {
        type: 'button', 'aria-pressed': String(entry.effort === n),
        onclick: (e) => {
          entry.effort = entry.effort === n ? null : n;
          $$('button', e.currentTarget.parentElement).forEach((b, i) => b.setAttribute('aria-pressed', String(entry.effort === i + 1)));
          changed();
        },
      }, el('b', {}, effortSymbol(n)), el('span', {}, ['Easy', 'As expected', 'Hard'][n - 1]))));
      body.append(
        lastLine,
        el('label', { class: 'setup-wrap' }, el('span', { class: 'label' }, 'Notes (remembered for next time) ', setupStatus), setup),
        el('div', { class: 'activity-fields' },
          el('label', { class: 'field' }, el('span', {}, 'Minutes'),
            el('input', {
              type: 'text', inputmode: 'numeric', class: 'minutes', placeholder: 'min', value: entry.duration_min || '',
              oninput: (e) => { entry.duration_min = e.target.value; changed(); },
            })),
          el('div', { class: 'field' }, el('span', { class: 'label' }, 'Effort'), effortRow),
        ),
        sessionNotes,
      );
      setup.placeholder = 'Where, who with…';
      applyCollapsed();
      return card;
    }
    body.append(
      lastLine,
      el('label', { class: 'setup-wrap' }, el('span', { class: 'label' }, 'Setup (remembered for next time) ', setupStatus), setup),
      photosRow,
      el('div', { class: 'set-head', 'aria-hidden': 'true' },
        el('span', {}, 'Set'), el('span', {}, 'Weight (lb)'), el('span', {}, 'Reps'), el('span', {}, 'Effort'), el('span')),
      setsBox,
      el('div', { class: 'set-actions' },
        el('button', {
          type: 'button', class: 'btn btn-sm',
          onclick: () => {
            entry.sets.push(newSet(entry.sets[entry.sets.length - 1], ex));
            changed(); renderSets();
            setsBox.lastElementChild?.querySelector('.reps')?.focus();
          },
        }, '+ Set'),
      ),
      sessionNotes,
    );
    applyCollapsed();
    return card;
  }

  function setRow(entry, s, i, renderSets, refreshCurrent) {
    const touch = () => { if (!s.logged_at) { s.logged_at = new Date().toISOString(); refreshCurrent(); } };
    const effortBtn = el('button', {
      type: 'button', class: 'effort-cycle', dataset: { e: s.effort || '' }, 'aria-label': `Set ${i + 1} effort: ${effortName(s.effort)}`,
      onclick: (e) => {
        // Tap to cycle: (blank) → − easy → = as expected → + hard → (blank)
        s.effort = s.effort == null ? 1 : (s.effort >= 3 ? null : s.effort + 1);
        e.currentTarget.dataset.e = s.effort || '';
        e.currentTarget.textContent = s.effort ? effortSymbol(s.effort) : '';
        e.currentTarget.setAttribute('aria-label', `Set ${i + 1} effort: ${effortName(s.effort)}`);
        if (s.effort) touch();
        changed();
      },
    }, s.effort ? effortSymbol(s.effort) : '');

    return el('div', { class: 'set-row' },
      // Tap the number to mark a set done (or not) without changing its numbers.
      el('button', {
        type: 'button', class: 'set-num set-check', 'aria-label': `Set ${i + 1}: mark done`,
        onclick: () => { s.logged_at = s.logged_at ? null : new Date().toISOString(); refreshCurrent(); changed(); },
      }, el('span', { class: 'n' }, String(i + 1)), el('span', { class: 'ok', 'aria-hidden': 'true' }, '✓')),
      el('input', {
        class: 'w', type: 'text', inputmode: 'decimal', placeholder: 'lb', value: s.weight, 'aria-label': `Set ${i + 1} weight`,
        oninput: (e) => { s.weight = e.target.value; touch(); changed(); },
      }),
      el('input', {
        class: 'reps', type: 'text', inputmode: 'numeric', placeholder: 'reps', value: s.reps, 'aria-label': `Set ${i + 1} reps`,
        oninput: (e) => { s.reps = e.target.value; touch(); changed(); },
      }),
      effortBtn,
      el('button', {
        type: 'button', class: 'icon-sm', 'aria-label': `Delete set ${i + 1}`,
        onclick: () => { entry.sets.splice(i, 1); changed(); renderSets(); },
      }, '×'),
    );
  }

  function move(idx, dir) {
    const j = idx + dir;
    [form.entries[idx], form.entries[j]] = [form.entries[j], form.entries[idx]];
    changed(); rerender();
  }

  function removeLift(idx) {
    const entry = form.entries[idx];
    const ex = db.exerciseById(entry.exercise_id);
    const hasData = entry.sets.some((s) => s.reps !== '' || s.weight !== '') || entry.notes;
    if (hasData && !confirm(`Remove ${ex?.name || 'this lift'} from this workout?`)) return;
    form.entries.splice(idx, 1);
    changed(); rerender();
  }

  async function addLift(ex) {
    let sets = [];
    if (!db.isActivity(ex)) {
      const last = (await getLastPerformance([ex.id])).get(ex.id);
      sets = Array.from({ length: Math.max(1, last?.sets?.length || 0) }, () => newSet(null, ex));
    }
    const entry = { key: uid(), exercise_id: ex.id, notes: '', duration_min: '', effort: null, sets };
    form.entries.push(entry);
    changed(); rerender();
    root.querySelector(`[data-key="${entry.key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function openAddLift() {
    pickExercise({
      exercises: db.state.exercises,
      groups: db.state.muscleGroups,
      alreadyAdded: new Set(form.entries.map((e) => e.exercise_id)),
      onPick: addLift,
      onCreate: async (name) => {
        const kind = await choose(`New: ${name}`, 'What kind is it?', [
          { label: 'Lift: sets of weight × reps', value: 'lift', primary: true },
          { label: 'Activity: minutes + effort (tennis, volleyball…)', value: 'activity' },
        ]);
        if (!kind) return;
        try {
          const ex = await db.createExercise({ name, kind });
          toast(`Created ${ex.name}`);
          await addLift(ex);
        } catch (err) {
          if (err.code === '23505') toast('You already have an exercise with that name.', true); else showError(err);
        }
      },
    });
  }

  async function openLoadSaved() {
    let templates;
    try { templates = await db.listTemplates(); } catch (err) { showError(err); return; }
    if (!templates.length) { toast('No saved workouts yet. Use “Save workout” to create one.'); return; }
    let close;
    const list = el('div', { class: 'list' });
    const renderList = () => {
      fill(list, ...templates.map((t) => el('div', { class: 'list-item template-item' },
        el('button', {
          type: 'button', class: 'template-pick',
          onclick: async () => { close(); await loadTemplate(t); },
        },
          el('div', {}, t.name),
          el('div', { class: 'muted small' }, t.entries.map((e) => db.exerciseById(e.exercise_id)?.name).filter(Boolean).join(' · ') || 'No lifts'),
        ),
        el('button', {
          type: 'button', class: 'icon-sm danger', 'aria-label': `Delete ${t.name}`,
          onclick: async () => {
            if (!confirm(`Delete saved workout “${t.name}”?`)) return;
            try { await db.deleteTemplate(t.id); templates = templates.filter((x) => x.id !== t.id); renderList(); toast('Deleted'); } catch (err) { showError(err); }
          },
        }, '×'),
      )));
    };
    renderList();
    close = openSheet({ title: 'Load saved workout', content: list });
  }

  async function loadTemplate(t) {
    let mode = 'append';
    if (form.entries.length) {
      mode = await choose(`Load “${t.name}”`, 'You already have lifts in this workout.', [
        { label: 'Replace current lifts', value: 'replace', primary: true },
        { label: 'Add to the end', value: 'append' },
      ]);
      if (!mode) return;
    }
    const skipped = await applyPlan(form, t.entries, mode);
    if (!String(form.title || '').trim() || mode === 'replace') form.title = t.name;
    changed(); rerender();
    toast(skipped ? `Loaded ${t.name} (${skipped} deleted exercise skipped)` : `Loaded ${t.name}`);
  }

  if (opts.autoOpenLoad) { opts.autoOpenLoad = false; openLoadSaved(); }
}

// Photo thumbnails + add button for one exercise.
export async function renderPhotos(container, exerciseId) {
  const fileInput = el('input', { type: 'file', accept: 'image/*', hidden: true });
  const addBtn = el('label', { class: 'photo-add' }, '📷 Add photo', fileInput);
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    addBtn.classList.add('busy');
    addBtn.firstChild.textContent = 'Uploading…';
    try {
      const blob = await resizeImage(file);
      await db.addPhoto(exerciseId, blob);
      toast('Photo saved');
    } catch (err) { showError(err); }
    rerenderAll();
  });

  const rerenderAll = () => {
    for (const c of $$(`.photos[data-ex="${exerciseId}"]`)) renderPhotos(c, exerciseId);
  };

  container.dataset.ex = String(exerciseId);
  fill(container, addBtn);
  try {
    const photos = await db.listPhotos(exerciseId);
    fill(container, 
      ...photos.map((p) => el('button', {
        type: 'button', class: 'thumb', 'aria-label': 'View photo',
        onclick: () => viewPhoto(p.url, async () => {
          try { await db.deletePhoto(p); toast('Photo deleted'); } catch (err) { showError(err); }
          rerenderAll();
        }),
      }, el('img', { src: p.url, alt: '', loading: 'lazy' }))),
      addBtn,
    );
  } catch (err) {
    console.warn('Could not load photos', err);
  }
}

// After submitting: remember the unit you used as each exercise's default.
export async function rememberLabels(form) {
  const updates = [];
  for (const e of form.entries) {
    const ex = db.exerciseById(e.exercise_id);
    const label = e.sets[e.sets.length - 1]?.weight_label;
    if (ex && label && label !== ex.default_weight_label) updates.push(db.updateExercise(ex.id, { default_weight_label: label }));
  }
  await Promise.allSettled(updates);
}

// Build a template payload from the form.
export function templateEntries(form) {
  return form.entries
    .filter((e) => db.exerciseById(e.exercise_id))
    .map((e) => ({ exercise_id: e.exercise_id, set_reps: e.sets.map((s) => (/^\d+$/.test(String(s.reps).trim()) ? Number(s.reps) : '')) }));
}

export async function saveAsTemplate(form, suggested = '') {
  const entries = templateEntries(form);
  if (!entries.length) { toast('Add at least one lift first.', true); return; }
  let existing = [];
  try { existing = await db.listTemplates(); } catch (err) { showError(err); return; }
  const raw = prompt('Name this workout (e.g. Push day)', suggested || form.title || '');
  if (raw == null) return;
  const name = raw.trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!name) return;
  const clash = existing.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (clash && !confirm(`Replace your saved workout “${clash.name}”?`)) return;
  try {
    await db.saveTemplate(clash ? clash.name : name, entries);
    toast(`Saved “${clash ? clash.name : name}”`);
  } catch (err) { showError(err); }
}
