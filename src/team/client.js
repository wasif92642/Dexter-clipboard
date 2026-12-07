// This PC's copy of its user's data, plus the queue of changes made while offline.
const secure = require('./secure');
const net = require('./network');
const relayNet = require('./relay');
const { ApiError } = require('./store');
const { readJson, writeJson, newId } = require('./files');

const EMPTY = () => ({ mode: null, publicKey: '', code: '', teamName: '', address: null, relay: '', session: null, accounts: {} });
const LAN_RECHECK = 60_000; // while using the relay, look for the office network this often

const STATUS_NAMES = { todo: 'To do', doing: 'In progress', review: 'In review', done: 'Done' };

// What happened since the last sync that this person should hear about. Their own
// changes are already in the old copy, so every difference was made by someone else.
// (Newly assigned tasks are reported separately.)
function changesByOthers(old, next, userId) {
  const name = (id) => next.users.find((u) => u.id === id)?.name || 'Someone';
  const known = new Map(old.tasks.map((t) => [t.id, t]));
  const admin = next.me.role === 'admin';
  const news = [];
  for (const t of next.tasks) {
    const was = known.get(t.id);
    if (!was) {
      if (admin && t.createdBy !== userId) news.push({ title: `${name(t.createdBy)} added a task`, body: t.title });
    } else if (was.status !== t.status && (t.assigneeId === userId || t.createdBy === userId || (admin && ['review', 'done'].includes(t.status)))) {
      const who = t.assigneeId === userId ? 'Your task' : `${name(t.assigneeId)}'s task`;
      news.push({ title: `${who} is now ${STATUS_NAMES[t.status]}`, body: t.title });
    }
  }
  const mine = new Set(old.projects.filter((p) => p.memberIds.includes(userId)).map((p) => p.id));
  for (const p of next.projects) {
    if (p.memberIds.includes(userId) && !mine.has(p.id) && !admin) news.push({ title: 'You were added to a project', body: p.name });
  }
  return news;
}

