// Two copies of the app that cannot find each other on the network, connected through a
// relay running inside this test (loopback only). The "screen" is a generated picture.
// Usage: node tests/ui/relay.js <outDir>
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createRelay, relayLink } = require('../../relay/server');

const out = path.resolve(process.argv[2]);
const root = path.join(__dirname, '..', '..');
const electron = process.env.DEXTER_APP || require(path.join(root, 'node_modules', 'electron'));
const appArgs = process.env.DEXTER_APP ? [] : ['.'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = [];
const errors = [];

function launch(name, port, udp) {
  const dir = path.join(out, 'relay-' + name);
  fs.rmSync(dir, { recursive: true, force: true });
  running.push(spawn(electron, [...appArgs, `--remote-debugging-port=${port}`], {
    cwd: root,
    stdio: 'ignore',
    // different discovery ports: the two cannot see each other, like office and home
    env: { ...process.env, DEXTER_TEST: '1', DEXTER_DATA_DIR: dir, DEXTER_TEAM_HOST: '127.0.0.1', DEXTER_TEAM_PORT: '0', DEXTER_TEAM_UDP: udp },
  }));
}

const targets = (port) => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);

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
          async until(expression, what, wait = 30000) {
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

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const fixture = (name) => fs.readFileSync(path.join(root, 'tests', 'fixtures', name));
  const cert = fixture('relay-test-cert.pem');
  const accessKey = crypto.randomBytes(24).toString('hex');
  const relay = createRelay({ tls: { cert, key: fixture('relay-test-key.pem') }, accessKey, turnSecret: 'turn-secret', publicHost: '127.0.0.1' });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  const link = relayLink({ host: '127.0.0.1', port: relay.address().port, key: accessKey, cert });

  launch('admin', 9431, '42987');
  launch('member', 9432, '42988');
  const admin = await connect(9431, 'index.html');
  const member = await connect(9432, 'index.html');
  await sleep(1000);

  const call = async (page, cmd, args) => {
    const r = await page.ev(`window.clip.team(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
    assert.ok(r.ok, `${cmd}: ${r.error}`);
    return r.state;
  };
  const created = await call(admin, 'createTeam', { teamName: 'Dev', name: 'Admin', username: 'admin', password: 'admin-pass' });
  await call(admin, 'saveUser', { username: 'ali', name: 'Ali', password: 'ali-pass' });

  // the admin pastes the link on the Account page
  await admin.ev('window.clip.teamOpen()');
  const board = await connect(9431, 'team.html');
  await board.until(`document.querySelectorAll('.nav').length > 0`, 'board');
  await board.ev(`[...document.querySelectorAll('.nav')].find((b) => b.innerText.includes('Account')).click()`);
  await board.ev(`(() => { const i = document.querySelector('input[name=link]'); i.value = ${JSON.stringify(link)}; i.form.requestSubmit(); })()`);
  await board.until(`document.querySelector('.relay-status')?.innerText.startsWith('Connected')`, 'hub connected to relay');
  await board.shot('o1-outside-access');
  console.log('• admin saved the relay link; hub connected (pinned certificate checked inside the app)');
  await board.ev(`[...document.querySelectorAll('button')].find((b) => b.innerText === 'Reconnect').click()`);
  await board.until(`document.querySelector('.relay-status')?.innerText.startsWith('Connected to')`, 'reconnected');
  console.log('• Reconnect button connects again');
  await board.ev(`(() => { const i = document.querySelector('input[name=teamName]'); i.value = 'Renamed team'; i.form.requestSubmit(); })()`);
  await board.until(`document.querySelector('.side-brand')?.innerText.includes('Renamed team')`, 'team renamed');
  console.log('• admin renamed the team');

  // the employee, outside, joins with team code + link
  await call(member, 'join', { code: created.code, relay: link });
  const joined = await call(member, 'login', { username: 'ali', password: 'ali-pass' });
  assert.strictEqual(joined.via, 'relay');
  const aliId = joined.data.me.id;
  await call(admin, 'queue', { type: 'task.create', data: { title: 'Sent through the relay', assigneeId: aliId } });
  await member.until(`window.clip.team('sync').then((r) => r.state.data.tasks.some((t) => t.title === 'Sent through the relay'))`, 'task arrives');
  await call(member, 'queue', { type: 'task.create', data: { title: 'Reply from outside' } });
  await admin.until(`window.clip.team('sync').then((r) => r.state.data.tasks.some((t) => t.title === 'Reply from outside'))`, 'reply arrives');
  console.log('• tasks both ways through the relay');

  // screen sharing: anytime access is on, but from outside the person is still asked
  assert.ok((await member.ev(`window.clip.remoteAnytime({ enable: true, control: true, password: 'ali-pass' })`)).ok);
  await board.until(`window.clip.remoteState().then((s) => s.people.some((p) => p.name === 'Ali' && p.online))`, 'Ali online');
  assert.ok((await board.ev(`window.clip.remoteStart({ to: '${aliId}', mode: 'ask', control: false })`)).ok);
  const ask = await connect(9432, 'toast.html', `document.body.innerText.includes('asks to see your screen')`);
  assert.ok(!(await targets(9432)).some((x) => x.url.includes('remote.html')), 'not connected without an answer');
  await ask.ev(`document.querySelector('[data-id=view]').click()`);
  const viewer = await connect(9431, 'remote.html');
  await viewer.until(`document.getElementById('video').videoWidth > 0`, 'video arrives', 40000);
  assert.deepStrictEqual(await viewer.ev('pc.getConfiguration().iceServers.map((s) => String(s.urls).split(":")[0])'), ['stun', 'turn']);
  await viewer.ev(`document.getElementById('end').click()`);
  console.log('• screen sharing set up through the relay; asked despite anytime access');

  const files = await member.ev('window.clip.filesState()');
  assert.deepStrictEqual(files.people, [], 'no file sharing from outside');
  console.log('• file sharing stays off outside the office');

  assert.deepStrictEqual(errors, [], 'a window reported errors');
  console.log('relay: all checks passed');
  relay.closeAllConnections();
  relay.close();
})()
  .catch((e) => { console.error('TEST FAILED:', e.message); if (errors.length) console.error(errors.join('\n')); process.exitCode = 1; })
  .finally(() => { for (const p of running) p.kill(); setTimeout(() => process.exit(), 1500); });
