// File sharing between an admin app and an employee app on this PC, over loopback.
// Only temporary sample files are sent; received files go into each test profile.
// Usage: node tests/ui/files.js <outDir>
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const out = path.resolve(process.argv[2]);
const root = path.join(__dirname, '..', '..');
const electron = process.env.DEXTER_APP || require(path.join(root, 'node_modules', 'electron'));
const appArgs = process.env.DEXTER_APP ? [] : ['.'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = [];
const errors = [];

function launch(name, port) {
  const dir = path.join(out, 'files-' + name);
  fs.rmSync(dir, { recursive: true, force: true });
  running.push(spawn(electron, [...appArgs, `--remote-debugging-port=${port}`], {
    cwd: root,
    stdio: 'ignore',
    env: { ...process.env, DEXTER_TEST: '1', DEXTER_DATA_DIR: dir, DEXTER_TEAM_HOST: '127.0.0.1', DEXTER_TEAM_PORT: '42968', DEXTER_TEAM_UDP: '42967' },
  }));
  return dir;
}

const targets = (port) => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);

// connects to the first window whose page matches and passes the optional check
async function connect(port, match, check, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    for (const t of (await targets(port)).filter((x) => x.type === 'page' && x.url.includes(match))) {
      try {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        let id = 0; const pending = new Map();
        ws.onmessage = (e) => {
          const m = JSON.parse(e.data);
          if (m.method === 'Runtime.exceptionThrown') errors.push(`${match}: ${m.params.exceptionDetails.exception?.description}`);
          if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(`${match}: ${m.params.args.map((a) => a.value || a.description).join(' ')}`);
          pending.get(m.id)?.(m); pending.delete(m.id);
        };
        ws.onclose = () => { for (const r of pending.values()) r({ result: {} }); };
        const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
        await send('Runtime.enable');
        const ev = async (expression) => {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception.description);
          return r.result.result?.value;
        };
        const page = {
          ev,
          // a drag inside this window only (the browser's own simulation, not your mouse)
          async drop(selector, files) {
            const at = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
            const data = { items: [], files, dragOperationsMask: 1 };
            for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, ...at, data });
          },
          async until(expression, what, wait = 20000) {
            const stop = Date.now() + wait;
            while (Date.now() < stop) { if (await ev(expression)) return; await sleep(250); }
            throw new Error('never happened: ' + what);
          },
          async shot(name) {
            const r = await send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(r.result.data, 'base64'));
          },
        };
        await sleep(500);
        if (!check || await ev(check)) return page;
        ws.close();
      } catch {}
    }
    await sleep(300);
  }
  throw new Error(`no window ${match} on port ${port}`);
}

const question = (port) => connect(port, 'toast.html', `!!document.querySelector('#actions button')`);

