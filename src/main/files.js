// File sharing on this PC: offering files, asking before anything is received,
// and showing progress. The transfer itself is in team/file-transfer.js.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serveFiles, receiveFiles, listFiles } = require('../team/file-transfer');

const ANSWER_TIME = 120_000;

const readable = (bytes) => {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes; let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
  return `${u ? n.toFixed(1) : n} ${units[u]}`;
};
const what = (t) => (t.count > 1 ? `${t.name} (${t.count} files)` : t.name);

module.exports = function createFiles(ctx) {
  const { library, notifier } = ctx;
  const transfers = new Map(); // id -> transfer, newest last
  let people = [];
  let pushTimer = null;
  const testHost = process.env.DEXTER_TEAM_HOST; // tests stay on this PC

  const defaultFolder = () => (ctx.testMode ? path.join(library.dataDir, 'received') : path.join(app.getPath('downloads'), 'Dexter Files'));
  const folder = () => library.settings.filesDir || defaultFolder();
  const addresses = () => (testHost ? [testHost] : Object.values(os.networkInterfaces()).flat()
    .filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address).slice(0, 8));

  const state = () => ({
    people,
    folder: folder(),
    transfers: [...transfers.values()].reverse().map(({ id, dir, peer, name, count, size, done, status, error }) => (
      { id, dir, peer, name, count, size, done, status, error })),
  });
  // progress arrives many times a second; windows are updated a few times a second
  function push() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('files-state', state());
    }, 200);
  }

  const finished = (t) => ['done', 'declined', 'cancelled', 'failed'].includes(t.status);
  function settle(t, status, error = '') {
    if (finished(t)) return;
    t.status = status;
    t.error = error;
    clearTimeout(t.timer);
    notifier.dismiss(t.id);
    push();
    // keep the list short
    for (const old of [...transfers.values()].filter(finished).slice(0, -20)) transfers.delete(old.id);
  }

  // ---------- sending ----------
  async function send({ to, paths }) {
    let server = null;
    try {
      const person = people.find((p) => p.id === to);
      if (!person) throw new Error('Choose a person who is online.');
      if (!Array.isArray(paths) || !paths.length) throw new Error('Nothing to send.');
      const list = await listFiles(paths);
      const key = crypto.randomBytes(32).toString('base64');
      const t = { dir: 'out', peer: person.name, name: list.name, count: list.count, size: list.size, done: 0, status: 'waiting' };
      server = await serveFiles({
        files: list.files,
        key,
        host: testHost || '0.0.0.0',
        onStart: () => { clearTimeout(t.timer); t.status = 'sending'; push(); },
        onProgress: (done) => { t.done = done; push(); },
        onDone: (e) => {
          if (e) { settle(t, 'failed', e.message); return; }
          settle(t, 'done');
          notifier.message('Files sent', `${what(t)} reached ${t.peer}.`);
        },
      });
      const reply = await ctx.team.files({ op: 'offer', to, offer: { name: list.name, count: list.count, size: list.size, key, port: server.port, hosts: addresses() } });
      if (!reply) throw new Error('The team hub is not reachable.');
      t.id = reply.transferId;
      t.stop = server.close;
      t.timer = setTimeout(() => { server.close(); settle(t, 'failed', 'No answer.'); }, ANSWER_TIME);
      transfers.set(t.id, t);
      push();
      return { ok: true };
    } catch (e) {
      server?.close();
      return { ok: false, error: e.message };
    }
  }

  // ---------- receiving ----------
  async function offered(m) {
    const t = { id: m.transferId, dir: 'in', peer: m.from, name: m.name, count: m.count, size: m.size, done: 0, status: 'asking', offer: m };
    t.timer = setTimeout(() => settle(t, 'failed', 'Not answered in time.'), ANSWER_TIME - 5000);
    transfers.set(t.id, t);
    push();
    const choice = await notifier.show({
      key: t.id,
      timeout: ANSWER_TIME - 10_000,
      title: `${t.peer} wants to send you ${t.count > 1 ? `${t.count} files` : 'a file'}`,
      body: `${t.name} · ${readable(t.size)}. Accept only if you expect it.`,
      actions: [{ id: 'no', label: 'Decline' }, { id: 'yes', label: 'Accept', primary: true }],
    });
    // closing the popup is not an answer: it can still be accepted on the Files page
    if (choice === 'yes' || choice === 'no') answer({ id: t.id, accept: choice === 'yes' });
  }

  async function answer({ id, accept }) {
    const t = transfers.get(id);
    if (!t || t.status !== 'asking') return;
    clearTimeout(t.timer);
    notifier.dismiss(id);
    if (!accept) {
      settle(t, 'declined');
      await ctx.team.files({ op: 'close', transferId: id }).catch(() => {});
      return;
    }
    const abort = new AbortController();
    t.status = 'receiving';
    t.stop = () => abort.abort();
    push();
    try {
      const { hosts, port, key, count, size } = t.offer;
      t.saved = await receiveFiles({
        hosts, port, key, expect: { count, size }, folder: folder(), signal: abort.signal,
        onProgress: (done) => { t.done = done; push(); },
      });
      settle(t, 'done');
      notifier.message(`Received from ${t.peer}`, `${what(t)}. Click to open the folder.`, () => reveal(id));
    } catch (e) {
      if (abort.signal.aborted) settle(t, 'cancelled');
      else { settle(t, 'failed', e.message); notifier.message('File transfer failed', e.message); }
    }
  }

  async function cancel(id) {
    const t = transfers.get(id);
    if (!t || finished(t)) return;
    const waiting = t.status === 'waiting';
    t.stop?.();
    settle(t, 'cancelled');
    if (waiting) await ctx.team.files({ op: 'close', transferId: id }).catch(() => {});
  }

  // only shows the folder; received files are never opened automatically
  function reveal(id) {
    const saved = transfers.get(id)?.saved?.[0];
    if (ctx.testMode) return;
    if (saved) shell.showItemInFolder(saved); else shell.openPath(folder());
  }

  // ---------- messages from the hub ----------
  function receive(m) {
    if (m.type === 'offer') {
      offered(m).catch((e) => console.error('file offer failed', e.message));
      return;
    }
    const t = transfers.get(m.transferId);
    if (m.type === 'closed' && t && (t.status === 'waiting' || t.status === 'asking')) {
      t.stop?.();
      settle(t, m.reason);
    }
  }

  async function tick() {
    if (!ctx.team.session().signedIn) {
      for (const t of transfers.values()) if (!finished(t)) { t.stop?.(); settle(t, 'cancelled'); }
      transfers.clear();
      if (people.length) { people = []; push(); }
      return;
    }
    const reply = await ctx.team.files({ op: 'poll' });
    if (!reply) return;
    if (JSON.stringify(reply.people) !== JSON.stringify(people)) { people = reply.people; push(); }
    reply.messages.forEach(receive);
  }

  async function loop() {
    try { await tick(); } catch (e) { console.error('file sharing check failed', e.message); }
    setTimeout(loop, 2500);
  }

  // Settings > Received files
  function setFolder(dir) {
    library.updateSettings({ filesDir: dir });
    ctx.popup.pushState();
    push();
  }

  async function chooseFolder() {
    const r = await ctx.popup.withDialog(() => dialog.showOpenDialog(ctx.popup.window, {
      title: 'Choose where received files are saved',
      defaultPath: folder(),
      properties: ['openDirectory', 'createDirectory'],
    }));
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      fs.accessSync(r.filePaths[0], fs.constants.W_OK);
    } catch {
      return { ok: false, error: 'Files cannot be saved in that folder.' };
    }
    setFolder(r.filePaths[0]);
    return { ok: true };
  }
  function openFolder() {
    fs.mkdirSync(folder(), { recursive: true });
    if (!ctx.testMode) shell.openPath(folder());
  }

  ipcMain.handle('files-choose-folder', () => chooseFolder());
  ipcMain.handle('files-default-folder', () => setFolder(''));
  ipcMain.handle('files-open-folder', () => openFolder());
  ipcMain.handle('files-state', () => state());
  ipcMain.handle('files-send', (_e, args) => send(args || {}));
  ipcMain.handle('files-answer', (_e, args) => answer(args || {}));
  ipcMain.handle('files-cancel', (_e, id) => cancel(id));
  ipcMain.handle('files-reveal', (_e, id) => reveal(id));
  ipcMain.handle('files-pick', async (event, kind) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: kind === 'folder' ? 'Choose folders to send' : 'Choose files to send',
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });

  return {
    start: loop,
    folder,
    refresh: push, // settings changed
    stop() { for (const t of transfers.values()) if (!finished(t)) t.stop?.(); },
  };
};
