// The popup window (History, Pinned, Notes, Tasks, Tools, Settings).
const { app, BrowserWindow, dialog, nativeTheme, screen } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { backupFile } = require('../core/backup');
const { APP_ICON } = require('./assets');

const background = () => (nativeTheme.shouldUseDarkColors ? '#1b1d23' : '#f6f7f9');

module.exports = function createPopup(ctx) {
  const { library } = ctx;
  let win = null;
  let dialogOpen = false; // keep the popup while one of its dialogs has focus

  function create() {
    win = new BrowserWindow({
      width: 500, height: 640, minWidth: 430, minHeight: 440,
      show: false, frame: false, resizable: true, alwaysOnTop: true,
      icon: APP_ICON, title: 'Dexter Clipboard', // shows on the taskbar while open
      backgroundColor: background(),
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    win.on('blur', () => { if (!ctx.testMode && !dialogOpen && !win.webContents.isDevToolsOpened()) win.hide(); });
    win.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); win.hide(); } });
  }

  function applyTheme() {
    nativeTheme.themeSource = library.settings.theme || 'light';
    win?.setBackgroundColor(background());
  }
  nativeTheme.on('updated', () => win?.setBackgroundColor(background()));

  const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

  function state() {
    return {
      settings: library.settings,
      backupFile: backupFile(library),
      filesFolder: ctx.files?.folder() || '',
      noteColors: ctx.notes.colors,
      notes: library.notes,
      items: library.items.map((i) => ({
        ...i,
        imgUrl: i.type === 'image' ? pathToFileURL(library.imagePath(i.img)).href : undefined,
      })),
    };
  }

  // open near the mouse pointer on the requested tab
  async function show(tab = 'all') {
    if (win.isVisible()) {
      send('open-tab', tab);
      win.focus();
      return;
    }
    await ctx.helper.send('save', 250); // remember the app we came from
    const cursor = screen.getCursorScreenPoint();
    const { workArea } = screen.getDisplayNearestPoint(cursor);
    const [w, h] = win.getSize();
    const clamp = (v, min, max) => Math.round(Math.min(Math.max(v, min), max));
    win.setPosition(
      clamp(cursor.x - 20, workArea.x, workArea.x + workArea.width - w),
      clamp(cursor.y - 20, workArea.y, workArea.y + workArea.height - h),
    );
    send('open-tab', tab);
    win.show();
    win.focus();
  }

  async function withDialog(fn) {
    dialogOpen = true;
    try { return await fn(); } finally { dialogOpen = false; }
  }

  function confirm(parent, message, detail, okLabel = 'Delete') {
    return withDialog(async () => {
      const { response } = await dialog.showMessageBox(parent, {
        type: 'question', buttons: [okLabel, 'Cancel'], defaultId: 1, cancelId: 1, message, detail, noLink: true,
      });
      return response === 0;
    });
  }

  return {
    create, show, send, state, applyTheme, withDialog, confirm,
    hide: () => win.hide(),
    pushState: () => send('state', state()),
    get window() { return win; },
  };
};
