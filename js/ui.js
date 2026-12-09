// Shared UI helpers: DOM building, toasts, screens, bottom sheets, formatting.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Small DOM builder. String children are always inserted as text (never parsed as HTML).
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Like node.replaceChildren(), but skips null/false (so `cond ? el(...) : null` is safe).
export function fill(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return node;
}

// ---------- Toast ----------
let toastTimer;
export function toast(text, isError = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 4500 : 1800);
}

export function showError(err) {
  console.error(err);
  const code = err?.code;
  if (code === 'PGRST205' || code === '42P01' || code === 'PGRST202' || code === '42703' || code === 'PGRST204') {
    toast('Database not updated yet: run sql/002_workouts.sql in the Supabase SQL Editor.', true);
    return;
  }
  toast(err?.message || String(err), true);
}

// ---------- Formatting ----------
export function fmtNum(n) {
  if (n === '' || n == null) return '';
  const x = Number(n);
  if (!Number.isFinite(x)) return String(n);
  return Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100);
}

// "135 lb", "90 lb per side", "red band"
export function fmtWeight(weight, label) {
  const w = fmtNum(weight);
  return [w, label || ''].filter(Boolean).join(' ') || '—';
}

// Effort per set: 1 = − (easier than expected), 2 = = (as expected), 3 = + (hard).
// Older entries logged on the 1–4 scale show 4 as +.
export function effortSymbol(e) { return e ? (e === 1 ? '−' : e === 2 ? '=' : '+') : ''; }
export function effortName(e) { return e ? (e === 1 ? 'easy' : e === 2 ? 'as expected' : 'hard') : 'not set'; }

export function fmtSet(s) {
  return `${fmtWeight(s.weight, s.weight_label)} × ${s.reps}`;
}

export function localDateISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 'YYYY-MM-DD' -> Date at local midnight (avoids the UTC shift of new Date('YYYY-MM-DD')).
export function parseLocalDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function dayLabel(dateOrIso) {
  const d = typeof dateOrIso === 'string' ? parseLocalDate(dateOrIso) : dateOrIso;
  const today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (localDateISO(d) === localDateISO(today)) return 'Today';
  if (localDateISO(d) === localDateISO(yesterday)) return 'Yesterday';
  const opts = { weekday: 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

export function shortDate(iso) {
  return parseLocalDate(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function fmtDuration(startTs, endTs) {
  if (!startTs || !endTs) return '';
  const mins = Math.round((new Date(endTs) - new Date(startTs)) / 60000);
  if (mins < 1 || mins > 24 * 60) return '';
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); return fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

export function uid() {
  return Math.random().toString(36).slice(2, 10);
}

// ---------- Screens ----------
const VIEWS = ['config', 'auth', 'today', 'history', 'workout', 'progress', 'settings', 'exercise-edit', 'groups', 'prefs'];
const TAB_FOR_VIEW = {
  today: 'today', history: 'history', workout: 'history', progress: 'progress',
  settings: 'exercises', 'exercise-edit': 'exercises', groups: 'exercises', prefs: 'today',
};

export function show(view, { title = 'Gainz', back = null, action = null, tabs = true } = {}) {
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  $('#title').textContent = title;
  document.title = title === 'Gainz' ? 'Gainz' : `${title} · Gainz`;

  const backBtn = $('#back-btn');
  backBtn.hidden = !back;
  backBtn.onclick = typeof back === 'function' ? back : (back ? () => { location.hash = back; } : null);

  const actionBtn = $('#header-action');
  actionBtn.hidden = !action;
  actionBtn.textContent = action ? action.label : '';
  actionBtn.setAttribute('aria-label', action?.aria || action?.label || '');
  actionBtn.onclick = action ? action.onClick : null;

  const tabbar = $('#tabbar');
  tabbar.hidden = !tabs;
  document.body.classList.toggle('has-tabs', !!tabs);
  const active = TAB_FOR_VIEW[view];
  for (const a of $$('#tabbar a')) a.setAttribute('aria-current', String(a.dataset.tab === active));

  window.scrollTo(0, 0);
}


// ---------- Bottom sheet (modal) ----------
// Returns a close() function. content is a Node; actions are optional footer buttons.
export function openSheet({ title, content, onClose }) {
  const backdrop = el('div', { class: 'sheet-backdrop' });
  const close = () => {
    backdrop.remove();
    document.body.classList.remove('sheet-open');
    onClose?.();
  };
  const sheet = el('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    el('div', { class: 'sheet-head' },
      el('h2', {}, title),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close }, 'Done'),
    ),
    el('div', { class: 'sheet-body' }, content),
  );
  backdrop.append(sheet);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.body.append(backdrop);
  document.body.classList.add('sheet-open');
  return close;
}

// Sheet with a few choices; resolves to the chosen value, or null if dismissed.
export function choose(title, message, options) {
  return new Promise((resolve) => {
    let picked = null;
    const close = openSheet({
      title,
      content: el('div', {},
        message ? el('p', { class: 'muted' }, message) : null,
        options.map((o) => el('button', {
          type: 'button', class: `btn ${o.primary ? 'btn-primary' : ''} ${o.danger ? 'btn-danger' : ''}`,
          onclick: () => { picked = o.value; close(); },
        }, o.label)),
      ),
      onClose: () => resolve(picked),
    });
  });
}

// ---------- Photo viewer ----------
export function viewPhoto(url, onDelete) {
  const close = openSheet({
    title: 'Photo',
    content: el('div', {},
      el('img', { src: url, class: 'photo-full', alt: 'Exercise photo' }),
      onDelete ? el('button', {
        type: 'button', class: 'btn btn-danger',
        onclick: async () => { if (confirm('Delete this photo?')) { close(); await onDelete(); } },
      }, 'Delete photo') : null,
    ),
  });
}

// Shrink a photo before upload (max side 1600px, JPEG) to save storage and data.
export async function resizeImage(file, maxSide = 1600, quality = 0.82) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let source = bitmap;
  let w; let h;
  if (bitmap) { w = bitmap.width; h = bitmap.height; } else {
    // Fallback for browsers without createImageBitmap support for this file type.
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    source = img; w = img.naturalWidth; h = img.naturalHeight;
  }
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob(
    (b) => (b ? resolve(b) : reject(new Error('Could not process photo'))), 'image/jpeg', quality));
}

