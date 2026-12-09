// Exercises tab: manage exercises, muscle groups, account.
import { fill, el, $, show, toast, showError, resizeImage, viewPhoto } from './ui.js';
import * as db from './db.js';
import { renderPhotos } from './workout-form.js';

// ---------- Main settings screen ----------
export async function openSettings() {
  show('settings', { title: 'Exercises' });
  const root = $('#settings-root');
  await db.loadCore(true);

  const search = el('input', { type: 'search', placeholder: 'Search exercises', autocomplete: 'off' });
  const listBox = el('div');
  const renderList = () => {
    const q = search.value.trim().toLowerCase();
    const items = db.state.exercises.filter((ex) => !q || ex.name.toLowerCase().includes(q));
    fill(listBox, items.length ? el('div', { class: 'list' }, items.map((ex) => el('button', {
      type: 'button', class: 'list-item', onclick: () => { location.hash = `#/exercises/${ex.id}`; },
    },
      el('div', {},
        el('div', {}, ex.name),
        ex.groupIds.length || db.isActivity(ex) ? el('div', { class: 'tags' },
          db.isActivity(ex) ? el('span', { class: 'tag tag-activity' }, 'Activity') : null,
          db.orderedGroupIds(ex.groupIds).map((id) => el('span', { class: 'tag' }, db.groupName(id)))) : null,
      ),
      el('span', { class: 'chev' }, '›'),
    ))) : el('p', { class: 'muted small' }, q ? 'No matches.' : 'No exercises yet.'));
  };
  search.addEventListener('input', renderList);
  renderList();

  fill(root, 
    el('div', { class: 'section-head' }, el('h2', {}, 'Your exercises'),
      el('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: () => { location.hash = '#/exercises/new'; } }, '+ New')),
    search,
    listBox,
    el('h2', { class: 'section-title' }, 'Muscle groups'),
    el('div', { class: 'list' }, el('button', {
      type: 'button', class: 'list-item', onclick: () => { location.hash = '#/exercises/groups'; },
    }, el('span', {}, `Edit muscle groups (${db.state.muscleGroups.length})`), el('span', { class: 'chev' }, '›'))),
    el('h2', { class: 'section-title' }, 'Account'),
    el('div', { class: 'card' },
      el('p', { class: 'muted small' }, `Signed in as ${(db.state.session?.user?.email || '').replace(/@example\.com$/, '')}`),
      el('button', {
        type: 'button', class: 'btn btn-danger',
        onclick: logOut,
      }, 'Log out'),
    ),
  );
}

// Log out on this phone no matter what. If the server says the session is
// already gone (expired, or revoked by a password change), the login stored
// on the phone is cleared by hand so you're never stuck "logged in".
async function logOut() {
  let failed = false;
  try { failed = Boolean((await db.sb.auth.signOut()).error); } catch { failed = true; }
  if (!failed) return; // onAuthStateChange shows the login screen
  try { await db.sb.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
  try {
    for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token/.test(k)) localStorage.removeItem(k);
  } catch { /* storage unavailable */ }
  location.hash = '#/today';
  location.reload();
}

// ---------- Add / edit exercise ----------
export async function openExerciseEdit(id) {
  await db.loadCore();
  const ex = id == null ? null : db.exerciseById(id);
  if (id != null && !ex) { location.hash = '#/exercises'; return; }
  show('exercise-edit', { title: ex ? 'Edit exercise' : 'New exercise', back: '#/exercises' });

  const chosen = new Set(ex?.groupIds || []);
  const name = el('input', { type: 'text', maxlength: '80', required: true, value: ex?.name || '', placeholder: 'e.g. Hack Squat' });
  const notes = el('textarea', { rows: 3, value: ex?.notes || '', placeholder: 'Seat height, pin position, grip…' });
  const msg = el('div', { class: 'msg' });
  const chips = el('div', { class: 'chips' });
  let kind = ex?.kind || 'lift';
  const kindRow = el('div', { class: 'chips kind-chips', role: 'group', 'aria-label': 'Type' });
  const renderKind = () => {
    fill(kindRow, [['lift', 'Lift', 'sets of weight × reps'], ['activity', 'Activity', 'minutes + effort']].map(([value, label, hint]) => el('button', {
      type: 'button', class: `chip ${value === 'activity' ? 'chip-activity' : ''}`, 'aria-pressed': String(kind === value),
      onclick: () => { kind = value; renderKind(); },
    }, label, el('span', { class: 'chip-hint' }, ` · ${hint}`))));
    photosField.hidden = kind === 'activity';
    notes.placeholder = kind === 'activity' ? 'Where, who with…' : 'Seat height, pin position, grip…';
  };

  const renderChips = () => fill(chips, 
    ...db.state.muscleGroups.map((g) => el('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(chosen.has(g.id)),
      onclick: (e) => {
        if (chosen.has(g.id)) chosen.delete(g.id); else chosen.add(g.id);
        e.currentTarget.setAttribute('aria-pressed', String(chosen.has(g.id)));
      },
    }, g.name)),
    el('button', {
      type: 'button', class: 'chip chip-new',
      onclick: async () => {
        const g = await promptNewGroup();
        if (g) { chosen.add(g.id); renderChips(); }
      },
    }, '+ New group'),
  );
  renderChips();

  const photos = el('div', { class: 'photos' });
  const pending = []; // photos picked before a new exercise is saved: [{ blob, url }]
  if (ex) renderPhotos(photos, ex.id);
  else renderPending();

  function renderPending() {
    const input = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    const addBtn = el('label', { class: 'photo-add' }, '📷 Add photo', input);
    input.addEventListener('change', async () => {
      const files = [...(input.files || [])];
      if (!files.length) return;
      addBtn.classList.add('busy');
      for (const file of files) {
        try {
          const blob = await resizeImage(file);
          pending.push({ blob, url: URL.createObjectURL(blob) });
        } catch (err) { showError(err); }
      }
      renderPending();
    });
    fill(photos,
      pending.map((ph, i) => el('button', {
        type: 'button', class: 'thumb', 'aria-label': 'View photo',
        onclick: () => viewPhoto(ph.url, () => { URL.revokeObjectURL(ph.url); pending.splice(i, 1); renderPending(); }),
      }, el('img', { src: ph.url, alt: '' }))),
      addBtn,
    );
  }

  const photosField = el('div', { class: 'field' }, el('span', { class: 'label' }, 'Photos (machine setup, optional)'), photos);
  renderKind();
  const form = el('form', { class: 'card', autocomplete: 'off' },
    el('label', { class: 'field' }, el('span', {}, 'Name'), name),
    el('div', { class: 'field' }, el('span', { class: 'label' }, 'Type'), kindRow),
    el('div', { class: 'field' }, el('span', { class: 'label' }, 'Muscle groups'), chips),
    el('label', { class: 'field' }, el('span', {}, 'Setup notes (shown every time you log it)'), notes),
    photosField,
    el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save'),
    ex ? el('button', { type: 'button', class: 'btn btn-danger', onclick: remove }, 'Delete exercise') : null,
    msg,
  );
  form.addEventListener('submit', save);
  $('#exercise-edit-root').replaceChildren(form);
  if (!ex) name.focus();

  async function save(e) {
    e.preventDefault();
    const fields = {
      name: name.value.trim().replace(/\s+/g, ' '),
      notes: notes.value.trim() || null,
      kind,
    };
    if (!fields.name) return;
    msg.textContent = '';
    try {
      let saved;
      if (ex) {
        saved = await db.updateExercise(ex.id, fields);
        await db.setExerciseGroups(saved, db.orderedGroupIds([...chosen]));
      } else {
        saved = await db.createExercise({ ...fields, groupIds: db.orderedGroupIds([...chosen]) });
        let failed = 0;
        for (const ph of pending) {
          try { await db.addPhoto(saved.id, ph.blob); } catch (err) { console.warn(err); failed += 1; }
          URL.revokeObjectURL(ph.url);
        }
        pending.length = 0;
        if (failed) { toast(`Exercise saved, but ${failed} photo${failed === 1 ? '' : 's'} didn't upload. Try adding again.`, true); location.replace(`#/exercises/${saved.id}`); return; }
      }
      toast('Saved');
      location.replace(ex ? '#/exercises' : `#/exercises/${saved.id}`);
    } catch (err) {
      msg.textContent = err.code === '23505' ? 'You already have an exercise with that name.' : err.message;
    }
  }

  async function remove() {
    if (!confirm(`Delete “${ex.name}”, its photos, and ALL of its logged sets? This can’t be undone.`)) return;
    try {
      await db.deleteExercise(ex.id);
      toast('Exercise deleted');
      location.replace('#/exercises');
    } catch (err) { showError(err); }
  }
}

function cleanName(s) {
  return String(s || '').trim().replace(/\s+/g, ' ').slice(0, 40);
}

async function promptNewGroup() {
  const name = cleanName(prompt('New muscle group name'));
  if (!name) return null;
  const existing = db.state.muscleGroups.find((g) => g.name.toLowerCase() === name.toLowerCase());
  if (existing) { toast(`“${existing.name}” already exists`); return existing; }
  try { return await db.addMuscleGroup(name); } catch (err) { showError(err); return null; }
}

// ---------- Muscle groups ----------
export async function openGroups() {
  show('groups', { title: 'Muscle groups', back: '#/exercises' });
  await db.loadCore();
  const root = $('#groups-root');

  const listBox = el('div', { class: 'list' });
  const render = () => {
    const groups = db.state.muscleGroups;
    if (!groups.length) { fill(listBox, el('div', { class: 'empty' }, 'No muscle groups yet. Add one below.')); return; }
    fill(listBox, ...groups.map((g, i) => {
      const count = db.state.exercises.filter((ex) => ex.groupIds.includes(g.id)).length;
      return el('div', { class: 'group-row' },
        el('div', { class: 'group-name' },
          el('input', {
            type: 'text', value: g.name, maxlength: '40', 'aria-label': `Rename ${g.name}`,
            onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
            onchange: async (e) => {
              const name = cleanName(e.target.value);
              if (!name || name === g.name) { e.target.value = g.name; return; }
              try { await db.renameMuscleGroup(g, name); toast('Renamed'); } catch (err) {
                toast(err.code === '23505' ? 'That name is already used.' : err.message, true);
                e.target.value = g.name;
              }
            },
          }),
          el('div', { class: 'meta' }, `${count} exercise${count === 1 ? '' : 's'}`),
        ),
        el('button', { type: 'button', class: 'sq', 'aria-label': 'Move up', onclick: () => move(i, -1) }, '↑'),
        el('button', { type: 'button', class: 'sq', 'aria-label': 'Move down', onclick: () => move(i, 1) }, '↓'),
        el('button', { type: 'button', class: 'sq del', 'aria-label': `Delete ${g.name}`, onclick: () => remove(g, count) }, '×'),
      );
    }));
  };

  async function move(i, dir) {
    const j = i + dir;
    const groups = db.state.muscleGroups;
    if (j < 0 || j >= groups.length) return;
    [groups[i], groups[j]] = [groups[j], groups[i]];
    render();
    try { await db.saveGroupOrder(); } catch (err) { showError(err); }
  }

  async function remove(g, count) {
    const detail = count ? `\n\n${count} exercise${count === 1 ? '' : 's'} will lose this tag. The exercises and their sets are kept.` : '';
    if (!confirm(`Delete muscle group “${g.name}”?${detail}`)) return;
    try { await db.deleteMuscleGroup(g.id); render(); toast('Deleted'); } catch (err) { showError(err); }
  }

  const newName = el('input', { type: 'text', maxlength: '40', placeholder: 'New muscle group', required: true });
  const addForm = el('form', { class: 'add-row', autocomplete: 'off' }, newName, el('button', { type: 'submit', class: 'btn btn-primary' }, 'Add'));
  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = cleanName(newName.value);
    if (!name) return;
    if (db.state.muscleGroups.some((g) => g.name.toLowerCase() === name.toLowerCase())) { toast('That muscle group already exists.'); return; }
    try { await db.addMuscleGroup(name); newName.value = ''; render(); toast(`Added ${name}`); } catch (err) { showError(err); }
  });

  render();
  fill(root, 
    el('p', { class: 'muted small' }, 'Tap a name to rename it. The arrows set the order used in exercise lists.'),
    listBox,
    addForm,
  );
}
