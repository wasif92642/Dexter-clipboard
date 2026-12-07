// Recovery for a forgotten password. Run it on the hub (admin) PC, with the app closed:
//   node scripts/reset-password.js <username>
// It changes that one password. Team code, accounts, projects and tasks stay as they are.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const secure = require('../src/team/secure');
const { readJson, writeJson } = require('../src/team/files');

function dataFile() {
  const base = process.env.DEXTER_DATA_DIR || (process.platform === 'win32'
    ? path.join(process.env.APPDATA, 'Dexter Clipboard')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(require('os').homedir(), '.config'), 'Dexter Clipboard'));
  return path.join(base, 'team-server.json');
}

function resetPassword(file, username, password) {
  const db = readJson(file, null);
  if (!db) throw new Error('No team was found. Run this on the admin (hub) PC.');
  const user = db.users.find((u) => u.username === String(username).trim().toLowerCase());
  if (!user) throw new Error('No such account. Accounts: ' + db.users.map((u) => `${u.username} (${u.role})`).join(', '));
  if (password.length < 6) throw new Error('Password needs at least 6 characters.');
  fs.copyFileSync(file, file + '.before-reset');
  Object.assign(user, secure.hashPassword(password));
  // sign that account out everywhere
  for (const [token, id] of Object.entries(db.tokens)) if (id === user.id) delete db.tokens[token];
  writeJson(file, db);
}

function appRunning() {
  if (process.platform !== 'win32' || process.env.DEXTER_DATA_DIR) return false;
  return execFileSync('tasklist', ['/FI', 'IMAGENAME eq Dexter Clipboard.exe'], { encoding: 'utf8' }).includes('Dexter Clipboard');
}

// reads a line without showing it on screen
function askHidden(question) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) return reject(new Error('Run this in a terminal window so the password can be typed privately.'));
    process.stdout.write(question);
    let text = '';
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n' || c === '\u0003') {
          input.removeListener('data', onData);
          input.setRawMode(false);
          input.pause();
          process.stdout.write('\n');
          return c === '\u0003' ? reject(new Error('Cancelled.')) : resolve(text);
        }
        if (c === '\b' || c === '\u007f') text = text.slice(0, -1);
        else if (c >= ' ') text += c;
      }
    };
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.on('data', onData);
    input.resume();
  });
}

async function main() {
  const username = process.argv[2];
  if (!username) throw new Error('Usage: node scripts/reset-password.js <username>');
  if (appRunning()) throw new Error('Dexter Clipboard is running. Quit it first (tray icon, then Quit) and run this again.');
  const password = await askHidden('New password (at least 6 characters): ');
  if (password !== await askHidden('Type it again: ')) throw new Error('The two passwords did not match. Nothing was changed.');
  resetPassword(dataFile(), username, password);
  console.log('Password changed. Open Dexter Clipboard and sign in.');
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });

module.exports = { resetPassword };
