// Global keyboard shortcuts.
const { app, globalShortcut } = require('electron');
const { isGnome, syncGnomeShortcuts } = require('../platform/gnome-shortcuts');

module.exports = function createShortcuts(ctx) {
  let gnomeQueue = Promise.resolve();

  // returns the shortcuts that another app already owns
  async function register() {
    const { settings } = ctx.library;
    globalShortcut.unregisterAll();
    const failed = [];
    if (ctx.testMode) return failed; // never grab system-wide keys while testing

    if (process.platform === 'linux' && app.isPackaged && isGnome()) {
      try {
        gnomeQueue = gnomeQueue.catch(() => {}).then(() => syncGnomeShortcuts(settings));
        console.log(`registered ${await gnomeQueue} GNOME keyboard shortcuts`);
        return failed;
      } catch (e) {
        console.error('GNOME shortcuts failed, using built-in ones:', e.message);
      }
    }

    const add = (accelerator, action) => {
      if (!accelerator) return;
      try { if (!globalShortcut.register(accelerator, action)) failed.push(accelerator); } catch { failed.push(accelerator); }
    };
    add(settings.shortcutHistory, () => ctx.popup.show('all'));
    add(settings.shortcutPinned, () => ctx.popup.show('pinned'));
    add(settings.shortcutTasks, () => ctx.popup.show('tasks'));
    add(settings.shortcutTools, () => ctx.popup.show('tools'));
    add(settings.shortcutNote, () => ctx.notes.create());
    add(settings.shortcutFiles, () => ctx.team.openWindow('files'));
    if (settings.quickPastePinned) {
      for (let n = 1; n <= 9; n++) add(`CommandOrControl+Alt+${n}`, () => ctx.clipboard.pastePinned(n));
    }
    return failed;
  }

  return { register, unregister: () => globalShortcut.unregisterAll() };
};
