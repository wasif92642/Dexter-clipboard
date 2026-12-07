// Logic test with a fake xdotool/xprop - runs on any OS and sends no input.
const assert = require('assert');
const { createLinuxHelper } = require('../../src/platform/linux-helper');

function fake({ wmClass = 'gedit', activateWorks = true, missing = false } = {}) {
  const calls = [];
  let active = '100';
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (missing) throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
    if (args[0] === 'getactivewindow') return active;
    if (args[0] === 'windowactivate') { if (activateWorks) active = args[2]; return ''; }
    if (cmd === 'xprop') return `WM_CLASS(STRING) = "${wmClass}", "${wmClass}"`;
    return '';
  };
  return { exec, calls, switchTo: (id) => { active = id; } };
}
const x11 = { XDG_SESSION_TYPE: 'x11' };

(async () => {
  let f = fake(); let h = createLinuxHelper({ exec: f.exec, env: x11 });
  await h.send('save'); f.switchTo('999');
  assert.strictEqual(await h.send('paste'), 'pasted');
  assert.ok(f.calls.includes('xdotool key --clearmodifiers ctrl+v'));

  f = fake({ wmClass: 'gnome-terminal-server' }); h = createLinuxHelper({ exec: f.exec, env: x11 });
  await h.send('save'); await h.send('paste');
  assert.ok(f.calls.includes('xdotool key --clearmodifiers ctrl+shift+v'));

  f = fake({ activateWorks: false }); h = createLinuxHelper({ exec: f.exec, env: x11 });
  await h.send('save'); f.switchTo('999');
  assert.strictEqual(await h.send('paste'), 'nofocus');
  assert.ok(!f.calls.some((c) => c.startsWith('xdotool key')), 'must not type into the wrong window');

  f = fake(); h = createLinuxHelper({ exec: f.exec, env: x11 });
  assert.strictEqual(await h.send('paste'), 'nofocus'); // nothing saved yet

  f = fake(); h = createLinuxHelper({ exec: f.exec, env: { XDG_SESSION_TYPE: 'wayland' } });
  assert.strictEqual(await h.send('paste'), 'nofocus');
  assert.strictEqual(f.calls.length, 0);

  f = fake({ missing: true }); h = createLinuxHelper({ exec: f.exec, env: x11 });
  assert.strictEqual(await h.send('save'), 'xdotool-missing');

  console.log('linux helper: all checks passed');
})().catch((e) => { console.error(e.message); process.exit(1); });
