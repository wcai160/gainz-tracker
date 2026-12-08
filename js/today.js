// Today tab: start a workout, fill in the form (autosaved as a draft), submit it.
import { fill, el, $, show, toast, showError, debounce, fmtTime, SETTINGS_ACTION } from './ui.js';
import * as db from './db.js';
import {
  emptyForm, renderWorkoutForm, validateForm, applyPlan, rememberLabels, saveAsTemplate, clearLastPerformance,
} from './workout-form.js';

let workout = null;       // the draft workouts row
let form = null;          // its form contents
let formOpts = {};
let saveState = 'saved';  // 'saved' | 'saving' | 'local' (saved on phone only)
let lastSubmitted = null; // summary shown after submitting

const localKey = (id) => `gainz:draft:${id}`;

function readLocal(id) {
  try { return JSON.parse(localStorage.getItem(localKey(id)) || 'null'); } catch { return null; }
}
function writeLocal(id, data) {
  try { localStorage.setItem(localKey(id), JSON.stringify(data)); } catch { /* storage unavailable */ }
}
function clearLocal(id) {
  try { localStorage.removeItem(localKey(id)); } catch { /* storage unavailable */ }
}

// ---------- Autosave ----------
const pushToServer = debounce(async () => {
  if (!workout || !form) return;
  const id = workout.id;
  const snapshot = { ...form, saved_at: form.saved_at };
  try {
    await db.saveDraft(id, snapshot);
    if (workout?.id === id) setSaveState('saved');
  } catch (err) {
    console.warn('Draft not saved to server yet', err);
    if (workout?.id === id) setSaveState('local');
  }
}, 1200);

function onFormChange() {
  form.saved_at = new Date().toISOString();
  writeLocal(workout.id, form);
  setSaveState('saving');
  pushToServer();
}

export function flushDraft() {
  if (workout && form && saveState !== 'saved') pushToServer.flush();
}

function setSaveState(s) {
  saveState = s;
  const status = $('#draft-status');
  if (!status) return;
  status.textContent = {
    saved: `Draft saved · started ${fmtTime(workout.started_at)}`,
    saving: 'Saving…',
    local: 'Offline: saved on this phone, will sync',
  }[s];
  status.classList.toggle('warn', s === 'local');
}

// ---------- Screen ----------
export async function openToday() {
  show('today', { title: 'Today', action: SETTINGS_ACTION });
  const root = $('#today-root');
  fill(root, el('p', { class: 'muted' }, 'Loading…'));
  await db.loadCore();
  try {
    const draft = await db.getDraft();
    if (!draft) {
      workout = null; form = null;
      renderEmpty(root);
      return;
    }
    if (workout?.id !== draft.id || !form) {
      workout = draft;
      // Use whichever copy is newer: the server's or the one saved on this phone.
      const local = readLocal(draft.id);
      const server = draft.draft;
      form = (local && (!server || (local.saved_at || '') > (server.saved_at || ''))) ? local : (server || emptyForm());
      form.entries ||= [];
      formOpts = {};
      if (local && form === local && local !== server) pushToServer();
    }
    renderForm(root);
  } catch (err) {
    showError(err);
    fill(root, el('p', { class: 'empty' }, 'Could not load your workout.'));
  }
}

function renderEmpty(root) {
  fill(root, 
    lastSubmitted ? el('div', { class: 'card done-card' },
      el('h2', {}, 'Workout submitted 💪'),
      el('p', { class: 'muted' }, lastSubmitted),
    ) : null,
    el('div', { class: 'card start-card' },
      el('p', { class: 'muted' }, 'No workout in progress.'),
      el('button', { type: 'button', class: 'btn btn-primary btn-lg', onclick: () => start(false) }, 'Start workout'),
      el('button', { type: 'button', class: 'btn', onclick: () => start(true) }, 'Start from a saved workout'),
    ),
  );
}

async function start(fromSaved) {
  try {
    lastSubmitted = null;
    form = emptyForm();
    form.saved_at = new Date().toISOString();
    workout = await db.startWorkout(form);
    if (workout.draft && workout.draft !== form && workout.draft.entries) form = workout.draft; // resumed an existing draft
    formOpts = { autoOpenLoad: fromSaved };
    renderForm($('#today-root'));
  } catch (err) { showError(err); }
}

