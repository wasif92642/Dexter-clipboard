// The hub's part of screen sharing: who may ask whom, and passing the two PCs'
// connection messages along. Video and input go directly between the two PCs.
//
// A session always has a viewer (an admin) and a sharer (whose screen is shown).
//   admin asks  -> the sharer must accept
//   member offers -> the admin must accept
// Nothing is ever "pre-approved".
const { newId } = require('./files');

const REQUEST_LIFE = 60_000; // an unanswered request expires
const SILENT_LIMIT = 45_000; // end a session whose PC stopped checking in
const ONLINE_WINDOW = 10_000;

function createBroker({ findUser, listUsers, record, fail, now = Date.now }) {
  const sessions = new Map(); // id -> session
  const mail = new Map();     // userId -> waiting messages
  const seen = new Map();     // userId -> last time that PC checked in and took requests
  const present = new Map();  // userId -> last time that PC checked in at all
  const viewOnly = new Set(); // PCs that cannot be controlled (for example Wayland)
  const anytime = new Set();  // PCs whose own user switched on anytime access (shown to admins)
  const away = new Set();     // PCs that currently reach the hub through the relay

  const post = (userId, message) => {
    const box = mail.get(userId) || [];
    box.push(message);
    mail.set(userId, box.slice(-200));
  };
  const name = (id) => findUser(id)?.name || 'Unknown';
  const recent = (map, id) => now() - (map.get(id) || 0) <= ONLINE_WINDOW;
  const unreachable = (id, who) => fail(recent(present, id) ? `${who} has screen requests switched off.` : `${who} is not online right now.`);
  const other = (s, userId) => (userId === s.viewerId ? s.sharerId : s.viewerId);

  function end(s, reason, by) {
    if (!sessions.delete(s.id)) return;
    for (const id of [s.viewerId, s.sharerId]) {
      if (id !== by) post(id, { type: 'ended', sessionId: s.id, reason });
    }
    record({ viewer: name(s.viewerId), sharer: name(s.sharerId), sharerId: s.sharerId, control: s.control, askedBy: s.askedBy === s.viewerId ? 'admin' : 'member', outcome: reason, unattended: !!s.unattended, at: s.createdAt, endedAt: now() });
  }

  function expire() {
    for (const s of [...sessions.values()]) {
      if (!s.active && now() - s.createdAt > REQUEST_LIFE) end(s, 'not answered');
      else if (s.active && [s.viewerId, s.sharerId].some((id) => now() - (seen.get(id) || 0) > SILENT_LIMIT)) end(s, 'connection lost');
    }
  }

  function open(viewer, sharer, askedBy, control) {
    if (viewer.id === sharer.id) fail('Choose another person.');
    if (viewer.role !== 'admin') fail('Only an admin can view another screen.', 'forbidden');
    const busy = [...sessions.values()].some((s) => s.sharerId === sharer.id || s.viewerId === viewer.id);
    if (busy) fail('One of you already has a screen-sharing session or request.');
    const s = { id: newId(), viewerId: viewer.id, sharerId: sharer.id, askedBy, control: !!control, active: false, createdAt: now() };
    sessions.set(s.id, s);
    return s;
  }

  const ops = {
    request(user, { to, control }, { outside }) {
      const target = findUser(to);
      if (!target || !target.active) fail('Unknown person.');
      if (!recent(seen, to)) unreachable(to, 'That person');
      const s = open(user, target, user.id, control);
      // from or to outside the office: the person must accept, even with anytime access
      post(to, { type: 'request', sessionId: s.id, from: user.name, control: s.control, outside: !!outside || away.has(to) });
      return { sessionId: s.id };
    },
    share(user, { to, control }) {
      const target = findUser(to);
      if (!target || !target.active) fail('Unknown person.');
      if (!recent(seen, to)) unreachable(to, 'That admin');
      const s = open(target, user, user.id, control);
      post(to, { type: 'share-offer', sessionId: s.id, from: user.name, control: s.control });
      return { sessionId: s.id };
    },
    answer(user, { sessionId, accept, control, unattended }) {
      const s = sessions.get(sessionId);
      if (!s || s.active) fail('This request is no longer waiting.');
      const invited = s.askedBy === s.viewerId ? s.sharerId : s.viewerId;
      if (user.id !== invited) fail('This request is not for you.', 'forbidden');
      if (!accept) { end(s, 'declined', user.id); return {}; }
      // only the person sharing decides about control, and never more than was asked
      if (user.id === s.sharerId) { s.control = s.control && !!control; s.unattended = !!unattended; }
      s.active = true;
      seen.set(user.id, now());
      post(s.askedBy, { type: 'accepted', sessionId: s.id, from: user.name, control: s.control });
      return { control: s.control };
    },
    signal(user, { sessionId, data }) {
      const s = sessions.get(sessionId);
      if (!s || !s.active || (user.id !== s.viewerId && user.id !== s.sharerId)) fail('No such session.', 'forbidden');
      if (JSON.stringify(data ?? null).length > 200_000) fail('Message too large.');
      post(other(s, user.id), { type: 'signal', sessionId: s.id, data });
      return {};
    },
    end(user, { sessionId }) {
      const s = sessions.get(sessionId);
      if (s && (user.id === s.viewerId || user.id === s.sharerId)) end(s, s.active ? 'ended' : 'cancelled', user.id);
      return {};
    },
    // collect waiting messages; also tells the hub this PC is online
    poll(user, { available = true, unattended = false, controllable = true }, { outside }) {
      present.set(user.id, now());
      if (controllable) viewOnly.delete(user.id); else viewOnly.add(user.id);
      if (outside) away.add(user.id); else away.delete(user.id);
      if (available) seen.set(user.id, now()); else seen.delete(user.id);
      if (unattended) anytime.add(user.id); else anytime.delete(user.id);
      const messages = mail.get(user.id) || [];
      mail.delete(user.id);
      const people = listUsers()
        .filter((u) => u.active && u.id !== user.id && (user.role === 'admin' || u.role === 'admin'))
        .map((u) => ({
          id: u.id, name: u.name, role: u.role,
          online: recent(present, u.id),
          accepting: recent(seen, u.id),
          viewOnly: recent(present, u.id) && viewOnly.has(u.id),
          anytime: user.role === 'admin' && anytime.has(u.id) && recent(seen, u.id),
        }));
      return { messages, people };
    },
  };

  return {
    handle(user, payload, context = {}) {
      expire();
      if (!Object.hasOwn(ops, payload.op)) fail('Unknown operation.');
      return ops[payload.op](user, payload, context);
    },
    // account disabled or password reset
    drop(userId) {
      for (const s of [...sessions.values()]) {
        if (s.viewerId === userId || s.sharerId === userId) end(s, 'account changed');
      }
    },
  };
}

module.exports = { createBroker, REQUEST_LIFE };
