// This PC's clipboard history, sticky notes and settings. Plain Node (no Electron),
// so it can be unit tested.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_SETTINGS = {
  theme: 'light',          // 'light' | 'dark' | 'system'
  maxItems: 300,
  shortcutHistory: 'CommandOrControl+Alt+V',
  shortcutPinned: 'CommandOrControl+Alt+P',
  shortcutNote: 'CommandOrControl+Alt+N',
  shortcutTasks: 'CommandOrControl+Alt+K',
  shortcutTools: 'CommandOrControl+Alt+U',
  shortcutFiles: 'CommandOrControl+Alt+S',
  quickPastePinned: true,  // Ctrl+Alt+1..9 pastes pinned #1..#9
  autoPaste: true,         // Enter pastes into the previous app (otherwise copy only)
  launchAtStartup: true,
  paused: false,
  notifications: true,     // popup messages for team task changes
  remoteRequests: true,    // others may ask to see this screen (each time needs your OK)
  filesDir: '',            // where received files are saved; empty = Downloads/Dexter Files
  backupDir: '',           // empty = daily backup off
  backupIncludeImages: true,
  lastBackupAt: 0,
  lastBackupError: '',
};

const sha1 = (data) => crypto.createHash('sha1').update(data).digest('hex');
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
const debounce = (fn, ms) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };

/**
 * item: {id, type:'text'|'image', text?, img?, w?, h?, hash, pinned, pinnedAt, label, createdAt, uses}
 * note: {id, text, color, x?, y?, w, h, open, onTop, createdAt, updatedAt}
 */
function createLibrary(dataDir) {
  const imgDir = path.join(dataDir, 'images');
  const files = {
    items: path.join(dataDir, 'history.json'),
    notes: path.join(dataDir, 'notes.json'),
    settings: path.join(dataDir, 'settings.json'),
  };
  fs.mkdirSync(imgDir, { recursive: true });

  let settings = { ...DEFAULT_SETTINGS, ...readJson(files.settings, {}) };
  let items = readJson(files.items, []);
  let notes = readJson(files.notes, []);
  let listener = () => {};

  const saveItems = debounce(() => writeJson(files.items, items), 250);
  const saveNotes = debounce(() => writeJson(files.notes, notes), 300);
  const notify = () => listener();
  const itemsChanged = () => { saveItems(); notify(); };

  const imagePath = (name) => path.join(imgDir, name);
  const removeImage = (item) => {
    if (item.type === 'image' && item.img) fs.rm(imagePath(item.img), { force: true }, () => {});
  };
  const find = (id) => items.find((i) => i.id === id);
  const pinned = () => items.filter((i) => i.pinned).sort((a, b) => a.pinnedAt - b.pinnedAt);

  // always later than every existing pin, even for two pins in the same millisecond
  const nextPinTime = () => items.reduce((latest, i) => Math.max(latest, (i.pinnedAt || 0) + 1), Date.now());

  // drop the oldest unpinned items beyond the limit
  function trim() {
    let count = 0;
    items = items.filter((it) => {
      if (it.pinned || ++count <= settings.maxItems) return true;
      removeImage(it);
      return false;
    });
  }

  const newItem = (fields) => ({ id: newId(), pinned: false, pinnedAt: 0, label: '', createdAt: Date.now(), uses: 0, ...fields });

  return {
    dataDir,
    imagePath,
    find,
    pinned,
    notify,
    saveNotes,
    trim,
    get settings() { return settings; },
    get items() { return items; },
    get notes() { return notes; },
    onChange(fn) { listener = fn; },

    updateSettings(patch) {
      settings = { ...settings, ...patch };
      settings.maxItems = Math.max(10, Math.min(5000, Number(settings.maxItems) || DEFAULT_SETTINGS.maxItems));
      writeJson(files.settings, settings);
      notify();
    },

    saveImage(png) {
      const name = newId() + '.png';
      fs.writeFileSync(imagePath(name), png);
      return name;
    },

    // something was copied: add it, or move the existing copy to the top
    capture(hash, make) {
      const i = items.findIndex((x) => x.hash === hash);
      if (i >= 0) {
        const [it] = items.splice(i, 1);
        it.createdAt = Date.now();
        items.unshift(it);
      } else {
        items.unshift(newItem({ hash, ...make() }));
        trim();
      }
      itemsChanged();
    },

    // used items jump to the top of history
    markUsed(item) {
      item.uses = (item.uses || 0) + 1;
      item.createdAt = Date.now();
      const i = items.indexOf(item);
      if (i > 0) { items.splice(i, 1); items.unshift(item); }
      itemsChanged();
    },

    togglePin(id) {
      const it = find(id);
      if (!it) return;
      it.pinned = !it.pinned;
      it.pinnedAt = it.pinned ? nextPinTime() : 0;
      if (!it.pinned) trim();
      itemsChanged();
    },

    movePin(id, dir) {
      const list = pinned();
      const i = list.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i].pinnedAt, list[j].pinnedAt] = [list[j].pinnedAt, list[i].pinnedAt];
      if (list[i].pinnedAt === list[j].pinnedAt) list[i].pinnedAt += dir;
      itemsChanged();
    },

    remove(id) {
      const i = items.findIndex((x) => x.id === id);
      if (i < 0) return;
      removeImage(items[i]);
      items.splice(i, 1);
      itemsChanged();
    },

    clearHistory() {
      items = items.filter((i) => { if (i.pinned) return true; removeImage(i); return false; });
      itemsChanged();
    },

    // create a snippet, or edit a text item
    saveText({ id, text, label, pinned: pin }) {
      if (!text) return;
      if (id) {
        const it = find(id);
        if (it && it.type === 'text') Object.assign(it, { text, label: label || '', hash: 'txt:' + sha1(text) });
      } else {
        items.unshift(newItem({ type: 'text', text, label: label || '', hash: 'txt:' + sha1(text), pinned: !!pin, pinnedAt: pin ? nextPinTime() : 0 }));
      }
      itemsChanged();
    },

    addNote(note) { notes.unshift(note); saveNotes(); notify(); },
    removeNote(id) { notes = notes.filter((n) => n.id !== id); saveNotes(); notify(); },

    // after changing items/notes directly (e.g. restoring a backup)
    commit() { trim(); saveItems(); saveNotes(); notify(); },

    // write everything now (on quit)
    flush() { writeJson(files.items, items); writeJson(files.notes, notes); },
  };
}

module.exports = { createLibrary, DEFAULT_SETTINGS, sha1, newId };
