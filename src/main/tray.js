// System tray icon and menu.
const { app, Menu, Tray, shell } = require('electron');
const { TRAY_ICON } = require('./assets');

const pretty = (accelerator) => accelerator.replace('CommandOrControl', 'Ctrl');
const short = (text) => (text.length > 40 ? text.slice(0, 40) + '…' : text).replace(/\s+/g, ' ');

module.exports = function createTray(ctx) {
  const { library } = ctx;
  let tray = null;

  function refresh() {
    if (!tray) return;
    const { settings } = library;
    const pins = library.pinned().slice(0, 9);
    const anytime = !!ctx.remote?.anytimeOn;
    tray.setToolTip(`Dexter Clipboard${settings.paused ? ' (paused)' : ''}${anytime ? ' — anytime access ON' : ''} — ${pretty(settings.shortcutHistory)}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      ...(anytime ? [
        { label: 'Anytime access is ON: turn it off', click: () => ctx.remote.turnOffAnytime() },
        { type: 'separator' },
      ] : []),
      { label: 'Show history', accelerator: settings.shortcutHistory, click: () => ctx.popup.show('all') },
      { label: 'Show pinned', accelerator: settings.shortcutPinned, click: () => ctx.popup.show('pinned') },
      {
        label: 'Copy pinned',
        enabled: pins.length > 0,
        submenu: pins.map((p, i) => ({
          label: `${i + 1}. ${p.label || (p.type === 'image' ? `[Image ${p.w}×${p.h}]` : short(p.text))}`,
          click: () => ctx.clipboard.copy(p),
        })),
      },
      { type: 'separator' },
      { label: 'My tasks', accelerator: settings.shortcutTasks, click: () => ctx.popup.show('tasks') },
      { label: 'Team board', click: () => ctx.team.openWindow() },
      { label: 'Send files', accelerator: settings.shortcutFiles, click: () => ctx.team.openWindow('files') },
      { label: 'Developer tools', accelerator: settings.shortcutTools, click: () => ctx.popup.show('tools') },
      { type: 'separator' },
      { label: 'New sticky note', accelerator: settings.shortcutNote, click: () => ctx.notes.create() },
      { label: 'Show all sticky notes', enabled: library.notes.length > 0, click: ctx.notes.showAll },
      { label: 'Hide all sticky notes', click: ctx.notes.hideAll },
      { type: 'separator' },
      { label: 'Pause capture', type: 'checkbox', checked: settings.paused, click: (m) => library.updateSettings({ paused: m.checked }) },
      { label: 'Backup now', enabled: !!settings.backupDir, click: () => ctx.backups.now().catch((e) => console.error('backup failed', e.message)) },
      { label: 'Settings', click: () => ctx.popup.show('settings') },
      { label: 'Open data folder', click: () => shell.openPath(library.dataDir) },
      { type: 'separator' },
      { label: 'Quit Dexter Clipboard', click: () => { app.isQuitting = true; app.quit(); } },
    ]));
  }

  function create() {
    tray = new Tray(TRAY_ICON);
    tray.on('click', () => ctx.popup.show('all'));
    refresh();
  }

  function welcome() {
    const { settings } = library;
    tray.displayBalloon?.({
      title: 'Dexter Clipboard is running',
      content: `Press ${pretty(settings.shortcutHistory)} for history, ${pretty(settings.shortcutTasks)} for tasks.`,
    });
  }

  return { create, refresh, welcome };
};
