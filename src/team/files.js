const fs = require('fs');
const crypto = require('crypto');

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
  return JSON.parse(text); // a damaged file must stop us, not be silently replaced by an empty one
}
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
const newId = () => crypto.randomBytes(9).toString('base64url');

module.exports = { readJson, writeJson, newId };
