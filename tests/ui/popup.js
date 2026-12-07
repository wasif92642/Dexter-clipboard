// Starts one app in an isolated test profile and drives its popup over the DevTools
// protocol. No OS keystrokes or mouse input. It never copies or pastes, so your
// clipboard is left alone. Usage: node tests/ui/popup.js <outDir>
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const out = path.resolve(process.argv[2]);
const profile = path.join(out, 'popup-profile');
const root = path.join(__dirname, '..', '..');
const electron = require(path.join(root, 'node_modules', 'electron'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9403;
const errors = []; // anything the page threw or logged as an error
let app = null;

async function connect(match) {
  for (let i = 0; i < 60; i++) {
    const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
    const t = list.find((x) => x.type === 'page' && x.url.includes(match));
    if (t) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      let id = 0; const pending = new Map();
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
        pending.get(m.id)?.(m); pending.delete(m.id);
      };
      const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
      await send('Runtime.enable');
      const ev = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception.description);
        return r.result.result.value;
      };
      const page = {
        ev,
        async click(selector) { await ev(`document.querySelector(${JSON.stringify(selector)}).click()`); await sleep(400); },
        // a DOM event inside this page only
        async key(key, mods = {}) {
          await ev(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, bubbles: true, cancelable: true, ...mods })}))`);
          await sleep(500);
        },
        async set(selector, value) {
          await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.value = ${JSON.stringify(value)};
            e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
          await sleep(400);
        },
        value: (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).value`),
        text: (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).innerText`),
        async shot(name) {
          const r = await send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(r.result.data, 'base64'));
        },
      };
      return page;
    }
    await sleep(300);
  }
  throw new Error('window not found: ' + match);
}

(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  // set DEXTER_APP to a packaged executable to test that instead of the source tree
  const packaged = process.env.DEXTER_APP;
  app = spawn(packaged || electron, [...(packaged ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--show=all'], {
    cwd: root,
    stdio: 'ignore',
    env: {
      ...process.env, DEXTER_TEST: '1', DEXTER_DATA_DIR: profile,
      DEXTER_TEAM_HOST: '127.0.0.1', DEXTER_TEAM_PORT: '42968', DEXTER_TEAM_UDP: '42967',
    },
  });
  const pop = await connect('index.html');
  await sleep(1500);
  const noOverflow = async (what) => assert.ok(
    await pop.ev(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('.tabs').scrollWidth <= document.querySelector('.tabs').clientWidth`),
    'too wide: ' + what,
  );

  // ---------- history and pinned ----------
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiIsImV4cCI6MX0.sig';
  await pop.ev(`window.clip.saveText({ text: 'Standard email signature', label: 'Signature', pinned: true })`);
  await sleep(50);
  await pop.ev(`window.clip.saveText({ text: ${JSON.stringify(jwt)} })`);
  await sleep(600);
  assert.strictEqual(await pop.ev(`document.querySelectorAll('#list .item').length`), 2);
  await noOverflow('history');
  await pop.shot('p1-history');
  await pop.key('2', { ctrlKey: true });
  assert.strictEqual(await pop.ev(`document.querySelectorAll('#list .item').length`), 1);
  console.log('• history, pinned and Ctrl+2');

  // ---------- developer tools ----------
  await pop.key('5', { ctrlKey: true });
  assert.strictEqual(await pop.value('#toolInput'), jwt, 'newest copy should be loaded');
  assert.match(await pop.value('#toolOutput'), /"sub": "42"[\s\S]*EXPIRED/);
  await pop.shot('p2-tools-jwt');
  await pop.ev(`[...document.querySelectorAll('#toolGroups button')].find((b) => b.textContent === 'JSON').click()`);
  await pop.set('#toolInput', '{"a":[1,2]}');
  assert.strictEqual(await pop.value('#toolOutput'), JSON.stringify({ a: [1, 2] }, null, 2));
  await pop.set('#toolInput', '{bad');
  assert.ok((await pop.text('#toolError')).length > 5, 'bad input should explain itself');
  await pop.set('#toolInput', '{"a":1}');
  await pop.key('ArrowDown', { altKey: true });
  assert.strictEqual(await pop.value('#toolOutput'), '{"a":1}');
  await pop.key('u', { ctrlKey: true });
  assert.strictEqual(await pop.value('#toolInput'), '{"a":1}');
  await pop.ev(`[...document.querySelectorAll('#toolGroups button')].find((b) => b.textContent === 'Generate').click()`);
  await sleep(400);
  assert.match(await pop.value('#toolOutput'), /^[0-9a-f-]{36}$/);
  await noOverflow('tools');
  assert.ok(await pop.ev(`document.querySelector('.tool-actions').getBoundingClientRect().bottom <= innerHeight`), 'tool buttons are off screen');
  await pop.shot('p3-tools-uuid');
  console.log('• tools: auto-detect, format, error, Alt+Down, chain, generate');

  // ---------- tasks, before a team exists ----------
  await pop.key('4', { ctrlKey: true });
  assert.match(await pop.text('#empty'), /not set up/);
  await pop.shot('p4-tasks-no-team');

  // ---------- tasks ----------
  const made = await pop.ev(`window.clip.team('createTeam', { teamName: 'Dev Team', name: 'Team Lead', username: 'lead', password: 'lead-pass' })`);
  assert.ok(made.ok, made.error);
  await sleep(800);
  await pop.key('n', { ctrlKey: true });
  assert.strictEqual(await pop.ev(`document.getElementById('taskModal').hidden`), false);
  await pop.key('Enter', { ctrlKey: true });
  assert.match(await pop.text('#tError'), /title/);
  await pop.set('#tTitle', 'Fix login bug');
  await pop.set('#tPriority', 'high');
  await pop.set('#tDue', '2026-01-05');
  await pop.shot('p5-task-dialog');
  await pop.key('Enter', { ctrlKey: true });
  assert.strictEqual(await pop.ev(`document.getElementById('taskModal').hidden`), true);
  assert.match(await pop.text('#list'), /TO DO[\s\S]*Fix login bug[\s\S]*High priority[\s\S]*Due 2026-01-05/i);
  assert.strictEqual(await pop.text('#countTasks'), '1');
  console.log('• new task with Ctrl+N and Ctrl+Enter');

  await pop.key('Enter', { ctrlKey: true });
  assert.match(await pop.text('#list'), /In progress/);
  await pop.key('Enter');
  assert.strictEqual(await pop.value('#tTitle'), 'Fix login bug');
  await pop.set('#tNotes', 'Cause found');
  await pop.key('Enter', { ctrlKey: true });
  assert.match(await pop.text('#list'), /has notes/);
  await noOverflow('tasks');
  await pop.shot('p6-tasks');
  await pop.key('m', { ctrlKey: true });
  assert.strictEqual(await pop.ev(`document.querySelectorAll('#list .item').length`), 0);
  await pop.set('#taskFilter', 'done');
  assert.match(await pop.text('#list'), /Fix login bug/);
  await pop.set('#taskFilter', 'open');
  console.log('• next status, edit, done, filter');

  // a copied bug report becomes a task
  await pop.ev(`Tasks.create('Crash on save\\nSteps: open, press save')`);
  await sleep(400);
  assert.strictEqual(await pop.value('#tTitle'), 'Crash on save');
  assert.match(await pop.value('#tDesc'), /Steps/);
  await pop.key('Escape');
  assert.strictEqual(await pop.ev(`document.getElementById('taskModal').hidden`), true);

  // ---------- settings, dark theme, small window ----------
  await pop.key('6', { ctrlKey: true });
  assert.strictEqual(await pop.value('#sTasks'), 'Ctrl + Alt + K');
  assert.strictEqual(await pop.value('#sTools'), 'Ctrl + Alt + U');
  await pop.click('#sTheme [data-v=dark]');
  await pop.key('5', { ctrlKey: true });
  await pop.shot('p7-tools-dark');
  await pop.ev('resizeTo(430, 440)');
  await sleep(500);
  await noOverflow('smallest window');
  await pop.shot('p8-tools-smallest');
  await pop.ev('resizeTo(500, 640)');

  // ---------- sticky note still works ----------
  await pop.key('3', { ctrlKey: true });
  await pop.click('#newBtn');
  const note = await connect('note.html');
  await sleep(700);
  await note.ev(`(() => { const t = document.getElementById('text'); t.value = 'Release checklist'; t.dispatchEvent(new Event('input')); })()`);
  await sleep(900);
  assert.match(await pop.text('#list'), /Release checklist/);
  console.log('• settings, dark theme, sticky note');

  assert.deepStrictEqual(errors, [], 'the page reported errors');
  console.log('popup UI: all checks passed');
})()
  .catch((e) => { console.error('TEST FAILED:', e.message); if (errors.length) console.error(errors.join('\n')); process.exitCode = 1; })
  .finally(() => { app?.kill(); setTimeout(() => process.exit(), 1500); });
