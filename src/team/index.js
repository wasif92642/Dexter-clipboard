// Connects the team features to the Electron app: window, IPC, sync timer, backups.
const { BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { createStore } = require('./store');
const { createClient } = require('./client');
const net = require('./network');
const relayNet = require('./relay');
const { writeJson } = require('./files');

const KEEP_BACKUPS = 30;
const day = () => new Date().toLocaleDateString('en-CA');

function initTeam({ dataDir, getBackupDir, onConfigured, notify = () => {}, showTasks = () => {} }) {
  // test overrides keep automated tests on this PC only
  const host = process.env.DEXTER_TEAM_HOST || '0.0.0.0';
  const port = Number(process.env.DEXTER_TEAM_PORT) || net.DEFAULT_PORT;
  const udpPort = Number(process.env.DEXTER_TEAM_UDP) || net.DEFAULT_UDP;
  const discovery = { udpPort, ...(process.env.DEXTER_TEAM_HOST ? { targets: [host] } : {}) };

  let win = null;
  let server = null;
  let serverError = '';
  let store = null;
  let client = null;
  let loadError = '';
  let timer = null;

  let hubLink = null;   // the hub's connection to the relay
  let hubLinkFor = '';
  const state = () => (client
    ? { ...client.state(), serverError, loadError, lastTeamBackup: latestBackup(), relayStatus: hubLink?.status || '', ...(isHost() ? { relay: store.relay() } : {}) }
    : { loadError });
  // every window gets updates: the board and the popup's Tasks tab
  const push = () => {
    const next = state();
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('team-state', next);
  };

  const assigned = (tasks) => notify(
    tasks.length === 1 ? 'New task assigned to you' : `${tasks.length} new tasks assigned to you`,
    tasks.slice(0, 3).map((t) => t.title).join('\n'),
    showTasks,
  );
  // many changes at once (after being offline) become one summary
  const news = (list) => {
    if (list.length <= 3) list.forEach((n) => notify(n.title, n.body, showTasks));
    else notify(`${list.length} team updates`, list.slice(0, 3).map((n) => n.body).join('\n'), showTasks);
  };

  try {
    store = createStore(path.join(dataDir, 'team-server.json'));
    client = createClient({ file: path.join(dataDir, 'team-client.json'), store, discovery, onChange: push, onAssigned: assigned, onNews: news });
  } catch (e) {
    loadError = 'The team data file is damaged: ' + e.message;
    console.error(loadError);
  }

  async function startHub() {
    if (server || !store || !store.exists()) return;
    try {
      server = await net.startServer({ store, host, port, udpPort });
      serverError = '';
    } catch (e) {
      // clients find the hub by broadcast, so any free port will do
      try { server = await net.startServer({ store, host, port: 0, udpPort }); serverError = ''; } catch (e2) { serverError = e2.message; }
    }
    push();
  }

  const isHost = () => !!client && client.state().mode === 'host';

  // keep the hub reachable through the relay the admin chose (restarted when it changes)
  function connectRelay(again = false) {
    const wanted = server && isHost() ? store.relay() : '';
    if (wanted === hubLinkFor && !again) return;
    hubLink?.stop();
    hubLink = null;
    hubLinkFor = wanted;
    const link = relayNet.parseLink(wanted);
    if (link) hubLink = relayNet.connectHub({ link, store, answer: (text) => net.answerRequest(store, text, { outside: true }), onStatus: () => push() });
  }

  // how screen-sharing video gets through when the two PCs are not on one network
  let ice = { servers: [], until: 0, link: '' };
  async function iceServers() {
    const text = (isHost() ? store.relay() : client?.state().relay) || '';
    const link = relayNet.parseLink(text);
    if (!link) return [];
    if (ice.link === text && Date.now() < ice.until) return ice.servers;
    try {
      const { iceServers: servers } = await relayNet.call(link, '/turn', { timeout: 4000 });
      ice = { servers, until: Date.now() + 3600_000, link: text };
      return servers;
    } catch { return []; } // no internet: the office network still works
  }

  // ---------- complete team backup (hub only) ----------
  const backupFolder = () => path.join(getBackupDir(), 'Team');
  function backupFiles() {
    try { return fs.readdirSync(backupFolder()).filter((n) => /^TeamBackup-\d{4}-\d\d-\d\d\.json$/.test(n)).sort(); } catch { return []; }
  }
  const latestBackup = () => (client && client.state().mode === 'host' && getBackupDir() ? backupFiles().pop() || '' : '');

  function teamBackup(name = `TeamBackup-${day()}.json`) {
    if (!store || !store.exists() || !getBackupDir()) return '';
    fs.mkdirSync(backupFolder(), { recursive: true });
    const file = path.join(backupFolder(), name);
    writeJson(file, { app: 'Dexter Team', createdAt: new Date().toISOString(), data: store.exportData() });
    for (const old of backupFiles().slice(0, -KEEP_BACKUPS)) fs.rmSync(path.join(backupFolder(), old), { force: true });
    return file;
  }

  async function restoreTeam() {
    const r = await dialog.showOpenDialog(win, {
      title: 'Restore team backup', defaultPath: getBackupDir() ? backupFolder() : undefined,
      filters: [{ name: 'Team backup', extensions: ['json'] }], properties: ['openFile'],
    });
    if (r.canceled) return false;
    const backup = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (backup.app !== 'Dexter Team') throw new Error('This is not a team backup file.');
    if (store.exists()) {
      const ok = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Replace team data', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        message: 'Replace all current team data?', detail: `Accounts, projects and tasks go back to the backup of ${backup.createdAt}.`,
      });
      if (ok.response !== 0) return false;
      teamBackup(`BeforeRestore-${Date.now()}.json`); // never overwritten by the daily backup
    }
    store.importData(backup.data);
    client.leave();
    client.useHost();
    onConfigured();
    await startHub();
    connectRelay();
    return true;
  }

  // ---------- commands from the team window ----------
  const commands = {
    state: () => {},
    async createTeam(a) {
      store.createTeam(a);
      client.useHost();
      onConfigured();
      await startHub();
      await client.login(a.username, a.password);
      teamBackup();
    },
    async join(a) { await client.join(a.code, a.relay); onConfigured(); },
    setRelay(a) {
      if (!isHost() || client.state().data?.me.role !== 'admin') throw new Error('Only the admin, on the hub PC, can change this.');
      const link = String(a.link || '').trim();
      if (link && !relayNet.parseLink(link)) throw new Error('That is not a relay link. Copy the whole line the installer printed.');
      store.setRelay(link);
      connectRelay();
      client.sync().catch((e) => console.error('sync failed', e.message));
    },
    async setTeamName(a) {
      if (!isHost() || client.state().data?.me.role !== 'admin') throw new Error('Only the admin, on the hub PC, can change this.');
      store.setTeamName(a.teamName);
      await client.sync();
    },
    reconnectRelay() {
      if (!isHost() || client.state().data?.me.role !== 'admin') throw new Error('Only the admin, on the hub PC, can do this.');
      connectRelay(true);
    },
    login: (a) => client.login(a.username, a.password),
    logout: () => client.logout(),
    // don't wait for the network: the change is already saved locally and will be sent
    queue: (a) => { client.queue(a.type, a.id, a.data).catch((e) => console.error('sync failed', e.message)); },
    sync: () => client.sync(),
    saveUser: async (a) => { await client.accountAction('saveUser', a); },
    changePassword: async (a) => { await client.accountAction('changePassword', a); },
    clearProblem: () => client.clearProblem(),
    backupTeam: () => { if (!teamBackup()) throw new Error('Choose a backup folder in the clipboard settings first.'); },
    restoreTeam: () => restoreTeam(),
    async leave() {
      if (client.state().mode === 'host') throw new Error('The hub PC cannot leave its own team.');
      const unsent = client.unsent();
      const ok = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Leave team', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        message: 'Remove this PC from the team?',
        detail: unsent ? `${unsent} change(s) have not reached the hub and will be lost.` : 'Local copies of team tasks are removed.',
      });
      if (ok.response === 0) client.leave();
    },
  };

  ipcMain.handle('team', async (_e, cmd, args) => {
    try {
      if (!client) throw new Error(loadError);
      if (!Object.hasOwn(commands, cmd)) throw new Error('Unknown command');
      await commands[cmd](args || {});
      return { ok: true, state: state() };
    } catch (e) {
      return { ok: false, error: e.message, state: state() };
    }
  });

  // page: 'files' opens straight on that page
  function openWindow(page = '') {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show(); win.focus();
      if (page) win.webContents.send('open-page', page);
      if (client) client.sync();
      return;
    }
    win = new BrowserWindow({
      width: 1100, height: 720, minWidth: 760, minHeight: 520, title: 'Dexter Team Workspace', autoHideMenuBar: true,
      icon: path.join(__dirname, '..', 'assets', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'team.html'), page ? { hash: page } : undefined);
    win.on('closed', () => { win = null; });
    if (client) client.sync();
  }

  function dailyBackup() {
    try {
      if (client && client.state().mode === 'host') teamBackup(); // today's file is refreshed through the day
    } catch (e) { console.error('team backup failed', e.message); }
  }

  async function start() {
    if (!client) return;
    if (client.state().mode === 'host') await startHub();
    connectRelay();
    if (client.state().mode) onConfigured();
    let ticks = 0;
    timer = setInterval(() => {
      // through the relay, sync less often to save the server's data allowance
      if (client.state().via === 'relay' && ++ticks % 4) return;
      client.sync().catch((e) => console.error('sync failed', e.message));
    }, 8000);
    setInterval(dailyBackup, 30 * 60_000);
    client.sync();
    dailyBackup();
  }

  return {
    openWindow,
    start,
    stop() { clearInterval(timer); dailyBackup(); hubLink?.stop(); if (server) server.close(); },
    iceServers,
    // the signed-in person's own work, added to this PC's daily backup (no passwords or tokens)
    personalData() {
      const s = client && client.state();
      if (!s || !s.data) return undefined;
      const mine = s.data.tasks.filter((t) => t.assigneeId === s.data.me.id);
      return { teamName: s.teamName, user: s.data.me.username, projects: s.data.projects, tasks: mine };
    },
    configured: () => !!(client && client.state().mode),
    // used by screen sharing (main/remote.js)
    session: () => (client ? client.state() : {}),
    remote: (payload) => (client ? client.remote(payload) : Promise.resolve(null)),
    checkPassword: (password) => !!client && client.checkPassword(password),
    // used by file sharing (main/files.js)
    files: (payload) => (client ? client.files(payload) : Promise.resolve(null)),
  };
}

module.exports = { initTeam };
