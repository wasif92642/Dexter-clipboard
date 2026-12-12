// Starts an input injector for one screen-sharing session with control allowed.
const { spawn, execFile, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { windowsCommand, xdotoolArgs, onDesktop } = require('../core/remote-input');

const SCRIPT = path.join(__dirname, 'input-helper.ps1');

// why this PC cannot be controlled, or '' when it can. Wayland does not let one app control others.
function controlProblem() {
  if (process.platform === 'win32') return '';
  if (process.platform !== 'linux') return 'Control works on Windows and Linux only.';
  if (process.env.XDG_SESSION_TYPE === 'wayland') return 'This PC uses a Wayland session, which does not allow remote control. At the login screen choose "Ubuntu on Xorg" (offered on Ubuntu 24.04 and older).';
  try { execFileSync('which', ['xdotool'], { stdio: 'ignore' }); return ''; } catch { return 'Install xdotool to allow remote control: sudo apt install xdotool'; }
}
const canControl = () => !controlProblem();

// releases anything the viewer left pressed, so no key stays stuck
function trackPressed(send) {
  const pressed = new Map();
  return {
    inject(e) {
      if (e.type === 'down' || e.type === 'keydown') pressed.set(e.code || 'b' + e.button, e);
      if (e.type === 'up' || e.type === 'keyup') pressed.delete(e.code || 'b' + e.button);
      send(e);
    },
    release() {
      for (const e of pressed.values()) send({ ...e, type: e.type === 'down' ? 'up' : 'keyup' });
      pressed.clear();
    },
  };
}

// A second helper with administrator rights, so programs running as administrator can be
// controlled too. Windows shows its permission prompt on this PC and the person here must
// approve it. The script travels inside the command (no file that could be swapped), and
// commands go over a private pipe that the helper checks belongs to this process.
// `elevate: false` runs the same path without rights, for tests.
function startAdminHelper({ elevate = true } = {}) {
  return new Promise((resolve, reject) => {
    const name = 'dexter-input-' + crypto.randomBytes(24).toString('hex');
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close(); // exactly one helper may connect
      fn(value);
    };
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('error', () => {});
      socket.once('data', (text) => {
        if (!text.startsWith('ready')) { socket.destroy(); return; }
        done(resolve, { write: (line) => socket.write(line + '\n'), close: () => socket.end(), socket });
      });
    });
    const timer = setTimeout(() => done(reject, new Error('No answer to the administrator prompt.')), 120_000);
    server.on('error', (e) => done(reject, e));
    server.listen('\\\\.\\pipe\\' + name, () => {
      const script = `$Pipe='${name}'\n$ServerPid=${process.pid}\n` + fs.readFileSync(SCRIPT, 'utf8').replace(/^\s*#.*$/gm, '');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
      const launcher = elevate
        ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `$ErrorActionPreference='Stop'; Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList '${args.join("','")}'`],
        { windowsHide: true, stdio: 'ignore' })
        : spawn('powershell.exe', args, { windowsHide: true, stdio: 'ignore' });
      launcher.on('error', (e) => done(reject, e));
      launcher.on('exit', (code) => { if (code) done(reject, new Error('Administrator access was not approved.')); });
    });
  });
}

// testMode records events in a file and never touches the real mouse or keyboard.
// getScreen() describes the monitor being shared.
function createInjector({ dataDir, testMode, getScreen }) {
  if (testMode) {
    const log = path.join(dataDir, 'remote-input.log');
    const record = (e) => fs.appendFileSync(log, JSON.stringify(e) + '\n');
    const t = trackPressed((e) => record({ ...e, monitor: getScreen().index }));
    return { inject: t.inject, release: t.release, stop: t.release, elevate: async () => record({ type: 'elevated' }) };
  }

  if (process.platform === 'win32') {
    // copy the script out of the app archive so PowerShell can run it
    const script = path.join(dataDir, 'input-helper.ps1');
    fs.writeFileSync(script, fs.readFileSync(SCRIPT, 'utf8'));
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    proc.on('error', (e) => console.error('input helper failed', e.message));
    proc.stdin.on('error', () => {});
    let write = (line) => proc.stdin.write(line + '\n');
    let admin = null;
    let stopped = false;
    const t = trackPressed((e) => write(windowsCommand(onDesktop(e, getScreen()))));
    return {
      inject: t.inject,
      release: t.release,
      async elevate() {
        if (admin) return;
        const helper = await startAdminHelper();
        if (stopped) { helper.close(); return; }
        t.release();
        proc.stdin.end();
        admin = helper;
        write = admin.write;
      },
      stop() {
        if (stopped) return;
        t.release();
        stopped = true;
        if (admin) admin.close(); else proc.stdin.end();
      },
    };
  }

  // one xdotool at a time keeps events in order; old mouse moves are skipped
  const waiting = [];
  let busy = false;
  const next = () => {
    if (busy || !waiting.length) return;
    busy = true;
    execFile('xdotool', xdotoolArgs(waiting.shift(), getScreen()), () => { busy = false; next(); });
  };
  const t = trackPressed((e) => {
    if (e.type === 'move' && waiting[waiting.length - 1]?.type === 'move') waiting.pop();
    waiting.push(e);
    next();
  });
  return { inject: t.inject, release: t.release, stop: t.release, elevate: async () => { throw new Error('Not available on Linux.'); } };
}

module.exports = { createInjector, canControl, controlProblem, startAdminHelper };
