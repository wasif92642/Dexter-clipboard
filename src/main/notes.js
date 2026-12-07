// Sticky note windows.
const { app, BrowserWindow, screen } = require('electron');
const path = require('path');
const { newId } = require('../core/library');

const COLORS = {
  yellow: '#fff4b0', green: '#d4f5cf', pink: '#ffd6e0', blue: '#d3e8ff', purple: '#e6dbff', gray: '#ececec',
};

module.exports = function createNotes(ctx) {
  const { library } = ctx;
  const windows = new Map(); // note id -> BrowserWindow
  const find = (id) => library.notes.find((n) => n.id === id);
  const windowFor = (id) => { const w = windows.get(id); return w && !w.isDestroyed() ? w : null; };
  const onScreen = (x, y) => screen.getAllDisplays()
    .some(({ workArea: a }) => x >= a.x && y >= a.y && x < a.x + a.width - 40 && y < a.y + a.height - 40);

  function open(id) {
    const n = find(id);
    if (!n) return;
    const existing = windowFor(id);
    if (existing) { existing.show(); existing.focus(); return; }

    const position = n.x != null && onScreen(n.x, n.y) ? { x: n.x, y: n.y } : {};
    const w = new BrowserWindow({
      width: n.w || 300, height: n.h || 280, ...position, minWidth: 230, minHeight: 150,
      frame: false, show: false, alwaysOnTop: !!n.onTop, skipTaskbar: true, title: 'Sticky note',
      backgroundColor: COLORS[n.color] || COLORS.yellow,
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    w.loadFile(path.join(__dirname, '..', 'renderer', 'note.html'), { query: { id } });
    w.once('ready-to-show', () => w.show());

    let timer = null;
    const saveBounds = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (w.isDestroyed()) return;
        const b = w.getBounds();
        Object.assign(n, { x: b.x, y: b.y, w: b.width, h: b.height });
        library.saveNotes();
      }, 400);
    };
    w.on('moved', saveBounds);
    w.on('resized', saveBounds);
    w.on('closed', () => {
      windows.delete(id);
      if (!app.isQuitting) { n.open = false; library.saveNotes(); library.notify(); }
    });

    windows.set(id, w);
    n.open = true;
    library.saveNotes();
    library.notify();
  }

  function create(text = '') {
    const names = Object.keys(COLORS);
    const { workArea: a } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const offset = (windows.size % 6) * 28;
    const n = {
      id: newId(), text, color: names[library.notes.length % names.length],
      w: 300, h: 280, open: false, onTop: false, createdAt: Date.now(), updatedAt: Date.now(),
      y: a.y + 80 + offset,
    };
    n.x = Math.min(a.x + a.width - n.w - 20, a.x + 80 + offset + Math.round(a.width * 0.45));
    library.addNote(n);
    open(n.id);
  }

  function update(id, patch) {
    const n = find(id);
    if (!n) return undefined;
    if (typeof patch.text === 'string') { n.text = patch.text; n.updatedAt = Date.now(); }
    if (COLORS[patch.color]) { n.color = patch.color; n.updatedAt = Date.now(); }
    if (typeof patch.onTop === 'boolean') {
      n.onTop = patch.onTop;
      windowFor(id)?.setAlwaysOnTop(n.onTop);
    }
    library.saveNotes();
    library.notify();
    return n;
  }

  return {
    colors: COLORS,
    find, create, open, update,
    close: (id) => windowFor(id)?.close(),
    remove(id) {
      windowFor(id)?.destroy();
      windows.delete(id);
      library.removeNote(id);
    },
    showAll: () => library.notes.forEach((n) => open(n.id)),
    hideAll: () => [...windows.keys()].forEach((id) => windowFor(id)?.close()),
    reopen: () => library.notes.filter((n) => n.open).forEach((n) => open(n.id)),
  };
};