(async () => {
  fs.mkdirSync(out, { recursive: true });
  // sample files to send
  const source = path.join(out, 'files-source');
  fs.rmSync(source, { recursive: true, force: true });
  fs.mkdirSync(path.join(source, 'release'), { recursive: true });
  fs.writeFileSync(path.join(source, 'release', 'notes.txt'), 'version notes');
  fs.writeFileSync(path.join(source, 'release', 'build.bin'), crypto.randomBytes(8 * 1024 * 1024));

  const adminDir = launch('admin', 9421);
  const memberDir = launch('member', 9422);
  const admin = await connect(9421, 'index.html');
  const member = await connect(9422, 'index.html');
  await sleep(1000);

  const call = async (page, cmd, args) => {
    const r = await page.ev(`window.clip.team(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
    assert.ok(r.ok, `${cmd}: ${r.error}`);
    return r.state;
  };
  const created = await call(admin, 'createTeam', { teamName: 'Dev', name: 'Admin', username: 'admin', password: 'admin-pass' });
  await call(admin, 'saveUser', { username: 'ali', name: 'Ali', password: 'ali-pass' });
  await call(member, 'join', { code: created.code });
  await call(member, 'login', { username: 'ali', password: 'ali-pass' });

  await member.ev('window.clip.teamOpen()');
  const board = await connect(9422, 'team.html');
  const online = (page, name) => page.until(`window.clip.filesState().then((s) => s.people.some((p) => p.name === '${name}' && p.online))`, name + ' online', 30000);
  await online(admin, 'Ali');
  await online(board, 'Admin');
  const idOf = (page, name) => page.ev(`window.clip.filesState().then((s) => s.people.find((p) => p.name === '${name}').id)`);
  const send = async (page, to, paths) => {
    const r = await page.ev(`window.clip.filesSend(${JSON.stringify({ to, paths })})`);
    assert.ok(r.ok, r.error);
  };
  const latest = (page, status) => page.until(`window.clip.filesState().then((s) => s.transfers[0]?.status === '${status}')`, 'transfer ' + status, 30000);
  const received = (dir) => path.join(dir, 'received');

  // ---------- declined: nothing arrives ----------
  const ali = await idOf(admin, 'Ali');
  await send(admin, ali, [path.join(source, 'release')]);
  let ask = await question(9422);
  assert.match(await ask.ev('document.body.innerText'), /Admin wants to send you 2 files/);
  await ask.shot('f1-offer');
  await ask.ev(`document.querySelector('[data-id=no]').click()`);
  await latest(admin, 'declined');
  assert.ok(!fs.existsSync(received(memberDir)), 'declined, so nothing is written');
  console.log('• declined offer sends nothing');

  // ---------- accepted: the folder arrives unchanged ----------
  await send(admin, ali, [path.join(source, 'release')]);
  ask = await question(9422);
  await ask.ev(`document.querySelector('[data-id=yes]').click()`);
  await latest(admin, 'done');
  await latest(board, 'done');
  for (const name of ['notes.txt', 'build.bin']) {
    assert.ok(fs.readFileSync(path.join(received(memberDir), 'release', name)).equals(fs.readFileSync(path.join(source, 'release', name))), name);
  }
  console.log('• admin to employee: folder arrived unchanged');

  // ---------- the page: employee sends back, admin accepts from the page ----------
  await board.ev(`[...document.querySelectorAll('.nav')].find((b) => b.innerText.includes('Send files')).click()`);
  await board.until(`document.body.innerText.includes('Send folder')`, 'files page');
  const text = await board.ev('document.body.innerText');
  assert.match(text, /From Admin: release/);
  assert.match(text, /Show in folder/);
  await board.shot('f2-files-page');

  await admin.ev('window.clip.teamOpen()');
  const adminBoard = await connect(9421, 'team.html');
  await send(board, await idOf(board, 'Admin'), [path.join(source, 'release', 'notes.txt')]);
  await adminBoard.until(`document.querySelector('.nav .count') !== null`, 'badge');
  await adminBoard.ev(`[...document.querySelectorAll('.nav')].find((b) => b.innerText.includes('Send files')).click()`);
  await adminBoard.until(`[...document.querySelectorAll('.transfer button')].some((b) => b.innerText === 'Accept')`, 'accept button');
  await adminBoard.shot('f3-asking');
  await adminBoard.ev(`[...document.querySelectorAll('.transfer button')].find((b) => b.innerText === 'Accept').click()`);
  await latest(board, 'done');
  assert.strictEqual(fs.readFileSync(path.join(received(adminDir), 'notes.txt'), 'utf8'), 'version notes');
  console.log('• employee to admin, accepted on the Files page');

  // ---------- drag a file onto a name ----------
  fs.writeFileSync(path.join(source, 'dropped.txt'), 'dragged in');
  await board.drop('tr.droprow', [path.join(source, 'dropped.txt')]);
  await latest(adminBoard, 'asking');
  await adminBoard.ev(`window.clip.filesState().then((s) => window.clip.filesAnswer({ id: s.transfers[0].id, accept: true }))`);
  await latest(board, 'done');
  assert.strictEqual(fs.readFileSync(path.join(received(adminDir), 'dropped.txt'), 'utf8'), 'dragged in');
  console.log('• dragging a file onto a name sends it');

  // ---------- a chosen receive folder (set directly; the picker is a system dialog) ----------
  const chosen = path.join(out, 'files-chosen');
  fs.rmSync(chosen, { recursive: true, force: true });
  const settingsText = `document.getElementById('sFilesDir').value`;
  await admin.ev(`document.querySelector('[data-tab=settings]').click()`);
  await admin.ev(`window.clip.setSettings({ filesDir: ${JSON.stringify(chosen)} })`);
  await admin.until(`${settingsText} === ${JSON.stringify(chosen)}`, 'Settings shows the folder');
  await adminBoard.until(`document.body.innerText.includes(${JSON.stringify(chosen)})`, 'Files page shows the folder');
  await send(board, await idOf(board, 'Admin'), [path.join(source, 'release', 'notes.txt')]);
  await latest(adminBoard, 'asking');
  await adminBoard.ev(`window.clip.filesState().then((s) => window.clip.filesAnswer({ id: s.transfers[0].id, accept: true }))`);
  await latest(board, 'done');
  assert.strictEqual(fs.readFileSync(path.join(chosen, 'notes.txt'), 'utf8'), 'version notes');
  await admin.ev(`document.getElementById('defaultFilesDir').click()`);
  await admin.until(`${settingsText} === ${JSON.stringify(received(adminDir))}`, 'back to the default');
  console.log('• received files go to the chosen folder');

  // ---------- cancelled before an answer ----------
  await send(board, await idOf(board, 'Admin'), [path.join(source, 'release', 'notes.txt')]);
  await latest(adminBoard, 'asking');
  await board.ev(`window.clip.filesState().then((s) => window.clip.filesCancel(s.transfers[0].id))`);
  await latest(adminBoard, 'cancelled');
  console.log('• sender cancelled; the offer was withdrawn');

  assert.deepStrictEqual(errors, [], 'a window reported errors');
  console.log('file sharing: all checks passed');
})()
  .catch((e) => { console.error('TEST FAILED:', e.message); if (errors.length) console.error(errors.join('\n')); process.exitCode = 1; })
  .finally(() => { for (const p of running) p.kill(); setTimeout(() => process.exit(), 1500); });
