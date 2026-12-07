const $ = (id) => document.getElementById(id);
const api = window.clip;

let state = { items: [], notes: [], settings: {}, noteColors: {} };
let tab = 'all';
let selected = 0;
let visible = [];
let editingId = null;

const TABS = ['all', 'pinned', 'notes', 'tasks', 'tools', 'settings']; // Tasks: tasks.js, Tools: tools.js

// ------------------------------------------------------------ helpers
const isLink = (t) => /^(https?:\/\/|www\.)\S+$/i.test(t.trim());
const looksLikeCode = (t) => t.includes('\n') && (/[{};<>]/.test(t) || /^\s{2,}\S/m.test(t));
function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : d + ' days ago';
}
function dayGroup(ts) {
  const d = new Date(ts); const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= start) return 'Today';
  if (ts >= start - 86400000) return 'Yesterday';
  if (ts >= start - 6 * 86400000) return 'This week';
  return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}
const prettyAcc = (a) => (a || '').replace('CommandOrControl', 'Ctrl').replace(/\+/g, ' + ');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function btn(label, title, onClick, cls = '') {
  const b = el('button', cls, label); b.title = title;
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}
function iconBtn(name, title, onClick, cls = '') {
  const b = btn('', title, onClick, cls);
  b.setAttribute('aria-label', title);
  b.append(icon(name, 15));
  return b;
}

const pinnedSorted = () => state.items.filter((i) => i.pinned).sort((a, b) => a.pinnedAt - b.pinnedAt);
const notesSorted = () => [...state.notes].sort((a, b) => b.updatedAt - a.updatedAt);

function computeVisible() {
  const q = $('search').value.trim().toLowerCase();
  const words = q ? q.split(/\s+/) : [];
  const match = (hay) => words.every((w) => hay.includes(w));
  if (tab === 'notes') return notesSorted().filter((n) => !q || match(n.text.toLowerCase()));

  const f = $('filter').value;
  let list = tab === 'pinned' ? pinnedSorted() : [...state.items].sort((a, b) => b.createdAt - a.createdAt);
  if (f) {
    list = list.filter((i) =>
      f === 'image' ? i.type === 'image'
        : f === 'link' ? i.type === 'text' && isLink(i.text)
          : i.type === 'text');
  }
  if (q) {
    list = list.filter((i) => match(((i.type === 'image' ? 'image picture screenshot' : i.text) + ' ' + (i.label || '')).toLowerCase()));
  }
  return list;
}

// ------------------------------------------------------------ render
function renderCounts() {
  const pins = state.items.filter((i) => i.pinned).length;
  $('countAll').textContent = state.items.length || '';
  $('countPinned').textContent = pins || '';
  $('countNotes').textContent = state.notes.length || '';
  $('paused').hidden = !state.settings.paused;
  Tasks.count();
}

let toastTimer = null;
function toast(text, kind = '') {
  const t = $('toast');
  t.className = 'toast ' + kind;
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'err' ? 3500 : 1500);
}

const HINTS = {
  all: [['↑↓', 'move'], ['Enter', 'paste'], ['Ctrl+P', 'pin'], ['Ctrl+D', 'delete'], ['Alt+1-9', 'quick paste'], ['Right-click', 'more']],
  pinned: [['Enter', 'paste'], ['Ctrl+↑↓', 'reorder'], ['Ctrl+Alt+1-9', 'paste anywhere'], ['Ctrl+E', 'edit'], ['Ctrl+N', 'new']],
  notes: [['Enter', 'open note'], ['Ctrl+N', 'new note'], ['Ctrl+D', 'delete'], ['Ctrl+Alt+N', 'new note anywhere']],
  tasks: [['Enter', 'open'], ['Ctrl+Enter', 'next status'], ['Ctrl+M', 'done'], ['Ctrl+N', 'new'], ['Ctrl+B', 'board']],
};
const PLACEHOLDERS = { all: 'Search history…', pinned: 'Search pinned…', notes: 'Search notes…', tasks: 'Search tasks…' };
const NEW_BUTTON = { all: ['Snippet', 'New snippet'], pinned: ['Snippet', 'New snippet'], notes: ['Note', 'New sticky note'], tasks: ['Task', 'New task'] };

