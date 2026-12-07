// The relay on this PC's loopback address: a hub and a member that cannot see each other
// on the "office network" (nothing answers discovery) reach each other through it.
// tests/fixtures holds a throwaway certificate used only here.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRelay, relayLink, turnLogin, teamCode } = require('../../relay/server');
const { parseLink, call, connectHub } = require('../../src/team/relay');
const { createStore } = require('../../src/team/store');
const { createClient } = require('../../src/team/client');
const net = require('../../src/team/network');
const secure = require('../../src/team/secure');

const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name));
const cert = fixture('relay-test-cert.pem');
const tls = { cert, key: fixture('relay-test-key.pem') };
const accessKey = crypto.randomBytes(24).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (check()) return; await sleep(100); }
  throw new Error('never happened: ' + what);
};

test('team work through the relay', { timeout: 60_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-relay-'));
  const relay = createRelay({ tls, accessKey, turnSecret: 'turn-secret', publicHost: '127.0.0.1', hold: 500, replyLimit: 3000 });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  const text = relayLink({ host: '127.0.0.1', port: relay.address().port, key: accessKey, cert });
  const link = parseLink(text);

  const store = createStore(path.join(dir, 'hub.json'));
  store.createTeam({ teamName: 'Dev', name: 'Admin', username: 'admin', password: 'admin-pass' });
  const code = secure.normalizeCode(secure.teamCode(store.info().publicKey));
  const nobody = { udpPort: 42977, targets: ['127.0.0.1'] };
  const admin = createClient({ file: path.join(dir, 'admin.json'), store, discovery: nobody });
  admin.useHost();
  await admin.login('admin', 'admin-pass');
  await admin.accountAction('saveUser', { username: 'ali', name: 'Ali', password: 'ali-pass' });
  store.setRelay(text);
  let hub = null;
  t.after(() => { hub?.stop(); relay.closeAllConnections(); relay.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  await t.test('the link and certificate are checked', async () => {
    assert.strictEqual(teamCode(store.info().publicKey), code, 'relay and app agree on the team code');
    assert.strictEqual(parseLink('dexter-relay://host:1/short/abc'), null);
    await assert.rejects(call({ ...link, key: 'x'.repeat(32) }, '/info'), /Wrong relay key/);
    await assert.rejects(call({ ...link, pin: '0'.repeat(64) }, '/info'), /does not match/);
    await assert.rejects(call(link, `/team/${code}/info`), /not connected/);
  });

  await t.test('only the owner of the team key can be its hub', async () => {
    const other = secure.generateKeys();
    const body = JSON.stringify({ teamName: 'Fake', publicKey: store.info().publicKey, replies: [] });
    await assert.rejects(call(link, '/hub/poll', { body, headers: { 'x-hub-code': code, 'x-hub-proof': 'f'.repeat(64) } }), /Not the hub/);
    await assert.rejects(call(link, '/hub/poll', { body: JSON.stringify({ publicKey: other.publicKey }), headers: { 'x-hub-code': code } }), /Not the hub/);
  });

  hub = connectHub({ link, store, answer: (box) => net.answerRequest(store, box, { outside: true }), retry: 200 });
  await until(() => hub.status === 'connected', 'hub connected');

  const member = createClient({ file: path.join(dir, 'ali.json'), discovery: nobody });

  await t.test('a member outside joins, signs in and exchanges tasks', async () => {
    await assert.rejects(member.join('AAAA-AAAA-AAAA', text), /not connected/);
    await member.join(secure.teamCode(store.info().publicKey), text);
    await member.login('ali', 'ali-pass');
    assert.strictEqual(member.state().via, 'relay');
    assert.strictEqual(member.state().data.me.name, 'Ali');
    assert.strictEqual(member.state().data.relay, text);

    const ali = member.state().data.me.id;
    await admin.queue('task.create', undefined, { title: 'From the office', assigneeId: ali });
    await member.sync();
    assert.ok(member.state().data.tasks.some((x) => x.title === 'From the office'));
    await member.queue('task.create', undefined, { title: 'From home' });
    await admin.sync();
    assert.ok(admin.state().data.tasks.some((x) => x.title === 'From home'));
  });

  await t.test('screen requests are marked as outside; file sharing is refused', async () => {
    assert.strictEqual(await member.files({ op: 'poll' }), null);
    await member.remote({ op: 'poll' });
    await admin.remote({ op: 'poll' });
    await admin.remote({ op: 'request', to: member.state().data.me.id });
    const { messages } = await member.remote({ op: 'poll' });
    assert.deepStrictEqual([messages[0].type, messages[0].outside], ['request', true]);
  });

  await t.test('a recorded or old request cannot be used again', () => {
    const keys = secure.generateKeys();
    const key = secure.sharedKey(keys.privateKey, store.info().publicKey);
    const box = (at) => JSON.stringify({ epk: keys.publicKey, ...secure.encrypt(key, { action: 'login', payload: { username: 'ali', password: 'ali-pass' }, at }, 'request') });
    const read = (a) => secure.decrypt(key, a.body, 'response');
    const sealed = box(Date.now());
    assert.strictEqual(read(net.answerRequest(store, sealed, { outside: true })).ok, true);
    assert.match(read(net.answerRequest(store, sealed, { outside: true })).error, /already used/);
    assert.match(read(net.answerRequest(store, box(Date.now() - 3600_000), { outside: true })).error, /date and time/);
  });

  await t.test('TURN logins are short-lived and match what coturn expects', async () => {
    const { iceServers } = await call(link, '/turn');
    const { username, credential } = iceServers[1];
    assert.ok(Number(username.split(':')[0]) > Date.now() / 1000);
    assert.strictEqual(credential, crypto.createHmac('sha1', 'turn-secret').update(username).digest('base64'));
    assert.strictEqual(turnLogin('s', 0).username, '43200:dexter');
  });

  await t.test('work is kept while the hub is away and sent afterwards', async () => {
    hub.stop();
    relay.closeAllConnections();
    await member.queue('task.create', undefined, { title: 'While away' });
    assert.strictEqual(member.state().online, false);
    assert.strictEqual(member.state().pending, 1);
    hub = connectHub({ link, store, answer: (box) => net.answerRequest(store, box, { outside: true }), retry: 200 });
    await until(() => hub.status === 'connected', 'hub back');
    await member.sync();
    assert.strictEqual(member.state().pending, 0);
    await admin.sync();
    assert.ok(admin.state().data.tasks.some((x) => x.title === 'While away'));
  });
});
