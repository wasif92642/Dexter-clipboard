// Developer tools shown on the popup's Tools tab. Everything runs on this PC.
// To add a tool, add one entry to TOOLS (and a test in tests/unit/devtools.test.js).
const crypto = require('crypto');

const lines = (t) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const json = (value) => JSON.stringify(value, null, 2);
const need = (t) => { if (!t.trim()) throw new Error('Type or paste some input first.'); return t.trim(); };

// "userID_list-2" -> ['user', 'id', 'list', '2']
const words = (line) => line
  .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
  .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => w.toLowerCase());
const capital = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const perLine = (fn) => (t) => need(t).split(/\r?\n/).map((l) => fn(words(l))).join('\n');

function base64Decode(text) {
  const clean = need(text).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw new Error('This is not Base64 text.');
  return Buffer.from(clean, 'base64').toString('utf8'); // accepts normal and URL-safe forms
}

function decodeJwt(text) {
  const parts = need(text).replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) throw new Error('A JWT has three parts separated by dots.');
  let header; let payload;
  try {
    [header, payload] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8')));
  } catch { throw new Error('Could not read this token.'); }
  const times = ['iat', 'nbf', 'exp']
    .filter((k) => typeof payload[k] === 'number')
    .map((k) => `${k}: ${new Date(payload[k] * 1000).toISOString()}${k === 'exp' && payload[k] * 1000 < Date.now() ? '  (EXPIRED)' : ''}`);
  return [`Header\n${json(header)}`, `Payload\n${json(payload)}`, times.join('\n'), 'Signature NOT verified.'].filter(Boolean).join('\n\n');
}

function timestamp(text) {
  const value = text.trim();
  let date;
  if (!value) date = new Date();
  else if (/^\d{1,11}$/.test(value)) date = new Date(Number(value) * 1000);   // seconds
  else if (/^\d{12,}$/.test(value)) date = new Date(Number(value));            // milliseconds
  else date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Not a timestamp or date I understand.');
  return [
    `Local:   ${date.toString()}`,
    `UTC:     ${date.toISOString()}`,
    `Seconds: ${Math.floor(date.getTime() / 1000)}`,
    `Millis:  ${date.getTime()}`,
  ].join('\n');
}

function color(text) {
  const value = need(text);
  let rgb;
  const hex = value.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  const triple = value.match(/^(?:rgb\()?\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)?$/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else if (triple) rgb = triple.slice(1).map(Number);
  if (!rgb || rgb.some((n) => n > 255)) throw new Error('Use #2f6bff or rgb(47, 107, 255).');
  const [r, g, b] = rgb.map((n) => n / 255);
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  const l = (max + min) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [
    '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join(''),
    `rgb(${rgb.join(', ')})`,
    `hsl(${Math.round((h * 60 + 360) % 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`,
  ].join('\n');
}

function numberBase(text) {
  const value = need(text).replace(/_/g, '');
  let n;
  try { n = BigInt(value); } catch { throw new Error('Use a whole number: 255, 0xff, 0o377 or 0b11111111.'); }
  return `Decimal: ${n}\nHex:     0x${n.toString(16)}\nOctal:   0o${n.toString(8)}\nBinary:  0b${n.toString(2)}`;
}

function randomPassword(length = 20) {
  const set = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*-_=+?';
  return Array.from({ length }, () => set[crypto.randomInt(set.length)]).join('');
}

const hash = (algorithm) => (t) => crypto.createHash(algorithm).update(t, 'utf8').digest('hex');
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// id: [group, label, run, { generator: true } when no input is needed]
const TOOLS = {
  'json-format': ['JSON', 'Format', (t) => json(JSON.parse(need(t)))],
  'json-minify': ['JSON', 'Minify', (t) => JSON.stringify(JSON.parse(need(t)))],
  'json-escape': ['JSON', 'As string', (t) => JSON.stringify(t)],
  'jwt': ['Decode', 'JWT', decodeJwt],
  'query': ['Decode', 'URL parts', (t) => {
    const url = new URL(need(t), 'http://relative.invalid');
    const params = {};
    for (const [k, v] of url.searchParams) params[k] = k in params ? [params[k], v].flat() : v;
    return json({ host: url.host === 'relative.invalid' ? '' : url.host, path: url.pathname, params });
  }],
  'b64-encode': ['Encode', 'Base64 encode', (t) => Buffer.from(t, 'utf8').toString('base64')],
  'b64-decode': ['Encode', 'Base64 decode', base64Decode],
  'url-encode': ['Encode', 'URL encode', (t) => encodeURIComponent(t)],
  'url-decode': ['Encode', 'URL decode', (t) => decodeURIComponent(need(t))],
  'html-escape': ['Encode', 'HTML escape', (t) => t.replace(/[&<>"']/g, (c) => ENTITIES[c])],
  'html-unescape': ['Encode', 'HTML unescape', (t) => t.replace(/&(amp|lt|gt|quot|#39);/g, (m) => Object.keys(ENTITIES).find((k) => ENTITIES[k] === m))],
  'timestamp': ['Convert', 'Timestamp', timestamp],
  'color': ['Convert', 'Colour', color],
  'number': ['Convert', 'Number base', numberBase],
  'uuid': ['Generate', 'UUID', () => crypto.randomUUID(), { generator: true }],
  'password': ['Generate', 'Password', () => randomPassword(), { generator: true }],
  'secret': ['Generate', 'Secret key', () => crypto.randomBytes(32).toString('hex'), { generator: true }],
  'sha256': ['Hash', 'SHA-256', hash('sha256')],
  'sha1': ['Hash', 'SHA-1', hash('sha1')],
  'md5': ['Hash', 'MD5', hash('md5')],
  'camel': ['Case', 'camelCase', perLine((w) => w.map((x, i) => (i ? capital(x) : x)).join(''))],
  'pascal': ['Case', 'PascalCase', perLine((w) => w.map(capital).join(''))],
  'snake': ['Case', 'snake_case', perLine((w) => w.join('_'))],
  'kebab': ['Case', 'kebab-case', perLine((w) => w.join('-'))],
  'constant': ['Case', 'CONSTANT_CASE', perLine((w) => w.join('_').toUpperCase())],
  'sort': ['Lines', 'Sort', (t) => lines(need(t)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join('\n')],
  'unique': ['Lines', 'Remove duplicates', (t) => [...new Set(lines(need(t)))].join('\n')],
  'sql-in': ['Lines', 'SQL IN list', (t) => `(${lines(need(t)).map((v) => (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(v) ? v : `'${v.replace(/'/g, "''")}'`)).join(', ')})`],
  'stats': ['Lines', 'Count', (t) => `Characters: ${t.length}\nWords: ${t.trim() ? t.trim().split(/\s+/).length : 0}\nLines: ${t ? t.split(/\r?\n/).length : 0}\nBytes (UTF-8): ${Buffer.byteLength(t)}`],
};

const MAX_INPUT = 2_000_000;

const listTools = () => Object.entries(TOOLS).map(([id, [group, label, , options]]) => ({ id, group, label, generator: !!options?.generator }));

function runTool(id, input = '') {
  if (!Object.hasOwn(TOOLS, id)) return { ok: false, error: 'Unknown tool.' };
  if (String(input).length > MAX_INPUT) return { ok: false, error: 'The input is too large.' };
  try {
    return { ok: true, output: TOOLS[id][2](String(input)) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { listTools, runTool };