function render() {
  renderCounts();
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('listView').hidden = tab === 'settings' || tab === 'tools';
  $('toolsView').hidden = tab !== 'tools';
  $('settingsView').hidden = tab !== 'settings';
  if (tab === 'settings') { renderSettingsLive(); return; }
  if (tab === 'tools') return;

  $('filter').hidden = tab === 'notes' || tab === 'tasks';
  $('taskFilter').hidden = tab !== 'tasks';
  $('teamStatus').hidden = tab !== 'tasks';
  $('newLabel').textContent = NEW_BUTTON[tab][0];
  $('newBtn').title = `${NEW_BUTTON[tab][1]} (Ctrl+N)`;
  $('search').placeholder = PLACEHOLDERS[tab];
  $('hints').replaceChildren(...HINTS[tab].map(([k, v]) => { const s = el('span'); s.append(el('kbd', '', k), ' ' + v); return s; }));
  if (tab === 'tasks') { Tasks.render(); return; }

  visible = computeVisible();
  if (selected >= visible.length) selected = Math.max(0, visible.length - 1);

  const ul = $('list');
  const frag = document.createDocumentFragment();
  const grouped = tab === 'all' && !$('search').value.trim();
  let lastGroup = null;
  visible.forEach((it, idx) => {
    if (grouped) {
      const g = dayGroup(it.createdAt);
      if (g !== lastGroup) { frag.append(el('li', 'group-head', g)); lastGroup = g; }
    }
    frag.append(tab === 'notes' ? noteRow(it, idx) : itemRow(it, idx));
  });
  ul.replaceChildren(frag);

  const empty = $('empty');
  empty.hidden = visible.length > 0;
  if (!visible.length) {
    empty.innerHTML = '';
    if ($('search').value) empty.textContent = 'No matches.';
    else if (tab === 'pinned') empty.innerHTML = 'Nothing pinned yet.<br>Select an item and press <b>Ctrl+P</b> (or click the star),<br>or create one with <b>Snippet</b>.';
    else if (tab === 'notes') empty.innerHTML = 'No sticky notes yet.<br>Click <b>Note</b> or press <b>Ctrl+Alt+N</b> anywhere.';
    else empty.innerHTML = 'Your clipboard history is empty.<br>Copy something and it will show up here.';
  }
}

function itemRow(it, idx) {
  const pins = pinnedSorted();
  const li = el('li', 'item' + (it.pinned ? ' pinned' : '') + (idx === selected ? ' selected' : ''));
  li.dataset.id = it.id;

  const kind = it.type === 'image' ? 'image' : isLink(it.text) ? 'link' : 'text';
  const ico = el('div', 'ico');
  ico.append(icon(kind, 16));
  const pinNo = it.pinned ? pins.indexOf(it) + 1 : 0;
  const n = tab === 'pinned' ? (pinNo <= 9 ? pinNo : 0) : idx < 9 ? idx + 1 : 0;
  if (n) {
    const badge = el('span', 'n', String(n));
    badge.title = tab === 'pinned' ? `Ctrl+Alt+${n} pastes this anywhere` : `Alt+${n} pastes this`;
    ico.append(badge);
  }
  li.append(ico);

  const body = el('div', 'body');
  if (it.label) body.append(el('div', 'label', it.label));
  if (it.type === 'image') {
    const img = el('img', 'thumb');
    img.src = it.imgUrl; img.loading = 'lazy'; img.alt = 'Copied image';
    body.append(img);
    body.append(el('div', 'meta', `Image · ${it.w} × ${it.h} · ${ago(it.createdAt)}`));
  } else {
    const t = it.text.length > 500 ? it.text.slice(0, 500) + '…' : it.text;
    body.append(el('div', 'preview' + (kind === 'link' ? ' link' : looksLikeCode(it.text) ? ' code' : ''), t));
    const lines = it.text.split('\n').length;
    body.append(el('div', 'meta', [ago(it.createdAt), `${it.text.length} chars`, lines > 1 ? `${lines} lines` : '', it.uses ? `used ${it.uses}×` : ''].filter(Boolean).join(' · ')));
  }
  li.append(body);

  if (it.pinned && tab === 'all') { const flag = el('span', 'pin-flag'); flag.append(icon('star', 13)); li.append(flag); }
  const actions = el('div', 'actions');
  actions.append(
    iconBtn('star', it.pinned ? 'Unpin (Ctrl+P)' : 'Pin (Ctrl+P)', () => api.togglePin(it.id), it.pinned ? 'on' : ''),
    iconBtn('copy', 'Copy only (Ctrl+Enter)', () => { api.copy(it.id); flash(li); }),
    iconBtn('more', 'More (right-click)', () => api.contextMenu(it.id)),
    iconBtn('trash', 'Delete (Ctrl+D)', () => api.remove(it.id)),
  );
  li.append(actions);

  li.onclick = () => { selected = idx; api.paste(it.id); };
  li.oncontextmenu = (e) => { e.preventDefault(); selected = idx; highlight(); api.contextMenu(it.id); };
  return li;
}

