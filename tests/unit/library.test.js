const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLibrary } = require('../../src/core/library');
const { writeBackup, restoreBackup, isBackupDue } = require('../../src/core/backup');
const { applyTransform } = require('../../src/core/transforms');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-lib-'));
const text = (value) => () => ({ type: 'text', text: value });

test('copies are de-duplicated, limited, and pinned items are kept', () => {
  const lib = createLibrary(tmp());
  lib.updateSettings({ maxItems: 10 });
  lib.capture('a', text('a'));
  lib.togglePin(lib.items[0].id);
  for (let i = 0; i < 20; i++) lib.capture('h' + i, text('t' + i));
  lib.capture('h15', text('t15'));
  assert.strictEqual(lib.items[0].text, 't15');
  assert.strictEqual(lib.items.length, 11);
  assert.strictEqual(lib.pinned()[0].text, 'a');
  lib.clearHistory();
  assert.deepStrictEqual(lib.items.map((i) => i.text), ['a']);
});

test('pinned items can be reordered', () => {
  const lib = createLibrary(tmp());
  lib.saveText({ text: 'one', pinned: true });
  lib.saveText({ text: 'two', pinned: true });
  lib.movePin(lib.pinned()[1].id, -1);
  assert.deepStrictEqual(lib.pinned().map((i) => i.text), ['two', 'one']);
});

test('backup then restore into an empty PC, without duplicates', async () => {
  const dir = tmp();
  const a = createLibrary(tmp());
  assert.strictEqual(isBackupDue(a), false);
  a.updateSettings({ backupDir: dir });
  a.saveText({ text: 'snippet', label: 'sig', pinned: true });
  a.capture('img:1', () => ({ type: 'image', img: a.saveImage(Buffer.from('png-bytes')), w: 1, h: 1 }));
  a.addNote({ id: 'n1', text: 'note', color: 'green', open: true, updatedAt: 1 });
  assert.strictEqual(isBackupDue(a), true);
  const file = await writeBackup(a, { team: { tasks: [] } });
  assert.strictEqual(isBackupDue(a), false);

  const b = createLibrary(tmp());
  assert.deepStrictEqual(restoreBackup(b, file), { addedItems: 2, addedNotes: 1 });
  assert.deepStrictEqual(restoreBackup(b, file), { addedItems: 0, addedNotes: 0 });
  assert.strictEqual(b.pinned()[0].label, 'sig');
  assert.strictEqual(fs.readFileSync(b.imagePath(b.items.find((i) => i.type === 'image').img), 'utf8'), 'png-bytes');
  assert.strictEqual(b.notes[0].open, false);
});

test('paste-as transforms', () => {
  assert.strictEqual(applyTransform('hello world', 'title'), 'Hello World');
  assert.strictEqual(applyTransform(' a\n  b ', 'oneline'), 'a b');
  assert.strictEqual(applyTransform('{bad', 'json'), '{bad');
});
