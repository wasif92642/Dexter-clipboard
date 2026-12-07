// Sends files straight from one PC to another on the local network, encrypted.
// The sender listens on a one-time port; the receiver connects and must prove it has the
// one-time key that came with the offer. Addresses outside the local network are refused.
//
// Wire format: frames of [4-byte length][bytes]. Each side first sends 16 random bytes,
// both derive fresh AES-256-GCM keys from the offer key and those bytes, then everything
// is encrypted with a counter as the nonce.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const CHUNK = 256 * 1024;
const MAX_FRAME = 8 * 1024 * 1024; // the list of files is the largest frame
const MAX_FILES = 20_000;
const IDLE_LIMIT = 30_000;

// office and home networks only (and this PC itself)
const isLanAddress = (ip) => /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)\d{1,3}(\.\d{1,3}){0,2}$/
  .test(String(ip).replace(/^::ffff:/, ''));

// A path sent by someone else, turned into a safe relative path (or null)
function safeParts(relative) {
  if (typeof relative !== 'string' || !relative || relative.length > 1000) return null;
  const parts = relative.split('/');
  const safe = [];
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.length > 255) return null;
    let name = part.replace(/[<>:"\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '_');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) name = '_' + name;
    safe.push(name);
  }
  return safe;
}

// "report.pdf" -> "report (2).pdf" until nothing has that name
function freeName(name, taken) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let next = name;
  for (let n = 2; taken(next); n++) next = `${base} (${n})${ext}`;
  return next;
}

// Everything under the chosen files and folders. Links are not followed.
async function listFiles(chosen) {
  const files = [];
  const tops = new Set();
  let size = 0;
  async function walk(abs, relative) {
    const info = await fs.promises.lstat(abs);
    if (info.isDirectory()) {
      for (const name of await fs.promises.readdir(abs)) await walk(path.join(abs, name), `${relative}/${name}`);
    } else if (info.isFile()) {
      if (files.length >= MAX_FILES) throw new Error(`That is more than ${MAX_FILES} files. Zip the folder first.`);
      files.push({ abs, path: relative, size: info.size });
      size += info.size;
    }
  }
  for (const item of chosen) {
    const abs = path.resolve(String(item));
    const top = freeName(path.basename(abs) || 'files', (n) => tops.has(n.toLowerCase()));
    tops.add(top.toLowerCase());
    await walk(abs, top);
  }
  if (!files.length) throw new Error('There are no files to send.');
  const names = [...tops];
  const first = files[0].path.split('/')[0];
  return { files, count: files.length, size, name: names.length === 1 ? first : `${first} and ${names.length - 1} more` };
}

// ---------- encrypted frames ----------
function frames(socket) {
  const input = socket[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0);
  return async function read(limit = MAX_FRAME) {
    for (;;) {
      if (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (length > limit) throw new Error('Unexpected data.');
        if (buffer.length >= 4 + length) {
          const frame = buffer.subarray(4, 4 + length);
          buffer = buffer.subarray(4 + length);
          return frame;
        }
      }
      const { value, done } = await input.next();
      if (done) throw new Error('The connection was lost.');
      buffer = Buffer.concat([buffer, value]);
    }
  };
}

function write(socket, data) {
  const lost = () => Promise.reject(new Error('The connection was lost.'));
  if (socket.destroyed) return lost(); // its "close" may already have passed
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  socket.write(head);
  if (socket.write(data)) return Promise.resolve();
  if (socket.destroyed) return lost();
  return new Promise((resolve, reject) => {
    const done = () => {
      socket.off('drain', done);
      socket.off('close', done);
      if (socket.destroyed) reject(new Error('The connection was lost.')); else resolve();
    };
    socket.on('drain', done);
    socket.on('close', done);
  });
}

function cipher(key) {
  let counter = 0n;
  const nonce = () => { const iv = Buffer.alloc(12); iv.writeBigUInt64BE(counter++, 4); return iv; };
  return {
    seal(data) {
      const c = crypto.createCipheriv('aes-256-gcm', key, nonce());
      return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
    },
    open(frame) {
      const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(), { authTagLength: 16 });
      d.setAuthTag(frame.subarray(frame.length - 16));
      return Buffer.concat([d.update(frame.subarray(0, frame.length - 16)), d.final()]);
    },
  };
}

function sessionCiphers(key, senderSalt, receiverSalt) {
  const material = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(key, 'base64'), Buffer.concat([senderSalt, receiverSalt]), 'dexter-files-v1', 64));
  return { toReceiver: cipher(material.subarray(0, 32)), toSender: cipher(material.subarray(32)) };
}