function noteRow(n, idx) {
  const li = el('li', 'item' + (idx === selected ? ' selected' : ''));
  const sw = el('div', 'swatch');
  sw.style.background = state.noteColors[n.color] || '#fff4b0';
  li.append(sw);
  const body = el('div', 'body');
  const lines = n.text.trim().split('\n');
  body.append(el('div', 'note-title', lines[0] || 'Empty note'));
  if (lines.length > 1) {
    const p = el('div', 'preview', lines.slice(1).join('\n').trim());
    p.style.webkitLineClamp = '2';
    body.append(p);
  }
  body.append(el('div', 'meta', `${n.open ? 'On screen · ' : ''}edited ${ago(n.updatedAt)}`));
  li.append(body);
  const actions = el('div', 'actions');
  actions.append(
    iconBtn('external', 'Open note (Enter)', () => api.noteOpen(n.id)),
    iconBtn('copy', 'Copy note text', async () => { await navigator.clipboard.writeText(n.text); flash(li); }),
    iconBtn('trash', 'Delete (Ctrl+D)', () => api.noteDelete(n.id)),
  );
  li.append(actions);
  li.onclick = () => { selected = idx; api.noteOpen(n.id); };
  return li;
}

function highlight() {
  const rows = document.querySelectorAll('#list .item');
  rows.forEach((li, i) => li.classList.toggle('selected', i === selected));
  if (rows[selected]) rows[selected].scrollIntoView({ block: 'nearest' });
}
function flash(li) { li.animate([{ background: 'color-mix(in srgb, var(--ok) 25%, transparent)' }, { background: '' }], { duration: 450 }); }

function setTab(t) {
  tab = TABS.includes(t) ? t : 'all';
  selected = 0;
  visible = [];
  if (tab === 'settings') fillSettings();
  render();
  if (tab === 'tools') Tools.open();
  else if (tab !== 'settings') $('search').focus();
  if (tab === 'tasks') Tasks.open();
}

// ------------------------------------------------------------ keyboard
document.addEventListener('keydown', (e) => {
  if (!$('taskModal').hidden) { Tasks.onModalKey(e); return; }
  if (!$('modal').hidden) {
    if (e.key === 'Escape') closeModal();
    if (e.key === 'Enter' && e.ctrlKey) saveModal();
    return;
  }
  if (e.key === 'Tab' && !document.activeElement?.classList.contains('shortcut')) {
    e.preventDefault();
    setTab(TABS[(TABS.indexOf(tab) + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length]);
    return;
  }
  if (e.ctrlKey && !e.altKey && /^[1-6]$/.test(e.key) && !document.activeElement?.classList.contains('shortcut')) {
    e.preventDefault();
    setTab(TABS[+e.key - 1]);
    return;
  }
  if (e.key === 'Escape') {
    if (document.activeElement?.classList.contains('shortcut')) return;
    if (!$('listView').hidden && $('search').value) { $('search').value = ''; selected = 0; render(); } else api.hide();
    return;
  }
  if (tab === 'settings') return;
  if (tab === 'tools') { Tools.onKey(e); return; }

  const cur = visible[selected];
  const k = e.key.toLowerCase();
  const move = (to) => { selected = Math.max(0, Math.min(to, visible.length - 1)); highlight(); };
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.ctrlKey && tab === 'pinned' && cur) {
    e.preventDefault();
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    api.pinMove(cur.id, dir);
    selected = Math.max(0, Math.min(selected + dir, visible.length - 1));
    return;
  }
  if (e.key === 'ArrowDown') { e.preventDefault(); move(selected + 1); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); move(selected - 1); return; }
  if (e.key === 'PageDown') { e.preventDefault(); move(selected + 8); return; }
  if (e.key === 'PageUp') { e.preventDefault(); move(selected - 8); return; }
  if (e.ctrlKey && k === 'n') { e.preventDefault(); newThing(); return; }
  if (e.ctrlKey && k === 'f') { e.preventDefault(); $('search').focus(); $('search').select(); return; }

  if (tab === 'tasks') { Tasks.onKey(e); return; }

  if (tab === 'notes') {
    if (e.key === 'Enter' && cur) { e.preventDefault(); api.noteOpen(cur.id); }
    else if (e.altKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); const n = visible[+e.key - 1]; if (n) api.noteOpen(n.id); }
    else if (e.ctrlKey && k === 'd' && cur) { e.preventDefault(); api.noteDelete(cur.id); }
    return;
  }

  if (e.key === 'Enter' && cur) { e.preventDefault(); if (e.ctrlKey) { api.copy(cur.id); api.hide(); } else api.paste(cur.id); return; }
  if (e.altKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); const it = visible[+e.key - 1]; if (it) api.paste(it.id); return; }
  if (e.ctrlKey && k === 'p' && cur) { e.preventDefault(); api.togglePin(cur.id); return; }
  if (e.ctrlKey && k === 'd' && cur) { e.preventDefault(); api.remove(cur.id); return; }
  if (e.ctrlKey && k === 'e' && cur?.type === 'text') { e.preventDefault(); openModal(cur.id); return; }
  if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') { e.preventDefault(); if (cur) api.contextMenu(cur.id); }
});

