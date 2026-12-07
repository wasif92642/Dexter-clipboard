// Screen sharing between an admin app and an employee app on this PC.
// Test mode: the "screen" is a generated picture (your real screen is never captured)
// and control events are written to a log file (your mouse and keyboard are never moved).
// Usage: node tests/ui/remote.js <outDir>
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const out = path.resolve(process.argv[2]);
const root = path.join(__dirname, '..', '..');
const electron = require(path.join(root, 'node_modules', 'electron'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = [];
const errors = [];

function launch(name, port) {
  const dir = path.join(out, 'remote-' + name);
  fs.rmSync(dir, { recursive: true, force: true });
  running.push(spawn(electron, ['.', `--remote-debugging-port=${port}`], {
    cwd: root,
    stdio: 'ignore',
    env: { ...process.env, DEXTER_TEST: '1', DEXTER_DATA_DIR: dir, DEXTER_TEAM_HOST: '127.0.0.1', DEXTER_TEAM_PORT: '42958', DEXTER_TEAM_UDP: '42957' },
  }));
  return dir;
}

async function targets(port) {
  return fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);
}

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

const gone = async (port, match) => {
  for (let i = 0; i < 40; i++) {
    if (!(await targets(port)).some((x) => x.url.includes(match))) return;
    await sleep(250);
  }
  throw new Error(`${match} should have closed`);
};

const question = (port) => connect(port, 'toast.html', `!!document.querySelector('#actions button')`);

(async () => {
  fs.mkdirSync(out, { recursive: true });
  launch('admin', 9411);
  const memberDir = launch('member', 9412);
  const admin = await connect(9411, 'index.html');
  const member = await connect(9412, 'index.html');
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

  const online = (page, name) => page.until(`window.clip.remoteState().then((s) => s.people.some((p) => p.name === '${name}' && p.online))`, name + ' online', 30000);
  await online(admin, 'Ali');
  await online(member, 'Admin');
  const idOf = (page, name) => page.ev(`window.clip.remoteState().then((s) => s.people.find((p) => p.name === '${name}').id)`);
  const ali = await idOf(admin, 'Ali');
  const adminId = await idOf(member, 'Admin');
  const start = (page, args) => page.ev(`window.clip.remoteStart(${JSON.stringify(args)})`);
  const log = path.join(memberDir, 'remote-input.log');
  // pointer moves are left out: your real pointer may happen to be over the test window
  const logged = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter((e) => e.type !== 'move') : []);

  // ---------- declined: nothing is shared ----------
  assert.ok((await start(admin, { to: ali, mode: 'ask', control: true })).ok);
  let ask = await question(9412);
  assert.match(await ask.ev('document.body.innerText'), /Admin asks to see your screen/);
  await ask.shot('r1-request');
  await ask.ev(`document.querySelector('[data-id=no]').click()`);
  await admin.until(`window.clip.remoteState().then((s) => !s.waiting && !s.active)`, 'request cleared');
  assert.ok(!(await targets(9412)).some((x) => x.url.includes('remote.html')), 'declined, so no sharing window');
  console.log('• declined request shares nothing');

  // ---------- admin asks for control, member allows ----------
  assert.ok((await start(admin, { to: ali, mode: 'ask', control: true })).ok);
  ask = await question(9412);
  await ask.ev(`document.querySelector('[data-id=control]').click()`);
  const bar = await connect(9412, 'remote.html');
  const viewer = await connect(9411, 'remote.html');
  await viewer.until(`document.getElementById('video').videoWidth > 0`, 'video arrives', 30000);
  await bar.until(`pc.connectionState === 'connected' && channel.readyState === 'open'`, 'connected');
  await viewer.until(`!!channel && channel.readyState === 'open'`, 'input channel');
  assert.match(await bar.ev('document.body.innerText'), /can control this PC/);
  await bar.shot('r2-sharing-bar');
  await viewer.shot('r3-viewer');
  console.log('• member allowed control; picture arrived at the admin');

  const send = `(() => { const v = document.getElementById('video'); const r = v.getBoundingClientRect();
    const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, button: 0 };
    v.dispatchEvent(new MouseEvent('mousedown', at)); v.dispatchEvent(new MouseEvent('mouseup', at));
    v.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true, cancelable: true }));
    v.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA', bubbles: true, cancelable: true })); })()`;
  await viewer.ev(send);
  await sleep(1000);
  assert.deepStrictEqual(logged().map((e) => e.type), ['down', 'up', 'keydown', 'keyup']);
  assert.ok(Math.abs(logged()[0].x - 0.5) < 0.02);
  console.log('• clicks and keys reach the member PC (logged, not performed)');

  // pointer: normal arrow, and quick movements end exactly where they stopped, also near
  // the corners of the picture (which has black bars around it)
  assert.strictEqual(await viewer.ev(`getComputedStyle(document.getElementById('video')).cursor`), 'default');
  for (const [fx, fy] of [[0.1, 0.2], [0.9, 0.85]]) {
    await viewer.ev(`(() => { const v = document.getElementById('video'); const r = v.getBoundingClientRect();
      const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight); const w = v.videoWidth * s; const h = v.videoHeight * s;
      const left = r.left + (r.width - w) / 2; const top = r.top + (r.height - h) / 2;
      for (let i = 1; i <= 5; i++) v.dispatchEvent(new MouseEvent('mousemove', { clientX: left + w * ${fx} * i / 5, clientY: top + h * ${fy} * i / 5, bubbles: true })); })()`);
    await sleep(600);
    const last = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).filter((e) => e.type === 'move').at(-1);
    assert.ok(Math.abs(last.x - fx) < 0.01 && Math.abs(last.y - fy) < 0.01, `pointer ended at ${last.x}, ${last.y} instead of ${fx}, ${fy}`);
  }
  console.log('• pointer ends where it stopped');

  // full screen: button on, Ctrl+Alt+F off; the shortcut itself is not sent across
  const label = `document.getElementById('full').textContent`;
  await viewer.ev(`document.getElementById('full').click()`);
  await viewer.until(`${label} === 'Exit full screen'`, 'entered full screen');
  await viewer.until('innerHeight >= screen.height - 2', 'window fills the screen');
  await viewer.shot('r4-full-screen');
  await viewer.ev(`document.getElementById('video').dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }))`);
  await viewer.until(`${label} === 'Full screen'`, 'left full screen');
  await sleep(500);
  assert.strictEqual(logged().length, 4, 'full screen shortcut must stay local');
  assert.strictEqual(await bar.ev(`document.getElementById('full').hidden`), true, 'sharing bar has no full screen button');
  console.log('• full screen on and off');

  await bar.ev(`document.getElementById('revoke').click()`);
  await viewer.until(`document.body.innerText.includes('view only')`, 'viewer told control ended');
  // even a viewer that ignores that and keeps sending is refused
  await viewer.ev(`channel.send(JSON.stringify({ type: 'keydown', code: 'KeyB' }))`);
  await sleep(800);
  assert.strictEqual(logged().length, 4, 'input after revoke must be ignored');
  console.log('• member stopped control; later input ignored');

  await bar.ev(`document.getElementById('end').click()`);
  await gone(9412, 'remote.html');
  await gone(9411, 'remote.html');
  console.log('• member stopped sharing; both windows closed');

  // ---------- member offers to share, admin accepts, view only ----------
  await sleep(1000);
  assert.ok((await start(member, { to: adminId, mode: 'share', control: false })).ok);
  ask = await question(9411);
  assert.match(await ask.ev('document.body.innerText'), /Ali wants to share their screen/);
  await ask.ev(`document.querySelector('[data-id=view]').click()`);
  const viewer2 = await connect(9411, 'remote.html');
  await viewer2.until(`document.getElementById('video').videoWidth > 0`, 'video arrives', 30000);
  await viewer2.until(`!!channel && channel.readyState === 'open'`, 'channel');
  await viewer2.ev(`channel.send(JSON.stringify({ type: 'keydown', code: 'KeyC' }))`);
  await sleep(800);
  assert.strictEqual(logged().length, 4, 'view only: no input');
  await viewer2.ev(`document.getElementById('end').click()`);
  await gone(9412, 'remote.html');
  console.log('• member-started share, view only; admin disconnected');

  await sleep(1500);
  const history = await call(admin, 'sync', {}).then((s) => s.data.remoteLog);
  assert.deepStrictEqual(history.map((e) => [e.askedBy, e.control, e.outcome]), [['admin', true, 'declined'], ['admin', true, 'ended'], ['member', false, 'ended']]);
  console.log('• session history recorded');

  // ---------- anytime access: needs the password, then connects without a question ----------
  const anytime = (args) => member.ev(`window.clip.remoteAnytime(${JSON.stringify(args)})`);
  assert.match((await anytime({ enable: true, control: true, password: 'wrong' })).error, /Wrong password/);
  assert.ok((await anytime({ enable: true, control: true, password: 'ali-pass' })).ok);
  await admin.until(`window.clip.remoteState().then((s) => s.people.some((p) => p.name === 'Ali' && p.anytime))`, 'admin sees anytime access');
  await member.ev(`window.clip.team('state', {})`);
  assert.ok((await start(admin, { to: ali, mode: 'ask', control: true })).ok);
  const bar3 = await connect(9412, 'remote.html');
  const viewer3 = await connect(9411, 'remote.html');
  await viewer3.until(`document.getElementById('video').videoWidth > 0`, 'video arrives', 30000);
  assert.match(await bar3.ev('document.body.innerText'), /anytime access/);
  assert.match((await anytime({ enable: true, control: true, password: 'ali-pass' })).error, /during a screen-sharing/);
  console.log('• anytime access connected without a question; red bar shown');

  // ---------- two monitors ----------
  await viewer3.until(`!document.getElementById('monitor').hidden`, 'monitor list');
  assert.strictEqual(await viewer3.ev(`document.getElementById('monitor').options.length`), 2);
  const press = `channel.send(JSON.stringify({ type: 'keydown', code: 'KeyM' })); channel.send(JSON.stringify({ type: 'keyup', code: 'KeyM' }))`;
  await viewer3.ev(`(() => { const s = document.getElementById('monitor'); s.value = '1'; s.dispatchEvent(new Event('change')); })()`);
  await bar3.until('monitor === 1', 'switched');
  await sleep(1000);
  await viewer3.ev(press);
  await sleep(800);
  assert.strictEqual(logged().at(-1).monitor, 1, 'input goes to the chosen monitor');
  await viewer3.ev(`channel.send(JSON.stringify({ type: 'monitor', index: 7 }))`);
  await sleep(800);
  assert.strictEqual(await bar3.ev('monitor'), 1, 'a monitor that does not exist is refused');
  await viewer3.until(`document.getElementById('video').videoWidth > 0`, 'still showing');
  console.log('• monitor switching');

  // ---------- administrator programs (test mode: no Windows prompt) ----------
  if (process.platform === 'win32') {
    await bar3.ev(`document.getElementById('elevate').click()`);
    await viewer3.until(`document.body.innerText.includes('Administrator programs')`, 'viewer told');
    assert.strictEqual(logged().at(-1).type, 'elevated');
    await bar3.shot('r5-anytime-bar');
  }
  await viewer3.shot('r6-monitors');
  await bar3.ev(`document.getElementById('end').click()`);
  await gone(9412, 'remote.html');
  await gone(9411, 'remote.html');

  assert.ok((await anytime({ enable: false })).ok);
  await sleep(4000);
  assert.ok((await start(admin, { to: ali, mode: 'ask', control: false })).ok);
  ask = await question(9412);
  await ask.ev(`document.querySelector('[data-id=no]').click()`);
  console.log('• switched off: asks again');

  assert.deepStrictEqual(errors, [], 'a window reported errors');
  console.log('screen sharing: all checks passed');
})()
  .catch((e) => { console.error('TEST FAILED:', e.message); if (errors.length) console.error(errors.join('\n')); process.exitCode = 1; })
  .finally(() => { for (const p of running) p.kill(); setTimeout(() => process.exit(), 1500); });
