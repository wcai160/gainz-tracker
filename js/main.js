// Entry point: config check, sign in, routing between tabs.
import { el, $, show, toast, showError } from './ui.js';
import * as db from './db.js';
import { openToday, flushDraft, resetToday } from './today.js';
import { openHistory, openHistoryHome, openCalendar, openWorkout, openWorkoutEdit, resetHistory } from './history.js';
import { openProgress } from './progress.js';
import { openSettings, openExerciseEdit, openGroups, logOut } from './settings.js';
import { openPrefs } from './home.js';

function isConfigured() {
  const c = window.APP_CONFIG || {};
  return c.SUPABASE_URL && c.SUPABASE_PUBLISHABLE_KEY &&
    !c.SUPABASE_URL.includes('YOUR-') && !c.SUPABASE_PUBLISHABLE_KEY.includes('YOUR-');
}

// ---------- Router ----------
async function route() {
  try {
    if (!isConfigured()) return show('config', { title: 'Setup', tabs: false });
    if (!db.state.session) return show('auth', { title: 'Gainz', tabs: false });

    const h = location.hash || '#/today';
    let m;
    if (h === '#/today') return await openToday();
    if (h === '#/history') return await openHistoryHome();
    if (h === '#/history/list') return await openHistory();
    if ((m = h.match(/^#\/history\/calendar(?:\/([\d-]+))?$/))) return await openCalendar(m[1] || '');
    if ((m = h.match(/^#\/history\/(\d+)$/))) return await openWorkout(Number(m[1]));
    if ((m = h.match(/^#\/history\/(\d+)\/edit$/))) return await openWorkoutEdit(Number(m[1]));
    if (h === '#/progress') return await openProgress();
    if (h === '#/exercises') return await openSettings();
    if (h === '#/exercises/groups') return await openGroups();
    if (h === '#/exercises/new') return await openExerciseEdit(null);
    if ((m = h.match(/^#\/exercises\/(\d+)$/))) return await openExerciseEdit(Number(m[1]));
    if (h === '#/settings') return await openPrefs({ logOut });
    location.replace('#/today');
  } catch (err) {
    showError(err);
  }
}

// Unit suggestions for the weight "unit" boxes.
async function refreshWeightLabels() {
  try {
    const labels = await db.weightLabels();
    $('#weight-labels').replaceChildren(...labels.map((l) => el('option', { value: l })));
  } catch (err) {
    console.warn('Could not load unit suggestions', err);
  }
}

// ---------- Auth ----------
function setAuthBusy(busy) {
  $('#login-btn').disabled = busy;
  $('#signup-btn').disabled = busy;
}

// Supabase logs in with an email, so a plain username is turned into a stand-in
// address. Nothing is ever sent to it (email confirmation is off in Supabase).
// Typing a real email (anything with @) still works for older accounts.
const USERNAME_DOMAIN = 'example.com';
function loginEmail() {
  const raw = $('#auth-email').value.trim().toLowerCase();
  if (raw.includes('@')) return { email: raw };
  if (!/^[a-z0-9][a-z0-9._-]{1,29}$/.test(raw)) return { error: 'Usernames are 2–30 letters, numbers, dots, dashes or underscores.' };
  return { email: `${raw}@${USERNAME_DOMAIN}` };
}

async function handleLogin(e) {
  e.preventDefault();
  $('#auth-msg').textContent = '';
  const who = loginEmail();
  if (who.error) { $('#auth-msg').textContent = who.error; return; }
  setAuthBusy(true);
  const { error } = await db.sb.auth.signInWithPassword({ email: who.email, password: $('#auth-password').value });
  setAuthBusy(false);
  if (error) $('#auth-msg').textContent = /invalid login/i.test(error.message) ? 'Wrong username or password.' : error.message;
}

async function handleSignup() {
  if (!$('#auth-form').reportValidity()) return;
  $('#auth-msg').textContent = '';
  const who = loginEmail();
  if (who.error) { $('#auth-msg').textContent = who.error; return; }
  setAuthBusy(true);
  const { data, error } = await db.sb.auth.signUp({ email: who.email, password: $('#auth-password').value });
  setAuthBusy(false);
  if (error) $('#auth-msg').textContent = /already registered/i.test(error.message) ? 'That username is taken.' : error.message;
  else if (!data.session) $('#auth-msg').textContent = 'Check your email to confirm your account, then log in.';
}

// ---------- Start ----------
async function init() {
  $('#auth-form').addEventListener('submit', handleLogin);
  $('#signup-btn').addEventListener('click', handleSignup);
  window.addEventListener('hashchange', () => { flushDraft(); route(); });
  window.addEventListener('gainz:labels-changed', refreshWeightLabels);
  window.addEventListener('gainz:workouts-changed', resetHistory);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushDraft(); });

  if (!isConfigured()) return route();
  if (!window.supabase) { toast('Could not load Supabase. Check your connection and reload.', true); return; }

  db.initClient(window.APP_CONFIG.SUPABASE_URL, window.APP_CONFIG.SUPABASE_PUBLISHABLE_KEY);
  const { data } = await db.sb.auth.getSession();
  db.state.session = data.session;

  db.sb.auth.onAuthStateChange((_event, session) => {
    const changedUser = (session?.user?.id || null) !== (db.state.session?.user?.id || null);
    db.state.session = session;
    if (!changedUser) return;
    db.resetState();
    resetToday();
    resetHistory();
    // Defer: supabase-js recommends not making other calls inside this callback.
    setTimeout(() => {
      if (session) refreshWeightLabels();
      // Land on Today after signing in (replace() fires hashchange, which routes).
      if (session && location.hash !== '#/today') location.replace('#/today');
      else route();
    }, 0);
  });

  if (db.state.session) refreshWeightLabels();
  route();
}

init();
