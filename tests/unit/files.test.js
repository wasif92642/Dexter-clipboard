// File sharing: real transfers over this PC's loopback address, in temporary folders.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { serveFiles, receiveFiles, listFiles, safeParts, isLanAddress } = require('../../src/team/file-transfer');
const { createFilesBroker, OFFER_LIFE } = require('../../src/team/files-broker');

const newKey = () => crypto.randomBytes(32).toString('base64');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-files-'));

// a folder with nested and empty files, plus one file larger than many chunks
function sample() {
  const dir = temp();
  fs.mkdirSync(path.join(dir, 'project', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'project', 'docs', 'note.txt'), 'hello');
  fs.writeFileSync(path.join(dir, 'project', 'empty'), '');
  fs.writeFileSync(path.join(dir, 'big.bin'), crypto.randomBytes(3 * 1024 * 1024 + 17));
  return dir;
}

async function offer(dir) {
  const list = await listFiles([path.join(dir, 'project'), path.join(dir, 'big.bin')]);
  const key = newKey();
  let done;
  const result = new Promise((resolve) => { done = resolve; });
  const server = await serveFiles({ files: list.files, key, host: '127.0.0.1', onDone: done });
  const get = (extra) => receiveFiles({ hosts: ['127.0.0.1'], port: server.port, key, expect: list, ...extra });
  return { list, server, get, result };
}

test('files and folders arrive unchanged and never overwrite anything', async () => {
  const source = sample();
  const folder = temp();
  fs.writeFileSync(path.join(folder, 'big.bin'), 'already here');
  const { list, get, result } = await offer(source);
  assert.strictEqual(list.count, 3);
  let progress = 0;
  const saved = await get({ folder, onProgress: (n) => { progress = n; } });
  assert.strictEqual(await result, null);
  assert.strictEqual(progress, list.size);
  assert.deepStrictEqual(saved.map((p) => path.basename(p)).sort(), ['big (2).bin', 'project']);
  assert.ok(fs.readFileSync(path.join(folder, 'big (2).bin')).equals(fs.readFileSync(path.join(source, 'big.bin'))));
  assert.strictEqual(fs.readFileSync(path.join(folder, 'project', 'docs', 'note.txt'), 'utf8'), 'hello');
  assert.strictEqual(fs.statSync(path.join(folder, 'project', 'empty')).size, 0);
  assert.strictEqual(fs.readFileSync(path.join(folder, 'big.bin'), 'utf8'), 'already here');
  assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['big (2).bin', 'big.bin', 'project'], 'no temporary files left');
});

test('a wrong key gets nothing; the right PC can still connect afterwards', async () => {
  const folder = temp();
  const { get, server } = await offer(sample());
  await assert.rejects(get({ folder, key: newKey() }));
  assert.deepStrictEqual(fs.readdirSync(folder), []);
  assert.strictEqual((await get({ folder })).length, 2);
  server.close();
});

test('files that differ from what was accepted are refused and leave nothing behind', async () => {
  const folder = temp();
  const { get, list, server, result } = await offer(sample());
  await assert.rejects(get({ folder, expect: { count: list.count, size: 5 } }), /do not match/);
  assert.ok(await result instanceof Error, 'sender is told');
  assert.deepStrictEqual(fs.readdirSync(folder), []);
  server.close();
});

test('a file that changes while sending fails on both sides and is removed', async () => {
  const source = sample();
  const folder = temp();
  const { get, server, result } = await offer(source);
  fs.appendFileSync(path.join(source, 'big.bin'), 'more');
  await assert.rejects(get({ folder }));
  assert.match((await result).message, /changed/);
  assert.deepStrictEqual(fs.readdirSync(folder), []);
  server.close();
});

test('names from another PC cannot escape the folder, and only the local network is used', async () => {
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a//b', '', '.', 5]) assert.strictEqual(safeParts(bad), null, String(bad));
  assert.deepStrictEqual(safeParts('C:\\Windows\\x'), ['C__Windows_x']);
  assert.deepStrictEqual(safeParts('a/con.txt/b. '), ['a', '_con.txt', 'b_']);
  for (const yes of ['127.0.0.1', '192.168.1.9', '10.0.0.4', '172.20.1.1', '::ffff:192.168.0.2']) assert.ok(isLanAddress(yes), yes);
  for (const no of ['8.8.8.8', '172.32.0.1', '100.64.0.1', 'example.com', '192.168.evil.com', '']) assert.ok(!isLanAddress(no), no);
  await assert.rejects(receiveFiles({ hosts: ['8.8.8.8'], port: 80, key: newKey(), expect: {}, folder: temp() }), /Could not reach/);
});

test('the hub passes valid offers to online team members only', () => {
  const users = [{ id: 'a', name: 'Admin', active: true }, { id: 'm', name: 'Ali', active: true }, { id: 'n', name: 'Sara', active: true }];
  let time = 1_000_000;
  const broker = createFilesBroker({
    findUser: (id) => users.find((u) => u.id === id), listUsers: () => users,
    fail: (message) => { throw new Error(message); }, now: () => time,
  });
  const as = (id, op, args = {}) => broker.handle(users.find((u) => u.id === id), { op, ...args });
  const good = { name: 'a.txt', count: 1, size: 5, key: newKey(), port: 5000, hosts: ['192.168.1.5'] };
  assert.throws(() => as('m', 'offer', { to: 'n', offer: good }), /not online/);
  as('n', 'poll');
  for (const bad of [{ ...good, hosts: ['8.8.8.8'] }, { ...good, port: 0 }, { ...good, key: 'x' }, { ...good, count: 0 }]) {
    assert.throws(() => as('m', 'offer', { to: 'n', offer: bad }), /not valid/);
  }
  const { transferId } = as('m', 'offer', { to: 'n', offer: { ...good, extra: 'dropped' } });
  const [message] = as('n', 'poll').messages;
  assert.deepStrictEqual([message.type, message.from, message.extra], ['offer', 'Ali', undefined]);
  as('a', 'close', { transferId }); // not their transfer
  assert.deepStrictEqual(as('m', 'poll').messages, []);
  as('n', 'close', { transferId });
  assert.strictEqual(as('m', 'poll').messages[0].reason, 'declined');
  time += OFFER_LIFE + 1;
  assert.throws(() => as('m', 'offer', { to: 'n', offer: good }), /not online/);
});
