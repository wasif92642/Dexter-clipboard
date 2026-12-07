// Linux counterpart of paste-helper.ps1. Same commands ("save" | "restore" | "paste"),
// implemented with xdotool + xprop. Works on X11 sessions; on Wayland, other apps
// can't be controlled, so auto-paste is skipped and the item stays on the clipboard.
const { execFile } = require('child_process');

const TERMINALS = /terminal|konsole|xterm|kitty|alacritty|terminator|tilix|wezterm|urxvt|ptyxis|guake|yakuake/i;

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 2000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())));
});

function createLinuxHelper({ exec = run, env = process.env } = {}) {
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY;
  let target = '';

  const activeWindow = () => exec('xdotool', ['getactivewindow']);

  // Terminals use Ctrl+Shift+V for paste
  async function pasteKey(id) {
    try {
      return TERMINALS.test(await exec('xprop', ['-id', id, 'WM_CLASS'])) ? 'ctrl+shift+v' : 'ctrl+v';
    } catch { return 'ctrl+v'; }
  }

  async function focus() {
    if (!target) return false;
    try {
      await exec('xdotool', ['windowactivate', '--sync', target]);
      return (await activeWindow()) === target;
    } catch { return false; }
  }

  return {
    wayland,
    start() {},
    stop() {},
    async send(cmd) {
      if (wayland) return 'nofocus';
      try {
        if (cmd === 'save') { target = ''; target = await activeWindow(); return 'saved'; }
        if (cmd === 'restore') return `restored:${await focus()}`;
        if (cmd === 'paste') {
          // Never send Ctrl+V into a window the user didn't come from
          if (!(await focus())) return 'nofocus';
          await exec('xdotool', ['key', '--clearmodifiers', await pasteKey(target)]);
          return 'pasted';
        }
        return 'unknown';
      } catch (e) {
        return e.code === 'ENOENT' ? 'xdotool-missing' : 'error';
      }
    },
  };
}

module.exports = { createLinuxHelper };
