// Everything the windows can ask the main process to do (see preload.js).
// The team workspace has its own handler in ../team/index.js.
const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron');
const { TRANSFORMS } = require('../core/transforms');
const { listTools, runTool } = require('../core/devtools');
const { applyAutostart } = require('../platform/autostart');

module.exports = function registerIpc(ctx) {
  const { library, popup, notes, backups } = ctx;
  const handle = (channel, fn) => ipcMain.handle(channel, (_event, ...args) => fn(...args));

  // ---------- history ----------
  handle('get-state', () => popup.state());
  handle('paste', (id, transform) => ctx.clipboard.paste(id, transform));
  handle('copy', (id, transform) => { const it = library.find(id); return it && ctx.clipboard.copy(it, transform); });
  handle('toggle-pin', (id) => library.togglePin(id));
  handle('pin-move', (id, dir) => library.movePin(id, dir));
  handle('delete', (id) => library.remove(id));
  handle('save-text', (data) => library.saveText(data));
  handle('clear', async () => {
    const ok = await popup.confirm(popup.window, 'Clear clipboard history?', 'All history items are deleted. Pinned items and sticky notes are kept.', 'Clear');
    if (ok) library.clearHistory();
    return ok;
  });
  handle('hide', async () => {
    popup.hide();
    await ctx.helper.send('restore'); // give focus back to the app you came from
  });
  // window.confirm() would blur and hide the popup, so dialogs go through here
  handle('confirm', (message, detail) => popup.confirm(popup.window, message, detail));

  handle('set-settings', async (patch) => {
    const previousDir = library.settings.backupDir;
    library.updateSettings(patch);
    library.trim();
    library.commit();
    popup.applyTheme();
    applyAutostart(app, library.settings.launchAtStartup);
    const failed = await ctx.shortcuts.register();
    if (library.settings.backupDir !== previousDir) backups.ifDue();
    return { failed };
  });

  handle('context-menu', (id) => {
    const it = library.find(id);
    if (!it) return;
    const isText = it.type === 'text';
    const isLink = isText && /^https?:\/\/\S+$/.test(it.text.trim());
    Menu.buildFromTemplate([
      { label: 'Paste', click: () => ctx.clipboard.paste(id) },
      { label: 'Copy only', click: () => ctx.clipboard.copy(it) },
      ...(isText ? [{
        label: 'Paste as…',
        submenu: Object.entries(TRANSFORMS).map(([key, [label]]) => ({ label, click: () => ctx.clipboard.paste(id, key) })),
      }] : []),
      { type: 'separator' },
      { label: it.pinned ? 'Unpin' : 'Pin', click: () => library.togglePin(id) },
      ...(isText ? [
        { label: 'Edit…', click: () => popup.send('edit', id) },
        { label: 'Create task from this', click: () => popup.send('new-task', it.text) },
        { label: 'Send to sticky note', click: () => notes.create(it.text) },
        { label: 'Open in developer tools', click: () => popup.send('open-tool', it.text) },
      ] : [{ label: 'Open image', click: () => shell.openPath(library.imagePath(it.img)) }]),
      ...(isLink ? [{ label: 'Open link in browser', click: () => shell.openExternal(it.text.trim()) }] : []),
      { type: 'separator' },
      { label: 'Delete', click: () => library.remove(id) },
    ]).popup({ window: popup.window });
  });

  // ---------- developer tools ----------
  handle('tools-list', () => listTools());
  handle('tool-run', (id, input) => runTool(id, input));
  handle('use-text', (text, pasteIt) => ctx.clipboard.useText(text, pasteIt));

  // ---------- team ----------
  handle('team-open', () => { popup.hide(); ctx.team.openWindow(); });

  // ---------- sticky notes ----------
  handle('note-new', (text) => notes.create(text || ''));
  handle('note-open', (id) => notes.open(id));
  handle('note-get', (id) => ({ note: notes.find(id), colors: notes.colors }));
  handle('note-update', (id, patch) => notes.update(id, patch));
  handle('note-close', (id) => notes.close(id));
  ipcMain.handle('note-delete', async (event, id) => {
    const n = notes.find(id);
    if (!n) return false;
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (n.text.trim() && !(await popup.confirm(parent, 'Delete this sticky note?', n.text.slice(0, 120)))) return false;
    notes.remove(id);
    return true;
  });

  // ---------- backup ----------
  handle('backup-pick-dir', () => backups.pickFolder());
  handle('backup-now', async () => {
    try { return { ok: true, file: await backups.now() }; } catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
  handle('backup-open-folder', () => backups.openFolder());
  handle('backup-restore', () => backups.restoreFromDialog());
};