function renderForm(root) {
  const actions = el('div', { class: 'form-actions' },
    el('div', { class: 'btn-row' },
      el('button', { type: 'button', class: 'btn', onclick: () => saveAsTemplate(form) }, 'Save workout'),
      el('button', { type: 'button', class: 'btn btn-primary', onclick: submit }, 'Submit'),
    ),
    el('p', { class: 'muted small center', id: 'draft-status' }),
    el('button', { type: 'button', class: 'link-danger', onclick: discard }, 'Discard this workout'),
  );
  renderWorkoutForm(root, form, { ...formOpts, onChange: onFormChange, actions, get dayInfoOpen() { return formOpts.dayInfoOpen; }, set dayInfoOpen(v) { formOpts.dayInfoOpen = v; } });
  formOpts.autoOpenLoad = false;
  setSaveState(saveState === 'local' ? 'local' : 'saved');
}

async function submit() {
  const { form: clean, droppedSets, droppedLifts, errors } = validateForm(form);
  if (errors.length) { toast(errors[0], true); return; }
  if (!clean.entries.length) { toast('Add at least one lift with a set before submitting.', true); return; }
  const setCount = clean.entries.reduce((n, e) => n + e.sets.length, 0);
  const notes = [
    droppedSets ? `${droppedSets} empty set${droppedSets === 1 ? '' : 's'} will be left out.` : '',
    droppedLifts ? `${droppedLifts} lift${droppedLifts === 1 ? '' : 's'} with no sets will be left out.` : '',
  ].filter(Boolean).join('\n');
  if (!confirm(`Submit workout: ${clean.entries.length} lift${clean.entries.length === 1 ? '' : 's'}, ${setCount} set${setCount === 1 ? '' : 's'}?${notes ? `\n\n${notes}` : ''}`)) return;

  pushToServer.cancel();
  try {
    await db.saveWorkout(workout.id, clean, true);
  } catch (err) { showError(err); return; }
  clearLocal(workout.id);
  rememberLabels(clean).then(() => window.dispatchEvent(new Event('gainz:labels-changed')));
  clearLastPerformance();
  lastSubmitted = `${clean.entries.length} lift${clean.entries.length === 1 ? '' : 's'} · ${setCount} sets · ${clean.entries.map((e) => db.exerciseById(e.exercise_id)?.name).join(', ')}`;
  workout = null; form = null; saveState = 'saved';
  if (navigator.vibrate) navigator.vibrate(40);
  renderEmpty($('#today-root'));
  window.scrollTo(0, 0);
}

async function discard() {
  if (!confirm('Discard this workout? Everything in the form will be deleted.')) return;
  pushToServer.cancel();
  try { await db.deleteWorkout(workout.id); } catch (err) { showError(err); return; }
  clearLocal(workout.id);
  workout = null; form = null; saveState = 'saved';
  renderEmpty($('#today-root'));
  toast('Workout discarded');
}

// "Do again" from History: add a past workout's lifts to today's form.
export async function repeatIntoToday(plan) {
  try {
    await db.loadCore();
    const existing = await db.getDraft();
    if (existing) {
      if (!confirm('You have a workout in progress. Add these lifts to it?')) return;
      if (workout?.id !== existing.id || !form) {
        workout = existing;
        const local = readLocal(existing.id);
        form = (local && (local.saved_at || '') > (existing.draft?.saved_at || '')) ? local : (existing.draft || emptyForm());
        form.entries ||= [];
      }
    } else {
      lastSubmitted = null;
      form = emptyForm();
      workout = await db.startWorkout(form);
    }
    formOpts = {};
    await applyPlan(form, plan, 'append');
    onFormChange();
    location.hash = '#/today';
  } catch (err) { showError(err); }
}

export function resetToday() {
  pushToServer.cancel();
  workout = null; form = null; formOpts = {}; lastSubmitted = null; saveState = 'saved';
}
