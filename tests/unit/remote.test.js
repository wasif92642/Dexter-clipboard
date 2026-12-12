const test = require('node:test');
const assert = require('node:assert');
const { createBroker, REQUEST_LIFE } = require('../../src/team/remote-broker');
const { changesByOthers } = require('../../src/team/client');
const { parseInput, onDesktop, windowsCommand, xdotoolArgs, KEYS } = require('../../src/core/remote-input');
const { createAnytimeAccess } = require('../../src/core/anytime-access');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function setup() {
  const users = [
    { id: 'a', name: 'Admin', role: 'admin', active: true },
    { id: 'm', name: 'Ali', role: 'employee', active: true },
    { id: 'n', name: 'Sara', role: 'employee', active: true },
  ];
  const log = [];
  let time = 1_000_000;
  const broker = createBroker({
    findUser: (id) => users.find((u) => u.id === id),
    listUsers: () => users,
    record: (e) => log.push(e),
    fail: (message) => { throw new Error(message); },
    now: () => time,
  });
  const as = (id, op, args = {}) => broker.handle(users.find((u) => u.id === id), { op, ...args });
  const online = () => users.forEach((u) => as(u.id, 'poll'));
  online();
  return { as, online, log, broker, later: (ms) => { time += ms; } };
}

test('only an admin can ask, and only the person asked can accept', () => {
  const { as } = setup();
  assert.throws(() => as('m', 'request', { to: 'n' }), /admin/);
  assert.throws(() => as('m', 'share', { to: 'n' }), /admin/);
  const { sessionId } = as('a', 'request', { to: 'm', control: true });
  assert.strictEqual(as('m', 'poll').messages[0].type, 'request');
  assert.throws(() => as('a', 'answer', { sessionId, accept: true }), /not for you/);
  assert.throws(() => as('n', 'answer', { sessionId, accept: true }), /not for you/);
  assert.throws(() => as('a', 'signal', { sessionId, data: {} }), /No such session/, 'nothing passes before consent');
});

test('the person sharing decides about control, never more than was asked', () => {
  const { as } = setup();
  let { sessionId } = as('a', 'request', { to: 'm', control: true });
  assert.strictEqual(as('m', 'answer', { sessionId, accept: true, control: false }).control, false);
  as('a', 'end', { sessionId });
  ({ sessionId } = as('a', 'request', { to: 'm', control: false }));
  assert.strictEqual(as('m', 'answer', { sessionId, accept: true, control: true }).control, false);
  as('a', 'end', { sessionId });
  ({ sessionId } = as('m', 'share', { to: 'a', control: false }));
  assert.strictEqual(as('a', 'answer', { sessionId, accept: true, control: true }).control, false, 'viewer cannot add control');
});

test('signals reach only the other side; outsiders are refused', () => {
  const { as, log } = setup();
  const { sessionId } = as('a', 'request', { to: 'm' });
  as('m', 'answer', { sessionId, accept: true });
  as('m', 'signal', { sessionId, data: { sdp: 'x' } });
  assert.deepStrictEqual(as('a', 'poll').messages.map((x) => x.type), ['accepted', 'signal']);
  assert.throws(() => as('n', 'signal', { sessionId, data: {} }), /No such session/);
  as('n', 'end', { sessionId });
  as('m', 'signal', { sessionId, data: {} }); // still running
  as('m', 'end', { sessionId });
  assert.strictEqual(as('a', 'poll').messages.pop().type, 'ended');
  assert.strictEqual(log[0].outcome, 'ended');
});

test('declined, unanswered and offline cases', () => {
  const { as, online, later, log, broker } = setup();
  let { sessionId } = as('a', 'request', { to: 'm' });
  assert.throws(() => as('a', 'request', { to: 'n' }), /already/);
  as('m', 'answer', { sessionId, accept: false });
  assert.strictEqual(log.pop().outcome, 'declined');
  ({ sessionId } = as('a', 'request', { to: 'm' }));
  later(REQUEST_LIFE + 1);
  online();
  assert.throws(() => as('m', 'answer', { sessionId, accept: true }), /no longer/);
  assert.strictEqual(log.pop().outcome, 'not answered');
  later(60_000);
  assert.throws(() => as('a', 'request', { to: 'm' }), /not online/);
  online();
  as('a', 'request', { to: 'm' });
  broker.drop('m');
  assert.strictEqual(log.pop().outcome, 'account changed');
});

