// The hub's part of file sharing: passing an offer from one team member to another.
// The files themselves never go through the hub (see file-transfer.js).
const { newId } = require('./files');
const { isLanAddress } = require('./file-transfer');

const OFFER_LIFE = 120_000;
const ONLINE_WINDOW = 10_000;
const MAX_WAITING = 10;

function createFilesBroker({ findUser, listUsers, fail, now = Date.now }) {
  const offers = new Map(); // id -> { fromId, toId, at }
  const mail = new Map();   // userId -> waiting messages
  const seen = new Map();   // userId -> last time that PC checked in

  const post = (userId, message) => mail.set(userId, [...(mail.get(userId) || []), message].slice(-50));
  const online = (id) => now() - (seen.get(id) || 0) <= ONLINE_WINDOW;

  // only the known fields are passed on
  function check(o) {
    const ok = o && typeof o.name === 'string' && o.name.length > 0 && o.name.length <= 300
      && Number.isSafeInteger(o.count) && o.count > 0 && o.count <= 20_000
      && Number.isSafeInteger(o.size) && o.size >= 0
      && typeof o.key === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(o.key)
      && Number.isInteger(o.port) && o.port > 0 && o.port < 65536
      && Array.isArray(o.hosts) && o.hosts.length > 0 && o.hosts.length <= 8 && o.hosts.every(isLanAddress);
    if (!ok) fail('That offer is not valid.');
    return { name: o.name, count: o.count, size: o.size, key: o.key, port: o.port, hosts: o.hosts };
  }

  const ops = {
    offer(user, { to, offer }) {
      const target = findUser(to);
      if (!target || !target.active || to === user.id) fail('Choose another person.');
      if (!online(to)) fail('That person is not online right now.');
      if ([...offers.values()].filter((o) => o.fromId === user.id).length >= MAX_WAITING) fail('Wait for your earlier offers to be answered.');
      const clean = check(offer);
      const id = newId();
      offers.set(id, { fromId: user.id, toId: to, at: now() });
      post(to, { ...clean, type: 'offer', transferId: id, from: user.name });
      return { transferId: id };
    },
    // declined by the receiver, or cancelled by the sender
    close(user, { transferId }) {
      const o = offers.get(transferId);
      if (o && (user.id === o.fromId || user.id === o.toId)) {
        offers.delete(transferId);
        post(user.id === o.fromId ? o.toId : o.fromId, { type: 'closed', transferId, reason: user.id === o.toId ? 'declined' : 'cancelled' });
      }
      return {};
    },
    poll(user) {
      seen.set(user.id, now());
      const messages = mail.get(user.id) || [];
      mail.delete(user.id);
      const people = listUsers().filter((u) => u.active && u.id !== user.id)
        .map((u) => ({ id: u.id, name: u.name, online: online(u.id) }));
      return { messages, people };
    },
  };

  return {
    handle(user, payload) {
      for (const [id, o] of offers) if (now() - o.at > OFFER_LIFE) offers.delete(id);
      if (!Object.hasOwn(ops, payload.op)) fail('Unknown operation.');
      return ops[payload.op](user, payload);
    },
    drop(userId) {
      mail.delete(userId);
      seen.delete(userId);
      for (const [id, o] of offers) if (o.fromId === userId || o.toId === userId) offers.delete(id);
    },
  };
}

module.exports = { createFilesBroker, OFFER_LIFE };
