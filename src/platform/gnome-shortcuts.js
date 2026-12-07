// On GNOME (Ubuntu), Wayland stops apps from grabbing global keys. So we register
// GNOME "custom keyboard shortcuts" that run `dexter-clipboard --show=...`; the
// running app receives those arguments. Other people's shortcuts are never touched.
const { execFile } = require('child_process');

const SCHEMA = 'org.gnome.settings-daemon.plugins.media-keys';
const BASE = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/';
const PREFIX = BASE + 'dexter-';
const CMD = '/usr/bin/dexter-clipboard';

const run = (args) => new Promise((resolve, reject) => {
  execFile('gsettings', args, { timeout: 5000 }, (err, out) => (err ? reject(err) : resolve(String(out).trim())));
});

const isGnome = (env = process.env) =>
  /gnome|unity/i.test(`${env.XDG_CURRENT_DESKTOP || ''}:${env.ORIGINAL_XDG_CURRENT_DESKTOP || ''}`);

const KEY_NAMES = {
  Space: 'space', Plus: 'plus', Enter: 'Return', Backspace: 'BackSpace', PageUp: 'Page_Up', PageDown: 'Page_Down',
  '-': 'minus', '=': 'equal', ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon', "'": 'apostrophe',
  '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '`': 'grave',
};
const MODS = { CommandOrControl: '<Control>', Control: '<Control>', Alt: '<Alt>', Shift: '<Shift>', Super: '<Super>' };

// "CommandOrControl+Alt+V" -> "<Control><Alt>v"
function toGnomeBinding(acc) {
  const parts = acc.split('+');
  const key = parts.pop();
  return parts.map((m) => MODS[m] || '').join('') + (KEY_NAMES[key] || (key.length === 1 ? key.toLowerCase() : key));
}

function wantedShortcuts(settings) {
  const list = [
    ['history', 'Dexter Clipboard: history', '--show=all', settings.shortcutHistory],
    ['pinned', 'Dexter Clipboard: pinned', '--show=pinned', settings.shortcutPinned],
    ['note', 'Dexter Clipboard: new sticky note', '--new-note', settings.shortcutNote],
    ['tasks', 'Dexter Clipboard: my tasks', '--show=tasks', settings.shortcutTasks],
    ['tools', 'Dexter Clipboard: developer tools', '--show=tools', settings.shortcutTools],
    ['files', 'Dexter Clipboard: send files', '--show=files', settings.shortcutFiles],
  ];
  if (settings.quickPastePinned) {
    for (let n = 1; n <= 9; n++) list.push([`pin${n}`, `Dexter Clipboard: pinned item ${n}`, `--paste-pin=${n}`, `CommandOrControl+Alt+${n}`]);
  }
  return list.filter((s) => s[3]).map(([id, name, arg, acc]) => ({
    path: `${PREFIX}${id}/`, name, command: `${CMD} ${arg}`, binding: toGnomeBinding(acc),
  }));
}

// Returns null if the output isn't understood, so we never overwrite the list blindly
function parseList(out) {
  const body = out.replace(/^@as\s+/, '').trim();
  if (!/^\[.*\]$/s.test(body)) return null;
  const paths = [...body.matchAll(/'([^']*)'/g)].map((m) => m[1]);
  if (!paths.length && body.slice(1, -1).trim()) return null;
  return paths;
}

const quote = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

async function syncGnomeShortcuts(settings, exec = run) {
  const current = parseList(await exec(['get', SCHEMA, 'custom-keybindings']));
  if (!current) throw new Error('Could not read the GNOME shortcut list');
  const wanted = wantedShortcuts(settings);
  for (const s of wanted) {
    const target = `${SCHEMA}.custom-keybinding:${s.path}`;
    for (const key of ['name', 'command', 'binding']) await exec(['set', target, key, quote(s[key])]);
  }
  const next = [...current.filter((p) => !p.startsWith(PREFIX)), ...wanted.map((s) => s.path)];
  await exec(['set', SCHEMA, 'custom-keybindings', next.length ? `[${next.map(quote).join(', ')}]` : '@as []']);
  return wanted.length;
}

module.exports = { isGnome, toGnomeBinding, parseList, syncGnomeShortcuts };
