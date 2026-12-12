// Screen sharing on this PC. Consent rule: this PC shows its screen only after the
// person here allows it: by answering a request, by starting a share, or by switching
// on anytime access with their password. The red bar is always shown while sharing.
const { BrowserWindow, ipcMain, screen, session, desktopCapturer, globalShortcut } = require('electron');
const path = require('path');
const { createInjector, controlProblem } = require('../platform/input');
const { parseInput } = require('../core/remote-input');
const { createAnytimeAccess } = require('../core/anytime-access');
const { APP_ICON } = require('./assets');

const STOP_KEYS = 'CommandOrControl+Alt+X';
const PARTITION = 'dexter-remote';

module.exports = function createRemote(ctx) {
  const { library, notifier } = ctx;
  let current = null;        // the running session
  const waiting = new Map(); // requests started here, not yet answered
  let people = [];
  let sendQueue = Promise.resolve();

  const problem = controlProblem();
  const controllable = !problem;
  const access = createAnytimeAccess(library.dataDir);
  const myId = () => ctx.team.session().data?.me.id;
  const anytime = () => access.for(myId()); // null when off
  const allowRequests = () => library.settings.remoteRequests !== false;
  // test mode pretends to have two monitors, so switching can be checked
  const displays = () => {
    if (ctx.testMode) return [screen.getPrimaryDisplay(), screen.getPrimaryDisplay()];
    if (process.env.XDG_SESSION_TYPE === 'wayland') return [screen.getPrimaryDisplay()]; // the desktop's own picker decides
    const primary = screen.getPrimaryDisplay().id;
    return [...screen.getAllDisplays()].sort((a, b) => (b.id === primary) - (a.id === primary) || a.bounds.x - b.bounds.x);
  };
  const state = () => ({
    people,
    canControl: controllable,
    controlProblem: problem,
    anytime: anytime(),
    allowRequests: allowRequests(),
    waiting: waiting.size > 0,
    active: current ? { role: current.role, peer: current.peer } : null,
  });
  const push = () => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('remote-state', state()); };

  // the monitor being shared, and the area covering all monitors, in real pixels
  function sharedScreen() {
    const rect = (d) => (screen.dipToScreenRect ? screen.dipToScreenRect(null, d.bounds) : d.bounds);
    const index = current?.monitor || 0;
    const all = screen.getAllDisplays().map(rect);
    const x = Math.min(...all.map((r) => r.x));
    const y = Math.min(...all.map((r) => r.y));
    const desktop = { x, y, width: Math.max(...all.map((r) => r.x + r.width)) - x, height: Math.max(...all.map((r) => r.y + r.height)) - y };
    const { x: sx, y: sy, width, height } = rect(displays()[index] || displays()[0]);
    return { index, x: sx, y: sy, width, height, desktop };
  }

  // asks the sharing bar to (re)start capture; counts as a click, which browsers require
  const capture = () => current.win.webContents.executeJavaScript('startCapture()', true)
    .catch((e) => finish(true, 'Screen capture failed: ' + e.message));

  // ---------- one session ----------
  function begin({ id, role, peer, control, unattended }) {
    const sharer = role === 'sharer';
    const area = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow(sharer ? {
      // the "you are sharing" bar: it also does the capturing, so closing it stops everything
      width: 620, height: 64, x: Math.round(area.x + (area.width - 620) / 2), y: area.y + 6,
      frame: false, resizable: false, minimizable: false, maximizable: false, alwaysOnTop: true, show: false,
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), partition: PARTITION, contextIsolation: true, backgroundThrottling: false },
    } : {
      width: 1100, height: 720, title: `${peer}'s screen`, icon: APP_ICON, autoHideMenuBar: true, show: false,
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, backgroundThrottling: false },
    });
    if (sharer) win.setAlwaysOnTop(true, 'screen-saver');
    current = { id, role, peer, control: !!control, unattended: !!unattended, monitor: 0, win, ready: false, inbox: [], injector: null };
    if (sharer && current.control) {
      current.injector = createInjector({ dataDir: library.dataDir, testMode: ctx.testMode, getScreen: sharedScreen });
    }
    if (sharer && !ctx.testMode) globalShortcut.register(STOP_KEYS, () => finish(true));
    win.once('ready-to-show', () => (sharer ? win.showInactive() : win.show()));
    win.on('closed', () => { if (current?.win === win) finish(true); });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'remote.html'));
    push();
  }

  function finish(tellHub, why) {
    const s = current;
    if (!s) return;
    current = null;
    s.injector?.stop();
    if (s.role === 'sharer' && !ctx.testMode) globalShortcut.unregister(STOP_KEYS);
    if (tellHub) ctx.team.remote({ op: 'end', sessionId: s.id }).catch(() => {});
    if (!s.win.isDestroyed()) s.win.destroy();
    notifier.message(s.role === 'sharer' ? 'Screen sharing stopped' : 'Disconnected', why || `Session with ${s.peer} ended.`);
    push();
  }

  // ---------- messages from the hub ----------
  // anytime access is on: accept without asking, but never quietly
  async function acceptAnytime(message, grant) {
    const control = !!(message.control && grant.control && controllable);
    const reply = await ctx.team.remote({ op: 'answer', sessionId: message.sessionId, accept: !current, control, unattended: true });
    if (!reply || current) return;
    if (!anytime()) { await ctx.team.remote({ op: 'end', sessionId: message.sessionId }); return; } // switched off meanwhile
    begin({ id: message.sessionId, role: 'sharer', peer: message.from, control: control && reply.control, unattended: true });
    notifier.show({ title: `${message.from} connected to this PC`, body: 'Anytime access is on. Use the red bar to stop.', timeout: 15_000 });
  }

  async function ask(message) {
    const sharing = message.type === 'request'; // otherwise someone offers to show me theirs
    const control = sharing && message.control && controllable;
    const monitors = displays().length;
    const answer = await notifier.show({
      key: message.sessionId,
      timeout: 55_000,
      title: sharing ? `${message.from} asks to see your screen` : `${message.from} wants to share their screen`,
      body: sharing
        ? (control ? 'Allow only if you expect this. "Allow control" lets them use your mouse and keyboard.' : 'Allow only if you expect this.')
          + (monitors > 1 ? ` They can switch between your ${monitors} monitors.` : '')
          + (message.control && !controllable ? ` Control was asked for, but is not possible here. ${problem}` : '')
        : (message.control ? 'They also allow you to control their mouse and keyboard.' : 'View only.'),
      actions: sharing
        ? [{ id: 'no', label: 'Decline' }, { id: 'view', label: 'Allow viewing', primary: true }, ...(control ? [{ id: 'control', label: 'Allow control' }] : [])]
        : [{ id: 'no', label: 'Decline' }, { id: 'view', label: 'View screen', primary: true }],
    });
    const accept = (answer === 'view' || answer === 'control') && !current;
    const allowed = sharing ? answer === 'control' && control : !!message.control;
    try {
      const reply = await ctx.team.remote({ op: 'answer', sessionId: message.sessionId, accept, control: allowed });
      if (accept && reply && !current) {
        begin({ id: message.sessionId, role: sharing ? 'sharer' : 'viewer', peer: message.from, control: allowed && reply.control });
      }
    } catch (e) {
      if (accept) notifier.message('Screen sharing', e.message);
    }
  }

  function receive(m) {
    // anytime access applies inside the office only; from outside you are always asked
    if (m.type === 'request' && anytime() && !m.outside) {
      acceptAnytime(m, anytime()).catch((e) => console.error('anytime access failed', e.message));
    } else if (m.type === 'request' || m.type === 'share-offer') {
      if (m.type === 'request' && !allowRequests() && !anytime()) return;
      ask(m);
    } else if (m.type === 'accepted') {
      const mine = waiting.get(m.sessionId); // only sessions started from this PC
      waiting.delete(m.sessionId);
      if (!mine || current) { ctx.team.remote({ op: 'end', sessionId: m.sessionId }).catch(() => {}); return; }
      begin({ id: m.sessionId, role: mine.role, peer: m.from, control: mine.role === 'sharer' ? mine.control : m.control });
    } else if (m.type === 'signal' && current?.id === m.sessionId) {
      if (current.ready) current.win.webContents.send('remote-signal', m.data);
      else current.inbox.push(m.data);
    } else if (m.type === 'ended') {
      notifier.dismiss(m.sessionId);
      if (waiting.delete(m.sessionId)) notifier.message('Screen sharing', `Your request was ${m.reason}.`);
      if (current?.id === m.sessionId) finish(false, `The session was ${m.reason}.`);
      push();
    }
  }

  async function tick() {
    const team = ctx.team.session();
    if (!team.signedIn) {
      if (current) finish(false, 'You signed out of the team.');
      waiting.clear();
      if (access.isOn) setAnytime(false); // signing out ends it
      if (people.length) { people = []; push(); }
      return;
    }
    const busy = !!current || waiting.size > 0;
    const reply = await ctx.team.remote({ op: 'poll', available: busy || allowRequests() || !!anytime(), unattended: !!anytime(), controllable });
    if (!reply) return;
    if (JSON.stringify(reply.people) !== JSON.stringify(people)) { people = reply.people; push(); }
    reply.messages.forEach(receive);
  }

  async function loop() {
    try { await tick(); } catch (e) { console.error('screen sharing check failed', e.message); }
    const idle = ctx.team.session().via === 'relay' ? 5000 : 2500; // save the relay's data
    setTimeout(loop, current || waiting.size ? 600 : idle);
  }

  // ---------- from the windows ----------
  async function start({ to, mode, control }) {
    try {
      if (current || waiting.size) throw new Error('Finish the current session or request first.');
      const share = mode === 'share';
      if (share && control && !controllable) throw new Error('This desktop cannot be controlled remotely (Wayland). Share view only.');
      const reply = await ctx.team.remote({ op: share ? 'share' : 'request', to, control: !!control });
      if (!reply) throw new Error('The team hub is not reachable.');
      waiting.set(reply.sessionId, { role: share ? 'sharer' : 'viewer', control: !!control });
      push();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async function cancel() {
    for (const id of [...waiting.keys()]) {
      waiting.delete(id);
      await ctx.team.remote({ op: 'end', sessionId: id }).catch(() => {});
    }
    push();
  }

  // ---------- anytime access ----------
  function setAnytime(on, control) {
    if (on) access.on(myId(), control); else access.off();
    ctx.tray?.refresh();
    push();
  }

  function changeAnytime({ enable, control, password }) {
    if (!enable) { setAnytime(false); return { ok: true }; }
    // someone controlling this PC must never be able to give themselves lasting access
    if (current) return { ok: false, error: 'This cannot be switched on during a screen-sharing session.' };
    if (process.env.XDG_SESSION_TYPE === 'wayland') return { ok: false, error: 'Not possible on Wayland: the desktop always asks before the screen is shared.' };
    if (!ctx.team.session().signedIn) return { ok: false, error: 'Sign in to your team first.' };
    if (!ctx.team.checkPassword(String(password || ''))) return { ok: false, error: 'Wrong password.' };
    setAnytime(true, control && controllable);
    return { ok: true };
  }
  ipcMain.handle('remote-anytime', (_e, args) => changeAnytime(args || {}));

  // only the session's own window may use these
  const fromSession = (channel, fn) => ipcMain.handle(channel, (event, arg) => (
    current && event.sender === current.win.webContents ? fn(arg) : null));

  ipcMain.handle('remote-state', () => state());
  ipcMain.handle('remote-start', (_e, args) => start(args || {}));
  ipcMain.handle('remote-cancel', () => cancel());
  fromSession('remote-info', async () => {
    const s = current;
    return {
      role: s.role, peer: s.peer, control: s.control, unattended: s.unattended,
      monitors: s.role === 'sharer' ? displays().length : 0,
      canElevate: process.platform === 'win32',
      fake: ctx.testMode, stopKeys: 'Ctrl+Alt+X',
      iceServers: await ctx.team.iceServers(), // empty without a relay
    };
  });
  fromSession('remote-ready', () => {
    current.ready = true;
    current.inbox.splice(0).forEach((d) => current.win.webContents.send('remote-signal', d));
    if (current.role === 'sharer') capture();
  });
  fromSession('remote-monitor', (index) => {
    if (current.role !== 'sharer' || !Number.isInteger(index) || index < 0 || index >= displays().length) return false;
    current.injector?.release?.();
    current.monitor = index;
    capture();
    return true;
  });
  fromSession('remote-elevate', async () => {
    const s = current;
    if (s.role !== 'sharer' || !s.control || !s.injector) return { ok: false, error: 'Control is not allowed.' };
    try {
      await s.injector.elevate();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  fromSession('remote-send', (data) => {
    const { id } = current;
    sendQueue = sendQueue.then(() => ctx.team.remote({ op: 'signal', sessionId: id, data })).catch((e) => console.error('signal failed', e.message));
  });
  fromSession('remote-input', (message) => {
    if (current.role !== 'sharer' || !current.control || !current.injector) return;
    const e = parseInput(message);
    if (e) current.injector.inject(e);
  });
  fromSession('remote-revoke', () => {
    current.control = false;
    current.injector?.stop();
    current.injector = null;
  });
  // window full screen (not the web kind), so Esc still reaches the other PC
  fromSession('remote-fullscreen', () => {
    if (current.role !== 'viewer') return false;
    const full = !current.win.isFullScreen();
    current.win.setFullScreen(full);
    return full;
  });
  fromSession('remote-end',(why) => finish(true, typeof why === 'string' ? why : undefined));

  // screen capture is available only to the sharing bar of an accepted session
  function setupCapture() {
    session.fromPartition(PARTITION).setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        if (current?.role !== 'sharer') throw new Error('not sharing');
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const wanted = String((displays()[current.monitor] || displays()[0]).id);
        callback({ video: sources.find((s) => s.display_id === wanted) || sources[0] });
      } catch (e) {
        console.error('screen capture refused:', e.message);
        try { callback({}); } catch {} // an empty answer rejects the request
      }
    });
  }

  return {
    start() {
      setupCapture();
      loop();
      if (access.isOn) notifier.show({ title: 'Anytime access is on', body: 'Admins can connect to this PC without asking. Turn it off from the tray icon.', timeout: 12_000 });
    },
    stop: () => finish(true),
    get anytimeOn() { return access.isOn; },
    turnOffAnytime() { setAnytime(false); finish(true, 'Anytime access was turned off.'); },
  };
};
