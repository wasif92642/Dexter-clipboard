// Schedules the personal daily backup and its folder / restore dialogs.
const { app, dialog, shell } = require('electron');
const path = require('path');
const { backupFile, writeBackup, isBackupDue, restoreBackup } = require('../core/backup');

module.exports = function createBackups(ctx) {
  const { library, popup } = ctx;

  const now = () => writeBackup(library, { team: ctx.team?.personalData() });

  async function ifDue() {
    if (!isBackupDue(library)) return;
    try { await now(); } catch (e) { library.updateSettings({ lastBackupError: String(e.message || e) }); }
  }

  // team PCs back up automatically, even if nobody has chosen a folder yet
  function enableAuto() {
    if (library.settings.backupDir) return;
    const dir = ctx.testMode ? path.join(library.dataDir, 'backups') : path.join(app.getPath('documents'), 'Dexter Backups');
    library.updateSettings({ backupDir: dir, lastBackupAt: 0 });
    ifDue();
  }

  async function pickFolder() {
    const r = await popup.withDialog(() => dialog.showOpenDialog(popup.window, {
      title: 'Choose a folder for the daily backup',
      defaultPath: library.settings.backupDir || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    }));
    if (r.canceled || !r.filePaths[0]) return null;
    library.updateSettings({ backupDir: r.filePaths[0], lastBackupAt: 0 });
    await ifDue();
    return r.filePaths[0];
  }

  async function restoreFromDialog() {
    const r = await popup.withDialog(() => dialog.showOpenDialog(popup.window, {
      title: 'Restore from backup',
      defaultPath: backupFile(library) || app.getPath('documents'),
      filters: [{ name: 'Dexter Clipboard backup', extensions: ['json'] }],
      properties: ['openFile'],
    }));
    if (r.canceled || !r.filePaths[0]) return null;
    try { return { ok: true, ...restoreBackup(library, r.filePaths[0]) }; } catch (e) { return { ok: false, error: String(e.message || e) }; }
  }

  return {
    now, ifDue, enableAuto, pickFolder, restoreFromDialog,
    restore: (file) => restoreBackup(library, file),
    openFolder: () => { if (library.settings.backupDir) shell.openPath(library.settings.backupDir); },
    start() {
      setTimeout(ifDue, 15_000);
      setInterval(ifDue, 30 * 60_000);
    },
  };
};