function newThing() {
  if (tab === 'tasks') Tasks.create();
  else if (tab === 'notes') api.noteNew('');
  else openModal(null);
}

$('search').addEventListener('input', () => { selected = 0; render(); });
$('filter').addEventListener('change', () => { selected = 0; render(); $('search').focus(); });
$('closeBtn').onclick = () => api.hide();
$('teamBtn').onclick = () => api.teamOpen();
$('newBtn').onclick = newThing;
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

// ------------------------------------------------------------ snippet modal
function openModal(id) {
  editingId = id;
  const it = id && state.items.find((i) => i.id === id);
  $('modalTitle').textContent = it ? 'Edit item' : 'New snippet';
  $('mLabel').value = it?.label || '';
  $('mText').value = it?.text || '';
  $('mPinned').checked = it ? it.pinned : true;
  $('mPinned').parentElement.hidden = !!it;
  $('modal').hidden = false;
  $('mText').focus();
}
function closeModal() { $('modal').hidden = true; $('search').focus(); }
async function saveModal() {
  const text = $('mText').value;
  if (!text) return;
  await api.saveText({ id: editingId, text, label: $('mLabel').value.trim(), pinned: $('mPinned').checked });
  closeModal();
}
$('mSave').onclick = saveModal;
$('mCancel').onclick = closeModal;

// ------------------------------------------------------------ settings (auto-saved)
function msg(text, kind = '') { const m = $('settingsMsg'); m.className = 'msg ' + kind; m.textContent = text; }

function fillSettings() {
  const s = state.settings;
  for (const [id, key] of Object.entries(SHORTCUT_KEYS)) {
    $(id).value = prettyAcc(s[key]); $(id).dataset.acc = s[key] || '';
  }
  $('sQuick').checked = s.quickPastePinned;
  $('sAuto').checked = s.autoPaste;
  $('sStartup').checked = s.launchAtStartup;
  $('sPaused').checked = s.paused;
  $('sNotify').checked = s.notifications;
  $('sMax').value = s.maxItems;
  $('sBackupImages').checked = s.backupIncludeImages;
  msg('');
  renderSettingsLive();
}

// parts of settings that can change while the tab is open
function renderSettingsLive() {
  const s = state.settings;
  document.querySelectorAll('#sTheme button').forEach((b) => b.classList.toggle('on', b.dataset.v === (s.theme || 'light')));
  $('sFilesDir').value = state.filesFolder || '';
  $('sFilesDir').title = state.filesFolder || '';
  $('defaultFilesDir').disabled = !s.filesDir;
  $('sBackupDir').value = s.backupDir || '';
  $('sBackupDir').title = state.backupFile || '';
  const has = !!s.backupDir;
  $('backupNow').disabled = !has;
  $('openBackupDir').disabled = !has;
  const info = $('backupInfo');
  if (!has) { info.className = 'hint'; info.textContent = 'Choose a folder to turn on the automatic daily backup.'; }
  else if (s.lastBackupError) { info.className = 'hint err'; info.textContent = 'Last backup failed: ' + s.lastBackupError; }
  else if (s.lastBackupAt) { info.className = 'hint ok'; info.textContent = `✓ Last backup ${new Date(s.lastBackupAt).toLocaleString()} → ${state.backupFile}`; }
  else { info.className = 'hint'; info.textContent = 'The first backup runs shortly.'; }
}

