const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../../src/team/store');
const { resetPassword } = require('../../scripts/reset-password');

test('a forgotten password can be reset without touching the rest of the team', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-reset-'));
  const file = path.join(dir, 'team-server.json');
  createStore(file).createTeam({ teamName: 'Dev', name: 'Lead', username: 'lead', password: 'first-pass' });
  createStore(file).handle('login', { username: 'lead', password: 'first-pass' });
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));

  assert.throws(() => resetPassword(file, 'nobody', 'second-pass'), /No such account.*lead \(admin\)/);
  assert.throws(() => resetPassword(file, 'lead', 'short'), /at least 6/);
  resetPassword(file, 'Lead', 'second-pass');

  const store = createStore(file);
  assert.throws(() => store.handle('login', { username: 'lead', password: 'first-pass' }), /Wrong username or password/);
  assert.ok(store.handle('login', { username: 'lead', password: 'second-pass' }).token);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(after.keys, before.keys, 'team code stays the same');
  assert.strictEqual(Object.keys(after.tokens).length, 1, 'old sign-ins are removed');
  fs.rmSync(dir, { recursive: true, force: true });
});
