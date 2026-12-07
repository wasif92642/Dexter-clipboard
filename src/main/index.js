// App entry point: creates the feature modules and handles app lifecycle.
// Each module receives `ctx` and reaches the others through it. See docs/ARCHITECTURE.md.
const { app, Menu } = require('electron');

// Separate data folder (used for testing next to an installed copy)
if (process.env.DEXTER_DATA_DIR) app.setPath('userData', process.env.DEXTER_DATA_DIR);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}
app.setAppUserModelId('com.dextor.clipboard');
// screen sharing connects PCs by their office-network addresses (no outside name service)
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

const { createLibrary } = require('../core/library');
const { createHelper } = require('../platform');
const { applyAutostart } = require('../platform/autostart');
const { initTeam } = require('../team');
const createClipboard = require('./clipboard');
const createPopup = require('./popup');
const createNotes = require('./notes');
const createBackups = require('./backup');
const createShortcuts = require('./shortcuts');
const createTray = require('./tray');
const createNotifier = require('./notifier');
const createRemote = require('./remote');
const createFiles = require('./files');
const registerIpc = require('./ipc');

const ctx = { testMode: !!process.env.DEXTER_TEST };
ctx.library = createLibrary(app.getPath('userData'));
ctx.helper = createHelper({ dataDir: ctx.library.dataDir, testMode: ctx.testMode });

// Command-line switches, e.g. from a desktop shortcut:
//   --show=all|pinned|notes|tasks|tools|settings|team|files   --paste-pin=1..9   --new-note
//   --backup-now   --restore=<file>
function handleArgs(argv, fromSecondInstance) {
  const arg = (name) => {
    const found = argv.find((x) => x.startsWith(`--${name}`));
    return found === undefined ? undefined : (found.split('=').slice(1).join('=') || true);
  };
  let acted = false;
  const pin = Number(arg('paste-pin'));
  if (pin >= 1 && pin <= 9) { ctx.clipboard.pastePinned(pin); acted = true; }
  if (arg('new-note')) { ctx.notes.create(); acted = true; }
  if (arg('backup-now')) { ctx.backups.now().catch((e) => console.error('backup failed', e)); acted = true; }
  const restore = arg('restore');
  if (typeof restore === 'string') {
    try { console.log('restore:', JSON.stringify(ctx.backups.restore(restore))); } catch (e) { console.error('restore failed', e.message); }
    acted = true;
  }
  const show = arg('show');
  if (show === 'team' || show === 'files') { ctx.team.openWindow(show === 'files' ? 'files' : ''); acted = true; }
  else if (show) { ctx.popup.show(typeof show === 'string' ? show : 'all'); acted = true; }
  if (!acted && fromSecondInstance) ctx.popup.show('all');
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  ctx.popup = createPopup(ctx);
  ctx.clipboard = createClipboard(ctx);
  ctx.notes = createNotes(ctx);
  ctx.backups = createBackups(ctx);
  ctx.shortcuts = createShortcuts(ctx);
  ctx.tray = createTray(ctx);
  ctx.library.onChange(() => { ctx.popup.pushState(); ctx.tray.refresh(); ctx.files?.refresh(); });

  ctx.popup.applyTheme();
  ctx.helper.start();
  ctx.popup.create();
  ctx.notifier = createNotifier(ctx);
  ctx.team = initTeam({
    dataDir: ctx.library.dataDir,
    getBackupDir: () => ctx.library.settings.backupDir,
    onConfigured: ctx.backups.enableAuto,
    notify: ctx.notifier.message,
    showTasks: () => ctx.popup.show('tasks'),
  });
  registerIpc(ctx);
  ctx.team.start();
  ctx.remote = createRemote(ctx);
  ctx.remote.start(); // the tray, created below, shows whether anytime access is on
  ctx.files = createFiles(ctx);
  ctx.files.start();
  ctx.popup.pushState(); // Settings shows the receive folder
  ctx.tray.create();
  applyAutostart(app, ctx.library.settings.launchAtStartup);
  ctx.shortcuts.register().then((failed) => {
    if (failed.length) console.warn('Could not register shortcuts:', failed.join(', '));
  });
  if (!ctx.testMode) ctx.clipboard.start(); // tests never read your clipboard
  ctx.notes.reopen();
  ctx.backups.start();

  app.on('second-instance', (_e, argv) => handleArgs(argv, true));
  ctx.popup.window.webContents.once('did-finish-load', () => handleArgs(process.argv, false));
  if (!process.argv.includes('--hidden') && !ctx.testMode) ctx.tray.welcome();
});

app.on('window-all-closed', (e) => e.preventDefault()); // keep running in the tray
app.on('before-quit', () => { app.isQuitting = true; });
app.on('will-quit', () => {
  ctx.shortcuts?.unregister();
  try { ctx.library.flush(); } catch (e) { console.error('save on quit failed', e.message); }
  ctx.helper.stop();
  ctx.remote?.stop();
  ctx.files?.stop();
  ctx.team?.stop();
});