// store: pass the hub store when this PC is the hub (no network needed)
function createClient({ file, store = null, discovery = {}, onChange = () => {}, onAssigned = () => {}, onNews = () => {} }) {
  let st = readJson(file, null) || EMPTY();
  let online = false;
  let problem = '';
  let syncing = null;

  const save = () => writeJson(file, st);
  const account = () => (st.session ? st.accounts[st.session] : null);
  const changed = () => { save(); onChange(); };

  async function locate() {
    const found = await net.discover(discovery);
    return found.find((f) => secure.normalizeCode(f.code) === secure.normalizeCode(st.code));
  }

  let via = 'lan';   // how the hub was last reached: 'lan' | 'relay'
  let lanChecked = 0;

  // quick: don't wait on the old address, only ask the network who is there
  async function callLan(action, payload, quick) {
    if (st.address && !quick) {
      try { return await net.request(st.address, st.publicKey, action, payload); } catch (e) { if (!(e instanceof net.Unreachable)) throw e; }
    }
    const hub = await locate(); // the hub's IP may have changed
    if (!hub) throw new net.Unreachable('The team hub is not reachable on this network.');
    st.address = { host: hub.host, port: hub.port };
    save();
    return net.request(st.address, st.publicKey, action, payload);
  }

  function callRelay(link, action, payload) {
    const path = `/team/${secure.normalizeCode(st.code)}/api`;
    return net.sealedRequest(
      (body) => relayNet.call(link, path, { body }).catch((e) => { throw new net.Unreachable(e.message); }),
      st.publicKey, action, payload,
    );
  }

  async function call(action, payload) {
    if (st.mode === 'host') return structuredClone(store.handle(action, payload));
    const link = relayNet.parseLink(st.relay);
    if (!link) { via = 'lan'; return callLan(action, payload); }
    const stay = via === 'relay';
    if (stay && Date.now() - lanChecked < LAN_RECHECK) return callRelay(link, action, payload);
    lanChecked = Date.now();
    try {
      const result = await callLan(action, payload, stay);
      via = 'lan';
      return result;
    } catch (e) {
      if (!(e instanceof net.Unreachable)) throw e;
      const result = await callRelay(link, action, payload);
      via = 'relay';
      return result;
    }
  }

  function useHost() {
    const { teamName, publicKey } = store.info();
    st = { ...EMPTY(), ...st, mode: 'host', teamName, publicKey, code: secure.teamCode(publicKey) };
    changed();
  }

  // relay: only needed when joining from outside the office
  async function join(code, relay = '') {
    const want = secure.normalizeCode(code);
    if (want.length !== 12) throw new ApiError('The team code has 12 characters.');
    if (String(relay).trim()) {
      const link = relayNet.parseLink(relay);
      if (!link) throw new ApiError('That is not a relay link. Copy all of it from your admin.');
      let info;
      try { info = await relayNet.call(link, `/team/${want}/info`); } catch (e) { throw new ApiError(e.message); }
      // the code is a fingerprint of the hub's key, so the relay cannot swap in another hub
      if (secure.normalizeCode(secure.teamCode(info.publicKey)) !== want) throw new ApiError('The relay answered for a different team.');
      st = { ...EMPTY(), mode: 'member', publicKey: info.publicKey, code: secure.teamCode(info.publicKey), teamName: info.teamName, relay: String(relay).trim() };
      changed();
      return;
    }
    const found = await net.discover({ ...discovery, timeout: 2500 });
    for (const hub of found.filter((f) => secure.normalizeCode(f.code) === want)) {
      let info;
      try { info = await net.fetchInfo(hub); } catch { continue; } // try the hub's other addresses
      if (secure.normalizeCode(secure.teamCode(info.publicKey)) !== want) continue;
      st = { ...EMPTY(), mode: 'member', publicKey: info.publicKey, code: secure.teamCode(info.publicKey), teamName: info.teamName, address: { host: hub.host, port: hub.port } };
      changed();
      return;
    }
    throw new ApiError(found.length ? 'No team on this network has that code.' : 'No team hub found. Check that the admin PC is on, on the same network, and allowed through its firewall.');
  }

  async function login(username, password) {
    const name = String(username).trim().toLowerCase();
    try {
      const { token, user } = await call('login', { username: name, password });
      const a = st.accounts[user.id] || { cache: null, outbox: [] };
      Object.assign(a, { username: name, token, verifier: secure.hashPassword(password) });
      st.accounts[user.id] = a;
      st.session = user.id;
      online = true; problem = '';
      changed();
      await sync();
    } catch (e) {
      if (!(e instanceof net.Unreachable)) throw e;
      // offline sign-in for someone who has signed in on this PC before
      const id = Object.keys(st.accounts).find((k) => st.accounts[k].username === name);
      if (!id || !st.accounts[id].cache || !secure.checkPassword(password, st.accounts[id].verifier)) {
        throw new ApiError('Hub not reachable. Offline sign-in works only with your last password on a PC you have used before.');
      }
      st.session = id; online = false;
      changed();
    }
  }

  function logout() { st.session = null; problem = ''; changed(); }

  // show a queued change immediately, before the hub has confirmed it
  function applyLocally(cache, op) {
    const data = op.data || {};
    const now = Date.now();
    if (op.type === 'task.create') {
      if (!cache.tasks.some((t) => t.id === op.id)) {
        cache.tasks.push({ id: op.id, title: '', description: '', notes: '', status: 'todo', priority: 'normal', due: '', projectId: '', assigneeId: cache.me.id, createdBy: cache.me.id, createdAt: now, updatedAt: now, ...data });
      }
    } else if (op.type === 'task.update') {
      const t = cache.tasks.find((x) => x.id === op.id);
      if (t) Object.assign(t, data, { updatedAt: now });
    } else if (op.type === 'task.delete') {
      cache.tasks = cache.tasks.filter((t) => t.id !== op.id);
    } else if (op.type === 'project.save') {
      const p = { id: op.id, ...data };
      const i = cache.projects.findIndex((x) => x.id === op.id);
      if (i >= 0) cache.projects[i] = p; else cache.projects.push(p);
    } else if (op.type === 'project.delete') {
      cache.projects = cache.projects.filter((p) => p.id !== op.id);
    }
  }

  function queue(type, id, data) {
    const a = account();
    if (!a || !a.cache) throw new ApiError('Please sign in first.');
    const op = { opId: newId(), type, id: id || newId(), data };
    a.outbox.push(op);
    applyLocally(a.cache, op);
    changed();
    return sync().then(() => op.id);
  }

  async function runSync() {
    const a = account();
    if (!a) return;
    const userId = st.session;
    const sending = a.outbox.slice(0, 500);
    try {
      const { results, snapshot } = await call('sync', { token: a.token, ops: sending });
      const done = new Set(results.map((r) => r.opId));
      const rejected = results.filter((r) => !r.ok);
      a.outbox = a.outbox.filter((op) => !done.has(op.opId));
      const previous = a.cache;
      const before = previous && new Set(previous.tasks.filter((t) => t.assigneeId === userId).map((t) => t.id));
      a.cache = snapshot;
      if (st.mode === 'member') st.relay = snapshot.relay || '';
      st.teamName = snapshot.teamName; // the admin may have renamed the team
      a.outbox.forEach((op) => applyLocally(a.cache, op));
      a.syncedAt = Date.now();
      const wasOnline = online;
      online = true;
      if (rejected.length) problem = `Not accepted by the hub: ${rejected.map((r) => r.error).join(' ')}`;
      const fresh = a.cache.tasks.filter((t) => t.assigneeId === userId && t.createdBy !== userId && before && !before.has(t.id));
      if (fresh.length) onAssigned(fresh);
      if (previous) {
        const news = changesByOthers(previous, a.cache, userId);
        if (news.length) onNews(news);
      }
      const key = JSON.stringify([a.cache, a.outbox]);
      if (key !== a.lastKey || !wasOnline || sending.length) { a.lastKey = key; changed(); }
    } catch (e) {
      if (e instanceof net.Unreachable) {
        if (online) { online = false; onChange(); }
      } else if (e.code === 'unauthorized') {
        st.session = null; online = true; problem = 'Please sign in again. Your unsent changes are kept.';
        changed();
      } else {
        problem = e.message; onChange();
      }
    }
  }

  // one sync at a time; a request made during a sync runs right after it
  function sync() {
    const next = (syncing || Promise.resolve()).then(runSync);
    syncing = next.catch(() => {});
    return next;
  }

  async function accountAction(action, payload) {
    const a = account();
    if (!a) throw new ApiError('Please sign in first.');
    try {
      const out = await call(action, { ...payload, token: a.token });
      if (action === 'changePassword') { a.verifier = secure.hashPassword(payload.newPassword); save(); }
      await sync();
      return out;
    } catch (e) {
      if (e instanceof net.Unreachable) throw new ApiError('Account changes need the hub to be reachable.');
      throw e;
    }
  }

  // screen-sharing and file-offer messages: only while signed in with the hub in reach, never queued
  async function live(action, payload) {
    const a = account();
    if (!a || !online) return null;
    try {
      return await call(action, { ...payload, token: a.token });
    } catch (e) {
      if (e instanceof net.Unreachable) return null;
      throw e;
    }
  }
  const remote = (payload) => live('remote', payload);
  // file sharing stays on the office network
  const files = (payload) => (via === 'relay' ? Promise.resolve(null) : live('files', payload));

  // confirms the person at this PC before a sensitive local change (works offline too)
  function checkPassword(password) {
    const a = account();
    return !!(a && a.verifier && secure.checkPassword(password, a.verifier));
  }

  return {
    useHost, join, login, logout, queue, sync, accountAction, remote, files, checkPassword,
    leave() { st = EMPTY(); problem = ''; online = false; changed(); },
    clearProblem() { problem = ''; onChange(); },
    state() {
      const a = account();
      return structuredClone({
        mode: st.mode, teamName: st.teamName, code: st.code, online, problem,
        via: st.mode === 'host' ? 'lan' : via, relay: st.relay || '',
        signedIn: !!(a && a.cache), data: a ? a.cache : null,
        pending: a ? a.outbox.length : 0, syncedAt: a ? a.syncedAt || 0 : 0,
      });
    },
    unsent: () => Object.values(st.accounts).reduce((n, a) => n + a.outbox.length, 0),
  };
}

module.exports = { createClient, changesByOthers };
