// LAN transport: encrypted HTTP + UDP broadcast discovery (no IP addresses to type).
const http = require('http');
const dgram = require('dgram');
const os = require('os');
const secure = require('./secure');
const { ApiError } = require('./store');

const DEFAULT_PORT = 41878;
const DEFAULT_UDP = 41877;
const HELLO = 'DEXTER-TEAM-DISCOVER-1';
const MAX_BODY = 4 * 1024 * 1024;

// A request that came through the relay must be recent and never seen before, so a
// recorded one cannot be sent again. (Each request has its own fresh key, "epk".)
const FRESH = 10 * 60_000;
const used = new Map(); // epk -> time

// Opens one sealed request, runs it, seals the answer. outside = it came through the relay.
function answerRequest(store, text, { outside = false } = {}) {
  let key; let message; let epk;
  try {
    const box = JSON.parse(text);
    epk = String(box.epk);
    key = secure.sharedKey(store.keys().privateKey, box.epk);
    message = secure.decrypt(key, box, 'request');
  } catch { return { status: 400, body: {} }; }
  let reply;
  try {
    if (outside) {
      const now = Date.now();
      for (const [k, at] of used) if (now - at > 2 * FRESH) used.delete(k);
      if (!(Math.abs(now - message.at) < FRESH)) throw new ApiError('Check that the date and time are correct on this PC and the admin PC.', 'stale');
      if (used.has(epk)) throw new ApiError('This request was already used.', 'stale');
      used.set(epk, now);
      if (message.action === 'files') throw new ApiError('File sharing works only on the office network.', 'forbidden');
    }
    reply = { ok: true, data: store.handle(message.action, message.payload, { outside }) };
  } catch (e) {
    if (!(e instanceof ApiError)) console.error('team request failed', e);
    reply = { ok: false, error: e instanceof ApiError ? e.message : 'Server error', code: e.code };
  }
  return { status: 200, body: secure.encrypt(key, reply, 'response') };
}

function startServer({ store, host = '0.0.0.0', port = DEFAULT_PORT, udpPort = DEFAULT_UDP }) {
  const server = http.createServer((req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/info') return send(200, { app: 'dexter-team', ...store.info() });
    if (req.method !== 'POST' || req.url !== '/api') return send(404, {});
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      const answer = answerRequest(store, Buffer.concat(chunks).toString('utf8'));
      send(answer.status, answer.body);
    });
  });
  server.requestTimeout = 15_000;

  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (msg, from) => {
    if (msg.toString() !== HELLO || !store.exists()) return;
    const { teamName, publicKey } = store.info();
    udp.send(JSON.stringify({ app: 'dexter-team', teamName, code: secure.teamCode(publicKey), port: server.address().port }), from.port, from.address);
  });
  udp.on('error', (e) => console.error('team discovery unavailable:', e.message));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      udp.bind(udpPort, host);
      resolve({
        port: server.address().port,
        close: () => new Promise((r) => { try { udp.close(); } catch {} server.closeAllConnections(); server.close(() => r()); }),
      });
    });
  });
}

function broadcastTargets() {
  const list = new Set(['255.255.255.255', '127.0.0.1']);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const n of nets || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      const ip = n.address.split('.').map(Number); const mask = n.netmask.split('.').map(Number);
      list.add(ip.map((v, i) => (v | (~mask[i] & 255))).join('.'));
    }
  }
  return [...list];
}

function discover({ udpPort = DEFAULT_UDP, targets, timeout = 1500 } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket('udp4');
    const finish = () => { try { sock.close(); } catch {} resolve([...found.values()]); };
    sock.on('error', finish);
    sock.on('message', (msg, from) => {
      try {
        const m = JSON.parse(msg.toString());
        if (m.app === 'dexter-team') found.set(`${from.address}:${m.port}`, { host: from.address, port: m.port, teamName: String(m.teamName), code: String(m.code) });
      } catch {}
    });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch {}
      for (const t of targets || broadcastTargets()) sock.send(HELLO, udpPort, t, () => {});
      setTimeout(finish, timeout);
    });
  });
}

class Unreachable extends Error {}

async function fetchJson(url, options) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) { throw new Unreachable(e.message); }
}

const fetchInfo = ({ host, port }) => fetchJson(`http://${host}:${port}/info`);

// Only a holder of the hub's private key can produce a reply we can decrypt.
// post(text) delivers the sealed request and returns the sealed answer.
async function sealedRequest(post, publicKey, action, payload) {
  const eph = secure.generateKeys();
  const key = secure.sharedKey(eph.privateKey, publicKey);
  const box = await post(JSON.stringify({ epk: eph.publicKey, ...secure.encrypt(key, { action, payload, at: Date.now() }, 'request') }));
  let reply;
  try { reply = secure.decrypt(key, box, 'response'); } catch { throw new Unreachable('Not our team hub'); }
  if (!reply.ok) throw new ApiError(reply.error, reply.code);
  return reply.data;
}

const request = ({ host, port }, publicKey, action, payload) => sealedRequest(
  (body) => fetchJson(`http://${host}:${port}/api`, { method: 'POST', body }), publicKey, action, payload,
);

module.exports = { startServer, discover, fetchInfo, request, sealedRequest, answerRequest, Unreachable, DEFAULT_PORT, DEFAULT_UDP };
