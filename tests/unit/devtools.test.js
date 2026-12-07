const test = require('node:test');
const assert = require('node:assert');
const { listTools, runTool } = require('../../src/core/devtools');

const out = (id, input) => {
  const r = runTool(id, input);
  assert.ok(r.ok, `${id}: ${r.error}`);
  return r.output;
};

test('every tool is listed with a group and label', () => {
  for (const t of listTools()) assert.ok(t.id && t.group && t.label);
});

test('JSON, encoding and decoding', () => {
  assert.strictEqual(out('json-format', '{"a":1}'), '{\n  "a": 1\n}');
  assert.strictEqual(out('json-minify', '{ "a": [1, 2] }'), '{"a":[1,2]}');
  assert.strictEqual(out('b64-decode', out('b64-encode', 'héllo ✓')), 'héllo ✓');
  assert.strictEqual(out('url-decode', out('url-encode', 'a b&c')), 'a b&c');
  assert.strictEqual(out('html-unescape', out('html-escape', '<a href="x">&</a>')), '<a href="x">&</a>');
  assert.deepStrictEqual(JSON.parse(out('query', 'https://x.test/p?a=1&a=2&b=%20')).params, { a: ['1', '2'], b: ' ' });
});

test('JWT is decoded and marked expired and unverified', () => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const text = out('jwt', `Bearer ${part({ alg: 'HS256' })}.${part({ sub: '7', exp: 1 })}.sig`);
  assert.match(text, /"sub": "7"/);
  assert.match(text, /EXPIRED/);
  assert.match(text, /NOT verified/);
});

test('converters', () => {
  assert.match(out('timestamp', '0'), /UTC: +1970-01-01T00:00:00\.000Z/);
  assert.match(out('timestamp', '1700000000000'), /Seconds: 1700000000\n/);
  assert.strictEqual(out('color', '#2F6BFF').split('\n')[1], 'rgb(47, 107, 255)');
  assert.strictEqual(out('color', 'rgb(255,0,0)'), '#ff0000\nrgb(255, 0, 0)\nhsl(0, 100%, 50%)');
  assert.match(out('number', '0xff'), /Decimal: 255\n/);
});

test('case conversion and line tools', () => {
  assert.strictEqual(out('snake', 'userID List\nHTTPServer'), 'user_id_list\nhttp_server');
  assert.strictEqual(out('camel', 'first_name'), 'firstName');
  assert.strictEqual(out('constant', 'maxRetryCount'), 'MAX_RETRY_COUNT');
  assert.strictEqual(out('sql-in', "12\nO'Brien\n007"), "(12, 'O''Brien', '007')");
  assert.strictEqual(out('unique', 'b\na\nb'), 'b\na');
  assert.strictEqual(out('sort', 'item10\nitem2'), 'item2\nitem10');
});

test('generators and hashes', () => {
  assert.match(out('uuid'), /^[0-9a-f-]{36}$/);
  assert.strictEqual(out('password').length, 20);
  assert.notStrictEqual(out('secret'), out('secret'));
  assert.strictEqual(out('sha256', 'abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('bad input gives a message, not a crash', () => {
  for (const [id, input] of [['json-format', '{bad'], ['jwt', 'abc'], ['b64-decode', '@@'], ['url-decode', '%'], ['color', 'red'], ['number', '1.5'], ['constructor', 'x']]) {
    const r = runTool(id, input);
    assert.strictEqual(r.ok, false, id);
    assert.ok(r.error);
  }
});