test('input from the network is checked before it is used', () => {
  assert.deepStrictEqual(parseInput({ type: 'move', x: 2, y: -1 }), { type: 'move', x: 1, y: 0 });
  for (const bad of [null, 'x', { type: 'exec' }, { type: 'move', x: '1; calc', y: 0 }, { type: 'down', x: 0, y: 0, button: 7 },
    { type: 'keydown', code: 'constructor' }, { type: 'keydown', code: 'KeyA; rm' }, { type: 'wheel', steps: 'many' }]) {
    assert.strictEqual(parseInput(bad), null, JSON.stringify(bad));
  }
  assert.strictEqual(parseInput({ type: 'wheel', steps: 999 }).steps, 10);
  assert.strictEqual(windowsCommand({ type: 'down', x: 0.5, y: 1, button: 2 }), 'down 32768 65535 2');
  assert.strictEqual(windowsCommand({ type: 'keyup', code: 'KeyA' }), 'keyup 65');
  const screen = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepStrictEqual(xdotoolArgs({ type: 'down', x: 1, y: 1, button: 0 }, screen), ['mousemove', '1919', '1079', 'mousedown', '1']);
  assert.deepStrictEqual(xdotoolArgs({ type: 'keydown', code: 'Enter' }, screen), ['keydown', 'Return']);
  assert.strictEqual(KEYS.F12[0], 123);
});

test('a click lands on the shared monitor, also one left of the main screen', () => {
  const desktop = { x: -1280, y: 0, width: 3200, height: 1080 };
  const left = { x: -1280, y: 0, width: 1280, height: 1024, desktop };
  const main = { x: 0, y: 0, width: 1920, height: 1080, desktop };
  assert.deepStrictEqual(onDesktop({ type: 'move', x: 0, y: 0 }, left), { type: 'move', x: 0, y: 0 });
  assert.strictEqual(onDesktop({ type: 'move', x: 0, y: 0 }, main).x, 1280 / 3199);
  assert.strictEqual(onDesktop({ type: 'move', x: 1, y: 1 }, main).x, 1);
  assert.strictEqual(onDesktop({ type: 'move', x: 1, y: 1 }, left).y, 1023 / 1079);
  assert.deepStrictEqual(onDesktop({ type: 'keyup', code: 'KeyA' }, main), { type: 'keyup', code: 'KeyA' });
});

test('anytime access is remembered for one account only and can be switched off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-anytime-'));
  const access = createAnytimeAccess(dir);
  assert.strictEqual(access.for('m'), null);
  access.on('m', false);
  assert.strictEqual(createAnytimeAccess(dir).for('m').control, false, 'kept after restart');
  assert.strictEqual(access.for('n'), null, 'not for another account');
  assert.strictEqual(access.for(undefined), null);
  access.off();
  assert.strictEqual(createAnytimeAccess(dir).isOn, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('only admins see who allows anytime access, and the history says so', () => {
  const { as, log, later } = setup();
  as('m', 'poll', { unattended: true });
  const flag = (viewer) => as(viewer, 'poll').people.find((p) => p.id === 'm')?.anytime;
  assert.strictEqual(flag('a'), true);
  assert.notStrictEqual(flag('n'), true);
  const { sessionId } = as('a', 'request', { to: 'm' });
  as('m', 'answer', { sessionId, accept: true, unattended: true });
  as('a', 'end', { sessionId });
  assert.strictEqual(log[0].unattended, true);
  later(60_000);
  assert.strictEqual(flag('a'), false, 'not shown for a PC that is offline');
});

test('people hear about changes made by others', () => {
  const users = [{ id: 'a', name: 'Admin' }, { id: 'm', name: 'Ali' }];
  const task = { id: 't', title: 'Fix', status: 'doing', assigneeId: 'm', createdBy: 'a' };
  const make = (role, tasks, projects = []) => ({ me: { role }, users, tasks, projects });
  assert.deepStrictEqual(
    changesByOthers(make('admin', [task]), make('admin', [{ ...task, status: 'review' }]), 'a'),
    [{ title: "Ali's task is now In review", body: 'Fix' }],
  );
  assert.deepStrictEqual(changesByOthers(make('employee', [task]), make('employee', [task]), 'm'), []);
  assert.strictEqual(changesByOthers(make('employee', []), make('employee', [], [{ id: 'p', name: 'CRM', memberIds: ['m'] }]), 'm')[0].body, 'CRM');
});

test('a PC with requests switched off shows as online, not offline', () => {
  const { as } = setup();
  const ali = () => as('a', 'poll').people.find((p) => p.id === 'm');
  as('m', 'poll', { available: false, controllable: false });
  assert.deepStrictEqual([ali().online, ali().accepting, ali().viewOnly], [true, false, true]);
  assert.throws(() => as('a', 'request', { to: 'm' }), /switched off/);
  as('m', 'poll');
  assert.deepStrictEqual([ali().online, ali().accepting, ali().viewOnly], [true, true, false]);
});
