// This PC's side of the relay (relay/server.js): how team members reach the hub from
// outside the office, and how the hub keeps itself reachable.
// The relay uses its own certificate; the link carries its fingerprint, and a server
// with any other certificate is refused.
const crypto = require('crypto');
const https = require('https');
const tls = require('tls');
const secure = require('./secure');

const LINK = /^dexter-relay:\/\/([A-Za-z0-9.-]+):(\d{1,5})\/([A-Za-z0-9_-]{24,100})\/([0-9a-f]{64})$/;

function parseLink(text) {
  const m = LINK.exec(String(text || '').trim());
  return m ? { host: m[1], port: Number(m[2]), key: m[3], pin: m[4] } : null;
}

class PinnedAgent extends https.Agent {
  constructor(pin) {
    super({ keepAlive: true, maxCachedSessions: 0 });
    this.pin = pin;
  }

  createConnection(options, callback) {
    let done = false;
    const finish = (error, socket) => { if (!done) { done = true; callback(error, socket); } };
    const socket = tls.connect({ host: options.host, port: options.port, rejectUnauthorized: false }, () => {
      const found = socket.getPeerCertificate().fingerprint256?.replace(/:/g, '').toLowerCase();
      if (found === this.pin) return finish(null, socket); // nothing is sent before this check
      socket.destroy();
      return finish(new Error('The relay certificate does not match the link.'));
    });
    socket.once('error', (e) => finish(e));
  }
}

const agents = new Map(); // pin -> agent

function call(link, path, { body, headers = {}, timeout = 25_000, signal } = {}) {
  if (!agents.has(link.pin)) agents.set(link.pin, new PinnedAgent(link.pin));
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: link.host, port: link.port, path, method: body === undefined ? 'GET' : 'POST',
      agent: agents.get(link.pin), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      headers: { 'x-relay-key': link.key, ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        let value = {};
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if (res.statusCode === 200) resolve(value);
        else reject(new Error(value.error || `The relay answered ${res.statusCode}.`));
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

// Keeps the hub connected. answer(text) -> { status, body } handles one member request.
function connectHub({ link, store, answer, onStatus = () => {}, retry = 5000 }) {
  const stop = new AbortController();
  let status = '';
  const report = (next) => { if (next !== status) { status = next; onStatus(next); } };
  const pause = () => new Promise((resolve) => {
    const timer = setTimeout(resolve, retry);
    stop.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

  async function run() {
    let relayKey = '';
    let replies = [];
    while (!stop.signal.aborted) {
      try {
        const { teamName, publicKey } = store.info();
        const code = secure.normalizeCode(secure.teamCode(publicKey));
        if (!relayKey) relayKey = (await call(link, '/info', { signal: stop.signal })).publicKey;
        // proof that this PC holds the hub's private key
        const secret = crypto.diffieHellman({
          privateKey: crypto.createPrivateKey({ key: Buffer.from(store.keys().privateKey, 'base64'), format: 'der', type: 'pkcs8' }),
          publicKey: crypto.createPublicKey({ key: Buffer.from(relayKey, 'base64'), format: 'der', type: 'spki' }),
        });
        const headers = { 'x-hub-code': code, 'x-hub-proof': crypto.createHmac('sha256', secret).update(code).digest('hex') };
        // the first poll returns at once if there is nothing to deliver, so show progress
        const poll = call(link, '/hub/poll', { headers, body: JSON.stringify({ teamName, publicKey, replies }), timeout: 40_000, signal: stop.signal });
        const settled = setTimeout(() => report('connected'), 1500);
        let requests;
        try { ({ requests } = await poll); } finally { clearTimeout(settled); }
        report('connected');
        replies = requests.map((r) => ({ id: r.id, ...answer(r.body) }));
      } catch (e) {
        if (stop.signal.aborted) break;
        relayKey = ''; // the relay may have restarted
        replies = [];
        report(e.message || 'Cannot reach the relay.');
        await pause();
      }
    }
  }
  run();
  return { stop: () => stop.abort(), get status() { return status; } };
}

module.exports = { parseLink, call, connectHub };
