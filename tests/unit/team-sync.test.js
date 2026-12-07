// End-to-end test of hub + two PCs over loopback, including offline work and permissions.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../../src/team/store');
const { createClient } = require('../../src/team/client');
const net = require('../../src/team/network');
const secure = require('../../src/team/secure');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-team-test-'));
const f = (n) => path.join(dir, n);
const HOST = '127.0.0.1';
const UDP = 42877;
const discovery = { udpPort: UDP, targets: [HOST], timeout: 400 };

(async () => {
  const store = createStore(f('hub.json'));
  store.createTeam({ teamName: 'Dev', name: 'Admin', username: 'admin', password: 'secret1' });
  let server = await net.startServer({ store, host: HOST, port: 0, udpPort: UDP });
  const admin = createClient({ file: f('admin.json'), store });
  admin.useHost();
  await admin.login('admin', 'secret1');
  const code = admin.state().code;

  await admin.accountAction('saveUser', { username: 'ali', name: 'Ali', password: 'ali-pass' });
  await admin.accountAction('saveUser', { username: 'sara', name: 'Sara', password: 'sara-pass' });
  const uid = (n) => admin.state().data.users.find((u) => u.username === n).id;
  const projectId = await admin.queue('project.save', null, { name: 'CRM', memberIds: [uid('ali')] });

  const assigned = [];
  const makeAli = () => createClient({ file: f('ali.json'), discovery, onAssigned: (t) => assigned.push(...t) });
  let ali = makeAli();
  await assert.rejects(ali.join('AAAA-AAAA-AAAA'), /code/i);
  await ali.join(code);
  await assert.rejects(ali.login('ali', 'nope'), /Wrong/);
  await ali.login('ali', 'ali-pass');
  assert.deepStrictEqual(ali.state().data.projects.map((p) => p.name), ['CRM']);

  const sara = createClient({ file: f('sara.json'), discovery });
  await sara.join(code);
  await sara.login('sara', 'sara-pass');
  assert.strictEqual(sara.state().data.projects.length, 0, 'not a member');

  const given = await admin.queue('task.create', null, { title: 'Fix login', assigneeId: uid('ali'), projectId });
  await ali.sync();
  assert.deepStrictEqual(assigned.map((t) => t.title), ['Fix login']);
  await sara.sync();
  assert.strictEqual(sara.state().data.tasks.length, 0, 'cannot see others tasks');

  // permissions
  await ali.queue('task.update', given, { title: 'hacked', status: 'doing', assigneeId: uid('sara') });
  let t = store.exportData().tasks.find((x) => x.id === given);
  assert.strictEqual(t.title, 'Fix login');
  assert.strictEqual(t.status, 'doing');
  assert.strictEqual(t.assigneeId, uid('ali'));
  await ali.queue('task.delete', given);
  assert.ok(store.exportData().tasks.some((x) => x.id === given), 'employee cannot delete assigned task');
  assert.match(ali.state().problem, /admin/);
  await sara.queue('task.update', given, { status: 'done' });
  assert.strictEqual(store.exportData().tasks.find((x) => x.id === given).status, 'doing');
  await assert.rejects(sara.accountAction('saveUser', { username: 'x1', password: 'abcdef' }), /admin/i);
  await sara.queue('task.create', null, { title: 'Sneaky', assigneeId: uid('ali') });
  assert.strictEqual(store.exportData().tasks.find((x) => x.title === 'Sneaky').assigneeId, uid('sara'));

  // hub goes away: employee keeps working, even after an app restart
  const port = server.port;
  await server.close();
  await ali.sync();
  assert.strictEqual(ali.state().online, false);
  const own = await ali.queue('task.create', null, { title: 'Offline idea' });
  await ali.queue('task.update', given, { status: 'done' });
  ali = makeAli();
  ali.logout();
  await assert.rejects(ali.login('ali', 'wrong'), /Offline/);
  await ali.login('ali', 'ali-pass');
  assert.strictEqual(ali.state().pending, 2);
  assert.strictEqual(ali.state().data.tasks.length, 2);
  // meanwhile the admin assigns more work
  await admin.queue('task.create', null, { title: 'While you were away', assigneeId: uid('ali') });
  await admin.queue('task.update', given, { priority: 'high' });

  // hub returns on a different port: found again automatically
  server = await net.startServer({ store, host: HOST, port: 0, udpPort: UDP });
  assert.notStrictEqual(server.port, 0);
  assigned.length = 0;
  await ali.sync();
  assert.strictEqual(ali.state().online, true);
  assert.strictEqual(ali.state().pending, 0);
  assert.deepStrictEqual(assigned.map((x) => x.title), ['While you were away']);
  t = store.exportData().tasks.find((x) => x.id === given);
  assert.deepStrictEqual([t.status, t.priority], ['done', 'high'], 'both offline and admin edits survive');
  assert.ok(store.exportData().tasks.some((x) => x.id === own));
  await ali.sync();
  assert.strictEqual(store.exportData().tasks.filter((x) => x.title === 'Offline idea').length, 1, 'no duplicates');

  // security
  const traffic = JSON.stringify({ x: 1, password: 'ali-pass' });
  const key = secure.sharedKey(secure.generateKeys().privateKey, store.info().publicKey);
  assert.ok(!JSON.stringify(secure.encrypt(key, traffic, 'request')).includes('ali-pass'));
  await assert.rejects(net.request({ host: HOST, port: server.port }, secure.generateKeys().publicKey, 'login', { username: 'ali', password: 'ali-pass' }), net.Unreachable);
  assert.ok(!fs.readFileSync(f('hub.json'), 'utf8').includes('ali-pass'));
  assert.ok(!fs.readFileSync(f('ali.json'), 'utf8').includes('ali-pass'));
  assert.throws(() => store.handle('constructor', {}), /Unknown action/);

  // disabling an account signs that PC out
  await admin.accountAction('saveUser', { id: uid('sara'), active: false });
  await sara.sync();
  assert.strictEqual(sara.state().signedIn, false);
  await assert.rejects(admin.accountAction('saveUser', { id: uid('admin'), active: false }), /admin/i);

  // backup and restore to a new hub PC keeps the same team code
  const restored = createStore(f('hub2.json'));
  restored.importData(store.exportData());
  assert.strictEqual(secure.teamCode(restored.info().publicKey), code);
  for (let i = 0; i < 5; i++) assert.throws(() => restored.handle('login', { username: 'ali', password: 'x' }));
  assert.throws(() => restored.handle('login', { username: 'ali', password: 'ali-pass' }), /Too many/);

  await server.close();
  assert.ok(port > 0);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('team: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