// ---------- Exercise picker (search + create) ----------
// exercises: [{id, name, groupIds}], groups: [{id, name}] in display order.
export function pickExercise({ exercises, groups, alreadyAdded = new Set(), onPick, onCreate }) {
  const input = el('input', { type: 'search', placeholder: 'Search or type a new name', autocomplete: 'off', class: 'picker-search' });
  const list = el('div', { class: 'picker-list' });
  let closeSheet;

  const pick = async (fn) => { closeSheet(); await fn(); };

  const row = (ex) => el('button', {
    type: 'button', class: 'list-item',
    onclick: () => pick(() => onPick(ex)),
  }, el('span', {}, ex.name), alreadyAdded.has(ex.id) ? el('span', { class: 'tag' }, 'added') : el('span', { class: 'chev' }, '+'));

  function render() {
    const q = input.value.trim().replace(/\s+/g, ' ');
    const ql = q.toLowerCase();
    fill(list, );
    const matches = exercises.filter((ex) => !ql || ex.name.toLowerCase().includes(ql));
    const exact = exercises.find((ex) => ex.name.toLowerCase() === ql);
    if (q && !exact) {
      list.append(el('button', {
        type: 'button', class: 'list-item create-row',
        onclick: () => pick(() => onCreate(q)),
      }, el('span', {}, `+ Create “${q}”`), el('span', { class: 'chev' }, '›')));
    }
    if (!ql) {
      // Grouped by primary (first) muscle group.
      const pos = new Map(groups.map((g, i) => [g.id, i]));
      const primary = (ex) => ex.groupIds.filter((id) => pos.has(id)).sort((a, b) => pos.get(a) - pos.get(b))[0] ?? null;
      for (const g of [...groups, { id: null, name: 'Other' }]) {
        const items = matches.filter((ex) => primary(ex) === g.id);
        if (!items.length) continue;
        list.append(el('div', { class: 'group-title' }, g.name), el('div', { class: 'list' }, items.map(row)));
      }
      if (!exercises.length) list.append(el('p', { class: 'muted small' }, 'No exercises yet. Type a name above to create one.'));
    } else if (matches.length) {
      list.append(el('div', { class: 'list' }, matches.map(row)));
    }
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    list.querySelector('button')?.click();
  });
  render();
  closeSheet = openSheet({ title: 'Add lift', content: el('div', {}, input, list) });
  setTimeout(() => input.focus(), 50);
}

// Native <select> of exercises grouped by primary muscle group.
export function exerciseSelect(exercises, groups, selectedId, onChange) {
  const pos = new Map(groups.map((g, i) => [g.id, i]));
  const primary = (ex) => ex.groupIds.filter((id) => pos.has(id)).sort((a, b) => pos.get(a) - pos.get(b))[0] ?? null;
  const select = el('select', { onchange: (e) => onChange(Number(e.target.value)) });
  for (const g of [...groups, { id: null, name: 'Other' }]) {
    const items = exercises.filter((ex) => primary(ex) === g.id);
    if (!items.length) continue;
    select.append(el('optgroup', { label: g.name }, items.map((ex) => el('option', { value: String(ex.id) }, ex.name))));
  }
  if (selectedId != null) select.value = String(selectedId);
  return select;
}
