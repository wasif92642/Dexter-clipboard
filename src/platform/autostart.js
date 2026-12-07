// "Start with Windows" / start at login on Linux.
const fs = require('fs');
const path = require('path');

function applyAutostart(app, enabled) {
  if (!app.isPackaged || process.env.DEXTER_TEST) return; // only register the installed app, never dev or test runs
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: !!enabled, args: ['--hidden'] });
    return;
  }
  // Electron has no login-item API on Linux, so use the standard XDG autostart folder
  const dir = path.join(app.getPath('appData'), 'autostart');
  const file = path.join(dir, 'dexter-clipboard.desktop');
  try {
    if (!enabled) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, [
      '[Desktop Entry]', 'Type=Application', 'Name=Dexter Clipboard',
      'Exec=/usr/bin/dexter-clipboard --hidden', 'Icon=dexter-clipboard',
      'X-GNOME-Autostart-enabled=true', '',
    ].join('\n'));
  } catch (e) { console.error('autostart failed', e); }
}

module.exports = { applyAutostart };
