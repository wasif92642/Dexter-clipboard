#!/usr/bin/env node
// Dexter relay: a meeting point so team PCs can reach their hub from anywhere.
//
// Both sides connect OUT to this server, so no router setup is needed. It only passes
// sealed messages between a team member and the hub: the contents are encrypted with the
// hub's key, which this server never has. It also hands out short-lived logins for the
// TURN server (coturn) used when a screen-sharing video cannot go directly.
//
// No dependencies. Node 18 or newer. Nothing is written to disk.
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');

const MAX_REQUEST = 4 * 1024 * 1024;
const MAX_REPLIES = 32 * 1024 * 1024;
const MAX_WAITING = 200;       // requests queued for one team
const MAX_TEAMS = 100;
const HOLD = 25_000;           // how long a hub's poll is held open
const REPLY_LIMIT = 20_000;    // how long a member waits for the hub
const HUB_GONE = 45_000;       // a hub silent for this long is offline
const TURN_LIFE = 12 * 3600;   // seconds
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// the same team code the app derives from the hub's public key
function teamCode(publicKey) {
  const hash = crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest();
  let code = '';
  for (let i = 0; i < 12; i++) code += B32[hash[i] % 32];
  return code;
}

const same = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

function turnLogin(secret, now = Date.now()) {
  const username = `${Math.floor(now / 1000) + TURN_LIFE}:dexter`;
  return { username, credential: crypto.createHmac('sha1', secret).update(username).digest('base64') };
}

