// Runs an admin app and an employee app (isolated test profiles, loopback only) and drives
// their own windows over the DevTools protocol. No OS keystrokes or mouse input.
// Usage: node tests/ui/team.js <outDir>
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const out = path.resolve(process.argv[2]);
const root = path.join(__dirname, '..', '..');
const electron = require(path.join(root, 'node_modules', 'electron'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = new Set();

function launch(name, port) {
  const env = {
    ...process.env, DEXTER_TEST: '1', DEXTER_DATA_DIR: path.join(out, name),
    DEXTER_TEAM_HOST: '127.0.0.1', DEXTER_TEAM_PORT: '42978', DEXTER_TEAM_UDP: '42977',
  };
  const p = spawn(electron, ['.', `--remote-debugging-port=${port}`, '--show=team'], { cwd: root, env, stdio: 'ignore' });
  running.add(p);
  p.on('exit', () => running.delete(p));
  return p;
}

async function connect(port, match = 'team.html') {
  for (let i = 0; i < 60; i++) {
    try {
      const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.url.includes(match));
      if (t) {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        let id = 0; const pending = new Map();
        ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
        const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
        const ev = async (expression) => {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception.description);
          return r.result.result.value;
        };
        const page = {
          ev,
          text: () => ev('document.body.innerText'),
          async waitFor(text, ms = 15000) {
            const end = Date.now() + ms;
            while (Date.now() < end) { if ((await page.text()).includes(text)) return; await sleep(300); }
            throw new Error(`never saw "${text}". Screen: ${(await page.text()).slice(0, 400)}`);
          },
          async click(label) {
            const ok = await ev(`(() => { const scope = document.getElementById('modal').hidden ? document : document.getElementById('modal');
              const b = [...scope.querySelectorAll('button')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(label)}));
              if (b) b.click(); return !!b; })()`);
            assert.ok(ok, 'button not found: ' + label);
            await sleep(500);
          },
          async fill(values) {
            await ev(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(values)})) {
              const el = [...document.querySelectorAll('[name="' + k + '"]')].pop();
              if (el.tagName === 'SELECT') { const o = [...el.options].find((x) => x.textContent === v || x.value === v); el.value = o.value; } else el.value = v; } })()`);
          },
          async submit() {
            await ev(`[...document.querySelectorAll('form button[type=submit]')].pop().click()`);
            await sleep(1200);
          },
          async shot(name) {
            const r = await send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(r.result.data, 'base64'));
          },
        };
        await sleep(800);
        return page;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('team window did not open on port ' + port);
}

(async () => {
  for (const n of ['admin', 'employee']) fs.rmSync(path.join(out, n), { recursive: true, force: true });
  let hub = launch('admin', 9401);
  let admin = await connect(9401);
  await admin.click('Create a team');
  await admin.fill({ teamName: 'Dev Team', name: 'Team Lead', username: 'lead', password: 'lead-pass' });
  await admin.submit();
  await admin.waitFor('Hub running');
  await admin.click('Team members');
  const code = (await admin.ev(`document.querySelector('.code').textContent`)).trim();
  console.log('• team created');
  await admin.click('Add account');
  await admin.fill({ name: 'Ali Dev', username: 'ali', password: 'ali-pass' });
  await admin.submit();
  await admin.waitFor('Ali Dev');
  await admin.shot('team-members');
  // two projects from the Projects page, with members
  await admin.click('Projects');
  for (const name of ['CRM Portal', 'Mobile App']) {
    await admin.click('New project');
    await admin.fill({ name });
    // one checkbox per person, by name
    const people = await admin.ev(`[...document.querySelectorAll('#modal label.check')].map((l) => l.innerText.trim())`);
    assert.deepStrictEqual(people, ['Team Lead', 'Ali Dev']);
    assert.ok(!(await admin.text()).includes('[object'), 'dialog shows raw objects');
    await admin.ev(`document.querySelectorAll('#modal input[type=checkbox]').forEach((c) => { c.checked = true; })`);
    if (name === 'CRM Portal') await admin.shot('admin-new-project');
    await admin.submit();
    await admin.waitFor(name);
  }
  await admin.shot('admin-projects');
  // membership can also be changed from the person's account
  await admin.click('Team members');
  const row = `[...document.querySelectorAll('tr')].find((r) => r.innerText.includes('Ali Dev'))`;
  assert.ok(await admin.ev(`!!${row}`), 'member row missing. Screen: ' + (await admin.text()));
  await admin.ev(`${row}.querySelector('button').click()`);
  await admin.ev(`[...document.querySelectorAll('#modal label.check')].find((l) => l.innerText.includes('Mobile App')).querySelector('input').checked = false`);
  await admin.submit();
  const members = await admin.ev(`window.clip.team('state').then((r) => r.state.data.projects.map((p) => [p.name, p.memberIds.length]))`);
  assert.deepStrictEqual(members, [['CRM Portal', 2], ['Mobile App', 1]]);
  await admin.click('All tasks');
  await admin.click('New task');
  await admin.fill({ title: 'Fix login bug', assigneeId: 'Ali Dev', projectId: 'CRM Portal', priority: 'high', due: '2026-12-20' });
  await admin.submit();
  await admin.waitFor('Fix login bug');
  await admin.shot('admin-board');
  console.log('• admin added account, project and task');

  launch('employee', 9402);
  const emp = await connect(9402);
  await emp.click('Join a team');
  await emp.fill({ code });
  await emp.submit();
  await emp.waitFor('Sign in', 20000);
  await sleep(500);
  await emp.fill({ username: 'ali', password: 'ali-pass' });
  await emp.submit();
  await emp.waitFor('Fix login bug');
  await emp.waitFor('Synced');
  assert.ok(!(await emp.text()).includes('Team members'), 'employee must not see admin pages');
  console.log('• employee joined by code (no IP typed) and received the task');

  // hub goes offline
  hub.kill();
  await emp.waitFor('Offline', 40000);
  await emp.click('New task');
  await emp.fill({ title: 'Write unit tests' });
  await emp.submit();
  await emp.waitFor('Write unit tests');
  await emp.waitFor('1 waiting to send');
  await emp.shot('employee-offline');
  console.log('• employee added a task while the hub was off');

  hub = launch('admin', 9401);
  admin = await connect(9401);
  await admin.waitFor('Hub running');
  await emp.waitFor('Synced', 40000);
  await admin.click('All tasks');
  await admin.waitFor('Write unit tests', 20000);
  console.log('• hub back: offline task arrived at the admin');

  await admin.click('New task');
  await admin.fill({ title: 'Review pull request', assigneeId: 'Ali Dev' });
  await admin.submit();
  await emp.waitFor('Review pull request', 30000);
  await emp.shot('employee-board');
  console.log('• new assignment reached the employee');

  // the same employee, from the clipboard popup's Tasks tab
  const popup = await connect(9402, 'index.html');
  await popup.ev(`document.querySelector('[data-tab=tasks]').click()`);
  await popup.waitFor('Review pull request');
  await popup.ev(`[...document.querySelectorAll('#list .item')].find((x) => x.innerText.includes('Review pull request')).click()`);
  const locked = await popup.ev(`Object.fromEntries(['tTitle', 'tDue', 'tPriority', 'tStatus', 'tNotes'].map((id) => [id, document.getElementById(id).disabled]))`);
  assert.deepStrictEqual(locked, { tTitle: true, tDue: true, tPriority: true, tStatus: false, tNotes: false });
  assert.strictEqual(await popup.ev(`document.getElementById('tAssigneeWrap').hidden`), true);
  await popup.ev(`document.getElementById('tStatus').value = 'review'; document.getElementById('tNotes').value = 'Ready for a look'; document.getElementById('tSave').click()`);
  await popup.waitFor('In review');
  await popup.shot('employee-popup-tasks');
  await admin.waitFor('Ready for a look', 30000).catch(async () => {
    const seen = await admin.ev(`window.clip.team('state').then((r) => r.state.data.tasks.find((t) => t.title === 'Review pull request'))`);
    assert.strictEqual(seen.status, 'review');
    assert.strictEqual(seen.notes, 'Ready for a look');
  });
  console.log('• employee updated progress from the popup; admin received it');

  const backups = fs.readdirSync(path.join(out, 'admin', 'backups', 'Team'));
  assert.ok(backups.length >= 1, 'team backup missing');
  const personal = path.join(out, 'employee', 'backups');
  console.log('• team backup:', backups.join(','), '| employee backup folder:', fs.existsSync(personal) ? fs.readdirSync(personal).join(',') : '(not yet)');
  console.log('team UI: all checks passed');
})()
  .catch((e) => { console.error('TEST FAILED:', e.message); process.exitCode = 1; })
  .finally(() => { for (const p of running) p.kill(); setTimeout(() => process.exit(), 1500); });
