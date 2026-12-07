// Logic test with a fake gsettings - changes nothing on this machine.
const assert = require('assert');
const { isGnome, toGnomeBinding, parseList, syncGnomeShortcuts } = require('../../src/platform/gnome-shortcuts');

const settings = {
  shortcutHistory: 'CommandOrControl+Alt+V', shortcutPinned: 'CommandOrControl+Alt+P',
  shortcutNote: 'CommandOrControl+Alt+N', shortcutTasks: 'CommandOrControl+Alt+K',
  shortcutTools: 'CommandOrControl+Alt+U', quickPastePinned: true,
};
const OTHER = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/';

function fake(initial) {
  const store = { list: initial, sets: [] };
  const exec = async (args) => {
    if (args[0] === 'get') return store.list;
    store.sets.push(args);
    if (args[2] === 'custom-keybindings') store.list = args[3];
    return '';
  };
  return { store, exec };
}

(async () => {
  assert.strictEqual(toGnomeBinding('CommandOrControl+Alt+V'), '<Control><Alt>v');
  assert.strictEqual(toGnomeBinding('Super+Shift+Space'), '<Super><Shift>space');
  assert.deepStrictEqual(parseList('@as []'), []);
  assert.strictEqual(parseList('garbage'), null);
  assert.ok(isGnome({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }));
  assert.ok(isGnome({ XDG_CURRENT_DESKTOP: 'Unity', ORIGINAL_XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }));
  assert.ok(!isGnome({ XDG_CURRENT_DESKTOP: 'KDE' }));

  const f = fake(`['${OTHER}']`);
  assert.strictEqual(await syncGnomeShortcuts(settings, f.exec), 14);
  let paths = parseList(f.store.list);
  assert.strictEqual(paths.length, 15);
  assert.ok(paths.includes(OTHER), "user's own shortcut must be kept");
  assert.ok(f.store.sets.some((a) => a[2] === 'command' && a[3] === "'/usr/bin/dexter-clipboard --show=all'"));
  assert.ok(f.store.sets.some((a) => a[2] === 'binding' && a[3] === "'<Control><Alt>1'"));
  assert.ok(f.store.sets.every((a) => !a[1].includes('custom0')), "must not edit the user's shortcut");

  // running again doesn't duplicate; turning quick paste off removes those nine
  await syncGnomeShortcuts(settings, f.exec);
  assert.strictEqual(parseList(f.store.list).length, 15);
  await syncGnomeShortcuts({ ...settings, quickPastePinned: false }, f.exec);
  paths = parseList(f.store.list);
  assert.strictEqual(paths.length, 6);
  assert.ok(paths.includes(OTHER));

  const bad = fake('something unexpected');
  await assert.rejects(syncGnomeShortcuts(settings, bad.exec));
  assert.strictEqual(bad.store.sets.length, 0, 'must not write when the list is unreadable');

  console.log('gnome shortcuts: all checks passed');
})().catch((e) => { console.error(e.message); process.exit(1); });
