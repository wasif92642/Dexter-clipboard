// Talks to paste-helper.ps1, a long-running PowerShell process.
// Commands: "seq" (clipboard change counter) | "save" | "restore" | "paste"
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function createWindowsHelper(dataDir) {
  let proc = null;
  let ready = false;
  let stopped = false;
  let buffer = '';
  const waiters = [];

  function start() {
    // copy the script out of the app archive so PowerShell can run it
    const script = path.join(dataDir, 'paste-helper.ps1');
    fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'paste-helper.ps1'), 'utf8'));
    proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (data) => {
      buffer += data;
      let n;
      while ((n = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, n).trim();
        buffer = buffer.slice(n + 1);
        if (line === 'ready') { ready = true; continue; }
        waiters.shift()?.(line);
      }
    });
    proc.on('exit', () => {
      ready = false; proc = null;
      waiters.splice(0).forEach((w) => w('dead'));
      if (!stopped) setTimeout(start, 1000);
    });
  }

  function send(command, timeout = 2000) {
    if (!proc || !ready) return Promise.resolve('not-ready');
    return new Promise((resolve) => {
      let done = false;
      const finish = (reply) => { if (!done) { done = true; resolve(reply); } };
      waiters.push(finish);
      proc.stdin.write(command + '\n');
      setTimeout(() => finish('timeout'), timeout);
    });
  }

  return { start, send, stop() { stopped = true; proc?.kill(); } };
}

module.exports = { createWindowsHelper };
