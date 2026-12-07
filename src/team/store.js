// The hub's authoritative data. All permission checks live here.
const crypto = require('crypto');
const secure = require('./secure');
const { readJson, writeJson, newId } = require('./files');
const { createBroker } = require('./remote-broker');
const { createFilesBroker } = require('./files-broker');

const STATUSES = ['todo', 'doing', 'review', 'done'];
const PRIORITIES = ['low', 'normal', 'high'];
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

class ApiError extends Error {
  constructor(message, code = 'invalid') { super(message); this.code = code; }
}
const fail = (message, code) => { throw new ApiError(message, code); };

function createStore(file) {
  let db = readJson(file, null);
  const failures = new Map(); // username -> [timestamps]
  const save = () => writeJson(file, db);

  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: u.active });
  const userById = (id) => db.users.find((u) => u.id === id);

  function checkNewPassword(p) { if (String(p || '').length < 6) fail('Password needs at least 6 characters.'); }
  function checkUsername(username, exceptId) {
    if (!/^[a-z0-9._-]{2,30}$/.test(username)) fail('Username: 2-30 letters, numbers, dot, dash or underscore.');
    if (db.users.some((u) => u.username === username && u.id !== exceptId)) fail('That username is already taken.');
  }

  function createTeam({ teamName, name, username, password }) {
    if (db) fail('A team already exists on this PC.');
    checkNewPassword(password);
    db = { teamName: str(teamName, 60) || 'My team', keys: secure.generateKeys(), users: [], projects: [], tasks: [], tokens: {}, appliedOps: [] };
    try {
      const u = str(username, 30).toLowerCase();
      checkUsername(u);
      db.users.push({ id: newId(), username: u, name: str(name, 60) || u, role: 'admin', active: true, ...secure.hashPassword(password) });
    } catch (e) { db = null; throw e; }
    save();
  }

  function login({ username, password }) {
    const name = str(username, 30).toLowerCase();
    const recent = (failures.get(name) || []).filter((t) => Date.now() - t < 60_000);
    if (recent.length >= 5) fail('Too many wrong passwords. Wait a minute and try again.', 'locked');
    const u = db.users.find((x) => x.username === name);
    if (!u || !u.active || !secure.checkPassword(password, u)) {
      failures.set(name, [...recent, Date.now()]);
      fail('Wrong username or password.', 'badlogin');
    }
    failures.delete(name);
    const token = crypto.randomBytes(32).toString('base64url');
    db.tokens[sha(token)] = u.id;
    save();
    return { token, user: publicUser(u) };
  }

  function auth(token) {
    const u = userById(db.tokens[sha(String(token || ''))]);
    if (!u || !u.active) fail('Please sign in again.', 'unauthorized');
    return u;
  }

  function revoke(userId) {
    for (const [k, v] of Object.entries(db.tokens)) if (v === userId) delete db.tokens[k];
    broker.drop(userId);
    fileBroker.drop(userId);
  }

  // file sharing between team members (offers only)
  const fileBroker = createFilesBroker({ findUser: (id) => userById(id), listUsers: () => db.users, fail });
  const files = ({ token, ...payload }) => fileBroker.handle(auth(token), payload);

  // screen sharing, with a history that admins can review
  const broker = createBroker({
    findUser: (id) => userById(id),
    listUsers: () => db.users,
    record: (entry) => { db.remoteLog = [...(db.remoteLog || []), entry].slice(-300); save(); },
    fail,
  });
  const remote = ({ token, ...payload }, context) => broker.handle(auth(token), payload, context);

  // ---------- operations queued by clients (safe to resend) ----------
  const isMember = (project, userId) => !!project && project.memberIds.includes(userId);

  function taskFields(data, base) {
    const t = { ...base };
    if ('title' in data) t.title = str(data.title) || fail('A task needs a title.');
    if ('description' in data) t.description = str(data.description, 5000);
    if ('notes' in data) t.notes = str(data.notes, 5000);
    if ('status' in data) t.status = STATUSES.includes(data.status) ? data.status : fail('Unknown status.');
    if ('priority' in data) t.priority = PRIORITIES.includes(data.priority) ? data.priority : fail('Unknown priority.');
    if ('due' in data) t.due = /^\d{4}-\d{2}-\d{2}$/.test(data.due) ? data.due : '';
    if ('projectId' in data) t.projectId = str(data.projectId, 40);
    if ('assigneeId' in data) t.assigneeId = str(data.assigneeId, 40);
    return t;
  }

  function applyOp(user, op) {
    const admin = user.role === 'admin';
    const data = op.data || {};
    const now = Date.now();

    if (op.type === 'task.create') {
      if (db.tasks.some((t) => t.id === op.id)) return;
      const t = taskFields({ title: '', description: '', notes: '', status: 'todo', priority: 'normal', due: '', projectId: '', assigneeId: user.id, ...data }, {
        id: str(op.id, 40), createdBy: user.id, createdAt: now,
      });
      if (!admin) {
        t.assigneeId = user.id;
        if (t.projectId && !isMember(db.projects.find((p) => p.id === t.projectId), user.id)) t.projectId = '';
      }
      if (!userById(t.assigneeId)) fail('Unknown assignee.');
      t.updatedAt = now;
      db.tasks.push(t);
      return;
    }

    if (op.type === 'task.update' || op.type === 'task.delete') {
      const i = db.tasks.findIndex((t) => t.id === op.id);
      if (i < 0) { if (op.type === 'task.delete') return; fail('This task was deleted.'); }
      const t = db.tasks[i];
      const own = t.createdBy === user.id;
      if (!admin && t.assigneeId !== user.id) fail('This task is no longer assigned to you.', 'forbidden');
      if (op.type === 'task.delete') {
        if (!admin && !own) fail('Only an admin can delete an assigned task.', 'forbidden');
        db.tasks.splice(i, 1);
        return;
      }
      const allowed = admin ? Object.keys(data)
        : own ? ['title', 'description', 'notes', 'status', 'priority', 'due', 'projectId']
          : ['status', 'notes'];
      const patch = Object.fromEntries(Object.entries(data).filter(([k]) => allowed.includes(k)));
      const next = taskFields(patch, t);
      if (!admin && next.projectId && next.projectId !== t.projectId && !isMember(db.projects.find((p) => p.id === next.projectId), user.id)) fail('You are not in that project.', 'forbidden');
      if (!userById(next.assigneeId)) fail('Unknown assignee.');
      next.updatedAt = now;
      db.tasks[i] = next;
      return;
    }

    if (op.type === 'project.save' || op.type === 'project.delete') {
      if (!admin) fail('Only an admin can change projects.', 'forbidden');
      const i = db.projects.findIndex((p) => p.id === op.id);
      if (op.type === 'project.delete') {
        if (i >= 0) db.projects.splice(i, 1);
        db.tasks.forEach((t) => { if (t.projectId === op.id) t.projectId = ''; });
        return;
      }
      const p = {
        id: str(op.id, 40), name: str(data.name, 80) || fail('A project needs a name.'),
        memberIds: (Array.isArray(data.memberIds) ? data.memberIds : []).filter((id) => userById(id)), updatedAt: now,
      };
      if (i >= 0) db.projects[i] = p; else db.projects.push(p);
      return;
    }
    fail('Unknown operation.');
  }

  function snapshot(user) {
    const admin = user.role === 'admin';
    const tasks = admin ? db.tasks : db.tasks.filter((t) => t.assigneeId === user.id);
    const used = new Set(tasks.map((t) => t.projectId));
    const projects = admin ? db.projects : db.projects.filter((p) => isMember(p, user.id) || used.has(p.id));
    const users = db.users.map((u) => (admin ? publicUser(u) : { id: u.id, name: u.name }));
    // admins see all screen-sharing history, others the sessions they took part in
    const remoteLog = (db.remoteLog || []).filter((e) => admin || e.sharerId === user.id).slice(-30);
    // every member gets the relay link, so their PC can reach the hub from outside
    return structuredClone({ teamName: db.teamName, me: publicUser(user), users, projects, tasks, remoteLog, relay: db.relay || '' });
  }

  function sync({ token, ops = [] }) {
    const user = auth(token);
    const results = [];
    for (const op of ops.slice(0, 500)) {
      const key = `${user.id}:${op.opId}`;
      if (db.appliedOps.includes(key)) { results.push({ opId: op.opId, ok: true }); continue; }
      try {
        applyOp(user, op);
        results.push({ opId: op.opId, ok: true });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        results.push({ opId: op.opId, ok: false, error: e.message });
      }
      db.appliedOps.push(key);
    }
    if (results.length) {
      db.appliedOps = db.appliedOps.slice(-5000);
      save();
    }
    return { results, snapshot: snapshot(user) };
  }

  // ---------- account actions (online only, so passwords are never queued on disk) ----------
  function saveUser({ token, id, username, name, role, active, password, projectIds }) {
    if (auth(token).role !== 'admin') fail('Only an admin can manage accounts.', 'forbidden');
    const existing = id ? userById(id) : null;
    if (id && !existing) fail('Unknown user.');
    const u = existing ? { ...existing } : { id: newId(), active: true, role: 'employee' };
    u.username = str(username ?? u.username, 30).toLowerCase();
    checkUsername(u.username, u.id);
    u.name = str(name ?? u.name, 60) || u.username;
    if (role) u.role = role === 'admin' ? 'admin' : 'employee';
    if (typeof active === 'boolean') u.active = active;
    if (password || !existing) { checkNewPassword(password); Object.assign(u, secure.hashPassword(password)); }
    const others = db.users.filter((x) => x.id !== u.id);
    if (![...others, u].some((x) => x.role === 'admin' && x.active)) fail('The team needs at least one active admin.');
    db.users = existing ? db.users.map((x) => (x.id === u.id ? u : x)) : [...db.users, u];
    if (existing && (password || !u.active)) revoke(u.id);
    // optional: set which projects this person belongs to
    if (Array.isArray(projectIds)) {
      for (const p of db.projects) {
        const rest = p.memberIds.filter((x) => x !== u.id);
        p.memberIds = projectIds.includes(p.id) ? [...rest, u.id] : rest;
      }
    }
    save();
    return { user: publicUser(u) };
  }

  function changePassword({ token, oldPassword, newPassword }) {
    const u = auth(token);
    if (!secure.checkPassword(oldPassword, u)) fail('Current password is wrong.');
    checkNewPassword(newPassword);
    Object.assign(u, secure.hashPassword(newPassword));
    save();
    return {};
  }

  const actions = { login, sync, saveUser, changePassword, remote, files };

  return {
    exists: () => !!db,
    createTeam,
    handle(action, payload, context = {}) {
      if (!db) fail('No team on this PC.');
      if (!Object.hasOwn(actions, action)) fail('Unknown action.');
      return actions[action](payload || {}, context);
    },
    // set on the hub PC only (never over the network)
    relay: () => db?.relay || '',
    setRelay(link) {
      db.relay = str(link, 300);
      save();
    },
    setTeamName(name) {
      const next = str(name, 60);
      if (!next) fail('Enter a team name.');
      db.teamName = next;
      save();
    },
    info: () => ({ teamName: db.teamName, publicKey: db.keys.publicKey }),
    keys: () => db.keys,
    exportData: () => structuredClone(db),
    importData(data) {
      if (!data || !data.keys || !Array.isArray(data.users) || !Array.isArray(data.tasks)) fail('Not a team backup.');
      db = structuredClone(data);
      save();
    },
  };
}

module.exports = { createStore, ApiError, STATUSES, PRIORITIES };