function createRelay({ tls, accessKey, turnSecret = '', publicHost = '', turnPort = 3478, hold = HOLD, replyLimit = REPLY_LIMIT }) {
  const identity = crypto.generateKeyPairSync('x25519');
  const identityPublic = identity.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const teams = new Map();    // code -> { teamName, publicKey, queue, waiting, poll, seen }
  const refused = new Map();  // address -> times of wrong access keys

  // a hub proves it owns the private key behind the team code
  function isHub(code, publicKey, proof) {
    try {
      if (teamCode(publicKey) !== code) return false;
      const secret = crypto.diffieHellman({
        privateKey: identity.privateKey,
        publicKey: crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
      });
      return same(crypto.createHmac('sha256', secret).update(code).digest('hex'), proof);
    } catch { return false; }
  }

  const online = (team) => !!team && Date.now() - team.seen < HUB_GONE;

  function handOver(team) {
    if (!team.poll || !team.queue.length) return;
    const send = team.poll;
    team.poll = null;
    send(team.queue.splice(0, 50));
  }

  async function body(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('too large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function handle(req, res) {
    const send = (status, value) => {
      if (res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });

    const address = req.socket.remoteAddress;
    const recent = (refused.get(address) || []).filter((t) => Date.now() - t < 60_000);
    if (recent.length >= 20) return send(429, { error: 'Too many wrong keys.' });
    if (!same(req.headers['x-relay-key'] || '', accessKey)) {
      if (refused.size > 5000) refused.clear();
      refused.set(address, [...recent, Date.now()]);
      return send(401, { error: 'Wrong relay key.' });
    }

    if (req.method === 'GET' && req.url === '/info') return send(200, { app: 'dexter-relay', publicKey: identityPublic });

    if (req.method === 'GET' && req.url === '/turn') {
      if (!turnSecret || !publicHost) return send(200, { iceServers: [] });
      const urls = [`turn:${publicHost}:${turnPort}?transport=udp`, `turn:${publicHost}:${turnPort}?transport=tcp`];
      return send(200, { iceServers: [{ urls: [`stun:${publicHost}:${turnPort}`] }, { urls, ...turnLogin(turnSecret) }] });
    }

    // the hub: delivers answers and collects new requests, in one held-open call
    if (req.method === 'POST' && req.url === '/hub/poll') {
      const code = String(req.headers['x-hub-code'] || '');
      const message = JSON.parse(await body(req, MAX_REPLIES));
      if (!isHub(code, message.publicKey, req.headers['x-hub-proof'])) return send(403, { error: 'Not the hub of this team.' });
      let team = teams.get(code);
      if (!team) {
        if (teams.size >= MAX_TEAMS) return send(503, { error: 'The relay is full.' });
        team = { queue: [], waiting: new Map(), poll: null, seen: 0 };
        teams.set(code, team);
      }
      Object.assign(team, { teamName: String(message.teamName).slice(0, 60), publicKey: message.publicKey, seen: Date.now() });
      for (const reply of message.replies || []) team.waiting.get(reply.id)?.(reply);

      team.poll?.([]); // an older poll from the same hub
      let timer = null;
      const answer = (requests) => {
        clearTimeout(timer);
        team.seen = Date.now();
        send(200, { requests });
      };
      team.poll = answer;
      timer = setTimeout(() => { if (team.poll === answer) team.poll = null; answer([]); }, hold);
      res.on('close', () => { clearTimeout(timer); if (team.poll === answer) team.poll = null; });
      return handOver(team);
    }

    const route = /^\/team\/([A-Z0-9]{12})\/(info|api)$/.exec(req.url);
    if (!route) return send(404, {});
    const team = teams.get(route[1]);
    if (!online(team)) return send(503, { error: 'The team hub is not connected to the relay.' });
    if (req.method === 'GET' && route[2] === 'info') return send(200, { app: 'dexter-team', teamName: team.teamName, publicKey: team.publicKey });
    if (req.method !== 'POST' || route[2] !== 'api') return send(404, {});
    const text = await body(req, MAX_REQUEST);
    if (team.waiting.size >= MAX_WAITING) return send(503, { error: 'Busy, try again.' });

    const id = crypto.randomUUID();
    const finish = (status, value) => {
      clearTimeout(timer);
      team.waiting.delete(id);
      team.queue = team.queue.filter((r) => r.id !== id);
      send(status, value);
    };
    const timer = setTimeout(() => finish(504, { error: 'The team hub did not answer.' }), replyLimit);
    team.waiting.set(id, (reply) => (reply.status === 200 ? finish(200, reply.body) : finish(400, {})));
    res.on('close', () => { if (team.waiting.has(id)) finish(499, {}); });
    team.queue.push({ id, body: text });
    return handOver(team);
  }

  const server = https.createServer(tls, (req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) { res.writeHead(400); res.end('{}'); } else res.end();
    });
  });
  server.requestTimeout = 60_000;
  server.maxConnections = 2000;

  // forget teams that have been away for a day
  const sweep = setInterval(() => {
    for (const [code, team] of teams) if (Date.now() - team.seen > 24 * 3600_000) teams.delete(code);
  }, 3600_000);
  sweep.unref();
  server.on('close', () => clearInterval(sweep));
  return server;
}

// what the admin pastes into the app
function relayLink({ host, port, key, cert }) {
  const pin = new crypto.X509Certificate(cert).fingerprint256.replace(/:/g, '').toLowerCase();
  return `dexter-relay://${host}:${port}/${key}/${pin}`;
}

module.exports = { createRelay, relayLink, turnLogin, teamCode };

// run as a service: settings come from the environment (see install.sh)
if (require.main === module) {
  const { RELAY_HOST, RELAY_PORT = '41880', RELAY_KEY, TURN_SECRET, TLS_CERT, TLS_KEY } = process.env;
  if (!RELAY_HOST || !RELAY_KEY || RELAY_KEY.length < 24 || !TLS_CERT || !TLS_KEY) {
    console.error('Missing settings. Install with: sudo bash install.sh <public IP or domain>');
    process.exit(1);
  }
  const cert = fs.readFileSync(TLS_CERT);
  if (process.argv.includes('--link')) {
    console.log(relayLink({ host: RELAY_HOST, port: RELAY_PORT, key: RELAY_KEY, cert }));
  } else {
    createRelay({ tls: { cert, key: fs.readFileSync(TLS_KEY) }, accessKey: RELAY_KEY, turnSecret: TURN_SECRET, publicHost: RELAY_HOST })
      .listen(Number(RELAY_PORT), () => console.log(`Dexter relay listening on port ${RELAY_PORT}`));
  }
}
