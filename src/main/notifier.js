// Popup notifications in the bottom-right corner, the same on Windows and Linux,
// with optional buttons. They never take keyboard focus.
const { BrowserWindow, ipcMain, screen, Notification } = require('electron');
const path = require('path');

const WIDTH = 360;
const MAX_OPEN = 4;

module.exports = function createNotifier(ctx) {
  const open = []; // oldest first
  const wayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland';

  function layout() {
    const area = screen.getPrimaryDisplay().workArea;
    let bottom = area.y + area.height - 10;
    for (const n of [...open].reverse()) {
      const [, height] = n.win.getSize();
      bottom -= height;
      n.win.setPosition(area.x + area.width - WIDTH - 10, Math.max(area.y, bottom));
      bottom -= 8;
    }
  }

  /**
   * show({ title, body, actions: [{ id, label, primary }], timeout, onClick })
   * Resolves with the chosen action id, 'open' (clicked the text), 'close' or 'timeout'.
   */
  function show({ title, body = '', actions = [], timeout = 8000, key }) {
    let finish;
    const result = new Promise((resolve) => { finish = resolve; });
    const height = actions.length ? 156 : 108;
    const win = new BrowserWindow({
      width: WIDTH, height, show: false, frame: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
      focusable: process.platform === 'linux', // Windows delivers clicks without taking focus
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    const entry = { win, key, done: false, data: { title, body, actions } };
    entry.close = (answer) => {
      if (entry.done) return;
      entry.done = true;
      clearTimeout(entry.timer);
      const at = open.indexOf(entry);
      if (at >= 0) open.splice(at, 1);
      if (!win.isDestroyed()) win.destroy();
      layout();
      finish(answer);
    };
    entry.timer = setTimeout(() => entry.close('timeout'), timeout);
    win.on('closed', () => entry.close('close'));
    open.push(entry);
    // plain messages make room for newer ones; questions stay until answered
    const plain = open.filter((n) => !n.data.actions.length);
    if (open.length > MAX_OPEN && plain.length) plain[0].close('timeout');
    win.once('ready-to-show', () => { if (!entry.done) { layout(); win.showInactive(); } });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'toast.html'));

    // Wayland does not let apps place windows, so also use the desktop's own notification
    if (wayland && Notification.isSupported()) new Notification({ title, body }).show();
    return result;
  }

  const of = (event) => open.find((n) => n.win.webContents === event.sender);
  ipcMain.handle('toast-get', (event) => of(event)?.data);
  ipcMain.handle('toast-answer', (event, answer) => {
    const n = of(event);
    if (!n) return;
    const allowed = ['open', 'close', ...n.data.actions.map((a) => a.id)];
    if (allowed.includes(answer)) n.close(answer);
  });

  // a simple message; clicking it runs onOpen
  function message(title, body, onOpen) {
    if (ctx.library && ctx.library.settings.notifications === false) return;
    show({ title, body }).then((answer) => { if (answer === 'open' && onOpen) onOpen(); });
  }

  return {
    show,
    message,
    dismiss: (key) => open.filter((n) => n.key === key).forEach((n) => n.close('close')),
    closeAll: () => [...open].forEach((n) => n.close('close')),
  };
};
