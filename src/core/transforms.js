// "Paste as…" text transforms. To add one, add an entry here: it appears in the right-click menu.
const lines = (t) => t.split(/\r?\n/);

const TRANSFORMS = {
  upper: ['UPPERCASE', (t) => t.toUpperCase()],
  lower: ['lowercase', (t) => t.toLowerCase()],
  title: ['Title Case', (t) => t.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase())],
  trim: ['Trimmed', (t) => t.trim()],
  oneline: ['Single line', (t) => t.replace(/\s*\r?\n\s*/g, ' ').trim()],
  noblank: ['Without blank lines', (t) => lines(t).filter((l) => l.trim()).join('\r\n')],
  json: ['Pretty JSON', (t) => JSON.stringify(JSON.parse(t), null, 2)],
  urlencode: ['URL-encoded', (t) => encodeURIComponent(t)],
  urldecode: ['URL-decoded', (t) => decodeURIComponent(t)],
};

// invalid input (bad JSON, bad URL escape) leaves the text unchanged
function applyTransform(text, key) {
  if (!Object.hasOwn(TRANSFORMS, key)) return text;
  try { return TRANSFORMS[key][1](text); } catch { return text; }
}

module.exports = { TRANSFORMS, applyTransform };
