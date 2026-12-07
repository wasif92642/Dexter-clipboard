// Encrypted request/response without certificates.
// The hub has a long-term X25519 key. Its short fingerprint is the "team code" that
// people type when joining, so a PC only ever talks to the real hub. Every request
// uses a fresh client key, so team members can't read each other's traffic.
const crypto = require('crypto');

const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  return { publicKey: publicKey.toString('base64'), privateKey: privateKey.toString('base64') };
}

function teamCode(publicKey) {
  const hash = crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest();
  let code = '';
  for (let i = 0; i < 12; i++) code += B32[hash[i] % 32];
  return code.match(/.{4}/g).join('-');
}
const normalizeCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function sharedKey(privateKey, publicKey) {
  const secret = crypto.diffieHellman({
    privateKey: crypto.createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' }),
    publicKey: crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
  });
  return Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(0), 'dexter-team-v1', 32));
}

function encrypt(key, value, direction) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(direction));
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function decrypt(key, box, direction) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'), { authTagLength: 16 });
  d.setAAD(Buffer.from(direction));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('base64')) {
  return { salt, hash: crypto.scryptSync(String(password), salt, 32).toString('base64') };
}
function checkPassword(password, record) {
  const a = Buffer.from(hashPassword(password, record.salt).hash, 'base64');
  const b = Buffer.from(record.hash, 'base64');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { generateKeys, teamCode, normalizeCode, sharedKey, encrypt, decrypt, hashPassword, checkPassword };
