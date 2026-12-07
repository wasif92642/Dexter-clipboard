// "Anytime access": the user of this PC lets admins connect without being asked each
// time. Kept in its own file, deliberately outside settings and backups, so it can
// only be switched on at this PC and never arrives by restoring a file.
const fs = require('fs');
const path = require('path');

function createAnytimeAccess(dataDir) {
  const file = path.join(dataDir, 'remote-access.json');
  let value = null;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}

  function off() {
    value = null;
    fs.rmSync(file, { force: true });
  }

  return {
    // only for the team account that switched it on
    for: (userId) => (value && value.userId === userId ? value : null),
    get isOn() { return !!value; },
    on(userId, control) {
      value = { userId, control: !!control, since: Date.now() };
      fs.writeFileSync(file, JSON.stringify(value));
    },
    off,
  };
}

module.exports = { createAnytimeAccess };