// ---------- sending ----------
// Resolves with { port, close() }. onDone(error|null) is called once for the transfer.
function serveFiles({ files, key, host = '0.0.0.0', onStart = () => {}, onProgress = () => {}, onDone = () => {} }) {
  let active = null;
  const server = net.createServer(async (socket) => {
    socket.on('error', () => {});
    if (!isLanAddress(socket.remoteAddress)) { socket.destroy(); return; }
    socket.setTimeout(IDLE_LIMIT, () => socket.destroy());
    const read = frames(socket);
    let keys;
    try {
      const mine = crypto.randomBytes(16);
      await write(socket, mine);
      keys = sessionCiphers(key, mine, await read(16));
      if (keys.toSender.open(await read(64)).toString() !== 'hello') throw new Error('refused');
    } catch { socket.destroy(); return; } // wrong key: keep waiting for the right PC
    if (active) { socket.destroy(); return; }
    active = socket;
    server.close(); // one transfer only
    onStart();
    try {
      await write(socket, keys.toReceiver.seal(Buffer.from(JSON.stringify(files.map(({ path: p, size }) => ({ path: p, size }))))));
      let sent = 0;
      for (const file of files) {
        let length = 0;
        for await (const chunk of fs.createReadStream(file.abs, { highWaterMark: CHUNK })) {
          length += chunk.length;
          if (length > file.size) break;
          await write(socket, keys.toReceiver.seal(chunk));
          sent += chunk.length;
          onProgress(sent);
        }
        if (length !== file.size) throw new Error(`${file.path} changed while it was being sent.`);
      }
      if (keys.toSender.open(await read(64)).toString() !== 'saved') throw new Error('The other PC could not save the files.');
      socket.end();
      onDone(null);
    } catch (e) {
      socket.destroy();
      onDone(e);
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve({
      port: server.address().port,
      close() { if (server.listening) server.close(); active?.destroy(); },
    }));
  });
}

// ---------- receiving ----------
function connect(host, port, signal) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, signal });
    const timer = setTimeout(() => socket.destroy(new Error('timeout')), 4000);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function reach(hosts, port, signal) {
  for (const host of hosts.filter(isLanAddress)) {
    try { return await connect(host, port, signal); } catch { if (signal?.aborted) throw new Error('Cancelled.'); }
  }
  throw new Error('Could not reach the sender. Check that the app is allowed through the firewall on their PC.');
}

// Saves into `folder` and resolves with the saved top-level paths. Nothing is overwritten,
// and nothing is left behind if the transfer fails. `expect` is what the user accepted.
async function receiveFiles({ hosts, port, key, expect, folder, onProgress = () => {}, signal }) {
  const socket = await reach(hosts, port, signal);
  socket.setTimeout(IDLE_LIMIT, () => socket.destroy());
  let staging = '';
  try {
    const read = frames(socket);
    const mine = crypto.randomBytes(16);
    const theirs = Buffer.from(await read(16));
    const keys = sessionCiphers(key, theirs, mine);
    await write(socket, mine);
    await write(socket, keys.toSender.seal(Buffer.from('hello')));

    const list = JSON.parse(keys.toReceiver.open(await read()).toString('utf8'));
    const valid = Array.isArray(list) && list.length === expect.count
      && list.every((f) => Number.isSafeInteger(f.size) && f.size >= 0 && safeParts(f.path))
      && list.reduce((sum, f) => sum + f.size, 0) === expect.size;
    if (!valid) throw new Error('The files do not match what was offered.');

    fs.mkdirSync(folder, { recursive: true });
    const disk = fs.statfsSync(folder);
    if (disk.bavail * disk.bsize < expect.size) throw new Error('Not enough free disk space.');
    staging = fs.mkdtempSync(path.join(folder, '.receiving-'));

    let received = 0;
    for (const entry of list) {
      const target = path.join(staging, ...safeParts(entry.path));
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const file = await fs.promises.open(target, 'wx');
      try {
        for (let got = 0; got < entry.size;) {
          const data = keys.toReceiver.open(await read(CHUNK + 16));
          got += data.length;
          if (!data.length || got > entry.size) throw new Error('Unexpected data.');
          await file.writeFile(data);
          received += data.length;
          onProgress(received);
        }
      } finally {
        await file.close();
      }
      // mark as coming from another PC, so Windows warns before running programs
      if (process.platform === 'win32') {
        try { fs.writeFileSync(target + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch {}
      }
    }

    const saved = fs.readdirSync(staging).map((name) => {
      const target = path.join(folder, freeName(name, (n) => fs.existsSync(path.join(folder, n))));
      fs.renameSync(path.join(staging, name), target);
      return target;
    });
    await write(socket, keys.toSender.seal(Buffer.from('saved')));
    socket.end();
    return saved;
  } catch (e) {
    socket.destroy();
    if (signal?.aborted) throw new Error('Cancelled.');
    throw e.code === 'ABORT_ERR' ? new Error('The connection was lost.') : e;
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { serveFiles, receiveFiles, listFiles, safeParts, isLanAddress };