async function saveSettings(patch) {
  const { failed } = await api.setSettings(patch);
  if (failed.length) msg(`Another app already uses: ${failed.map(prettyAcc).join(', ')}. Pick a different shortcut.`, 'err');
  else msg('Saved ✓', 'ok');
}

document.querySelectorAll('#sTheme button').forEach((b) => { b.onclick = () => saveSettings({ theme: b.dataset.v }); });
for (const [id, key] of [['sQuick', 'quickPastePinned'], ['sAuto', 'autoPaste'], ['sStartup', 'launchAtStartup'], ['sPaused', 'paused'], ['sNotify', 'notifications'], ['sBackupImages', 'backupIncludeImages']]) {
  $(id).addEventListener('change', () => saveSettings({ [key]: $(id).checked }));
}
$('sMax').addEventListener('change', () => saveSettings({ maxItems: +$('sMax').value }));

const KEYMAP = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', '+': 'Plus' };
const SHORTCUT_KEYS = { sHistory: 'shortcutHistory', sPinned: 'shortcutPinned', sNote: 'shortcutNote', sTasks: 'shortcutTasks', sTools: 'shortcutTools', sFiles: 'shortcutFiles' };
document.querySelectorAll('.shortcut').forEach((inp) => {
  inp.addEventListener('focus', () => { inp.classList.add('recording'); inp.value = 'Press keys…'; });
  inp.addEventListener('blur', () => { inp.classList.remove('recording'); inp.value = prettyAcc(inp.dataset.acc); });
  inp.addEventListener('keydown', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    if (e.key === 'Escape' || e.key === 'Tab') { inp.blur(); return; }
    const mods = [];
    if (e.ctrlKey) mods.push('CommandOrControl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Super');
    if (!mods.length) { msg('Use at least one modifier key (Ctrl / Alt / Shift / Win).', 'err'); return; }
    const key = KEYMAP[e.key] || (e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key);
    inp.dataset.acc = [...mods, key].join('+');
    inp.blur();
    saveSettings({ [SHORTCUT_KEYS[inp.id]]: inp.dataset.acc });
  });
});

$('pickDir').onclick = async () => {
  const dir = await api.backupPickDir();
  if (dir) msg('Backup folder set. The first backup was made now.', 'ok');
};
$('backupNow').onclick = async () => {
  $('backupNow').disabled = true;
  const r = await api.backupNow();
  $('backupNow').disabled = false;
  if (r.ok) msg('Backup saved ✓', 'ok'); else msg('Backup failed: ' + r.error, 'err');
};
$('openBackupDir').onclick = () => api.backupOpenFolder();
$('pickFilesDir').onclick = async () => {
  const r = await api.filesChooseFolder();
  if (r) msg(r.ok ? 'Received files will be saved there.' : r.error, r.ok ? 'ok' : 'err');
};
$('openFilesDir').onclick = () => api.filesOpenFolder();
$('defaultFilesDir').onclick = async () => { await api.filesDefaultFolder(); msg('Using Downloads/Dexter Files.', 'ok'); };
$('restoreBtn').onclick = async () => {
  const r = await api.backupRestore();
  if (!r) return;
  if (r.ok) msg(`Restored ${r.addedItems} item(s) and ${r.addedNotes} note(s). Existing items were kept.`, 'ok');
  else msg('Restore failed: ' + r.error, 'err');
};
$('clearBtn').onclick = async () => { if (await api.clear()) msg('History cleared. Pinned items were kept.', 'ok'); };

// ------------------------------------------------------------ wiring
// runs after tasks.js and tools.js have loaded
document.addEventListener('DOMContentLoaded', () => {
  api.onState((s) => { state = s; render(); });
  api.onOpenTab((t) => {
    $('search').value = ''; $('filter').value = '';
    setTab(t);
  });
  api.onEdit((id) => openModal(id));
  api.onNewTask(async (text) => { setTab('tasks'); await Tasks.create(text); });
  api.onOpenTool((text) => { Tools.use(text); setTab('tools'); });
  api.getState().then((s) => { state = s; render(); });
  Tasks.load();
  setInterval(() => {
    const idle = $('modal').hidden && $('taskModal').hidden && document.hasFocus();
    if (idle && !['settings', 'tools'].includes(tab)) render();
  }, 30000);
});
