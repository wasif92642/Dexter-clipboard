const api = window.clip;
const $ = (id) => document.getElementById(id);
const STATUS = { todo: 'To do', doing: 'In progress', review: 'In review', done: 'Done' };

let s = {};
let view = 'mine';       // mine | all | project:<id> | people | account
let search = '';
let person = '';
let setupMode = '';      // '' | 'create' | 'join'

// ------------------------------------------------------------ DOM helpers (text only, never innerHTML)
function h(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== false) e[k] = v;
  }
  // lists can be nested (e.g. checkboxes inside a form's field list), so flatten fully
  e.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}
const field = (label, input) => h('label', { class: 'field' }, label, input);
const input = (name, props = {}) => h('input', { name, ...props });
const select = (name, options, value) => {
  const el = h('select', { name }, options.map(([v, l]) => h('option', { value: v }, l)));
  el.value = value;
  return el;
};
const button = (label, onclick, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick }, label);
const addButton = (label, onclick, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick }, icon('plus', 14), label);

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

async function run(cmd, args) {
  const r = await api.team(cmd, args);
  update(r.state);
  if (!r.ok) throw new Error(r.error);
}
const attempt = (cmd, args) => run(cmd, args).catch((e) => toast(e.message));

function form(submitLabel, fields, onSubmit, extra = []) {
  const error = h('div', { class: 'error' });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, submitLabel);
  return h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = ''; submit.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(e.target)), e.target); } catch (err) { error.textContent = err.message; }
      submit.disabled = false;
    },
  }, fields, error, h('div', { class: 'row' }, submit, extra));
}

// a person's initials in a colour that stays the same for that name
function avatar(name) {
  const hue = [...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)) % 360, 7);
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return h('span', { class: 'avatar', style: `--hue: ${hue}` }, initials);
}

// ------------------------------------------------------------ setup + sign in
// product name and wording shown before anyone is signed in
const BRAND = {
  name: 'Dexter Clipboard',
  company: 'Dextor Technologies',
  line: 'Your team’s clipboard, tasks and tools in one place.',
  points: [
    ['list', 'Tasks and projects', 'Shared across the office, also when offline'],
    ['monitor', 'Screen help and file sharing', 'Directly between your PCs, only when accepted'],
    ['user', 'Private by design', 'Your data stays on your own machines'],
  ],
};

// a setup or sign-in form beside the product panel
function branded(...children) {
  return h('div', { class: 'auth' },
    h('aside', { class: 'product' },
      h('div', { class: 'product-head' }, h('img', { src: '../assets/icon.png', alt: '' }), h('b', {}, BRAND.name)),
      h('p', { class: 'product-line' }, BRAND.line),
      h('ul', {}, BRAND.points.map(([glyph, title, text]) => h('li', {}, icon(glyph, 16), h('div', {}, h('b', {}, title), h('span', {}, text))))),
      h('small', {}, BRAND.company)),
    h('div', { class: 'center' }, children));
}

function setupScreen() {
  const back = button('Back', () => { setupMode = ''; render(true); });
  if (setupMode === 'create') {
    return branded(h('h1', {}, 'Create your team'),
      h('p', {}, 'This PC becomes the team hub and you are the admin. Keep it on during work hours. If Windows asks, allow access on private networks.'),
      form('Create team', [
        field('Team name', input('teamName', { required: true, placeholder: 'Development' })),
        field('Your name', input('name', { required: true })),
        field('Admin username', input('username', { required: true })),
        field('Password (6+ characters)', input('password', { type: 'password', required: true, minLength: 6 })),
      ], (v) => run('createTeam', v), [back]));
  }
  if (setupMode === 'join') {
    return branded(h('h1', {}, 'Join your team'),
      h('p', {}, 'Ask your admin for the team code. The hub is found automatically on the office network.'),
      form('Find and join', [
        field('Team code', input('code', { required: true, placeholder: 'XXXX-XXXX-XXXX' })),
        field('Relay link (only if you are outside the office)', input('relay', { placeholder: 'dexter-relay://…' })),
      ],
        (v) => run('join', v), [back]));
  }
  return branded(h('h1', {}, 'Team workspace'),
    h('p', {}, 'Projects and tasks shared over your office network. Your clipboard and sticky notes stay on your own PC.'),
    button('Join a team (employee)', () => { setupMode = 'join'; render(true); }, 'primary'),
    button('Create a team (admin PC)', () => { setupMode = 'create'; render(true); }),
    button('Restore admin PC from a team backup', () => attempt('restoreTeam')));
}

function loginScreen() {
  return branded(h('h1', {}, 'Sign in'), h('p', {}, s.teamName), s.problem ? h('p', {}, s.problem) : null,
    form('Sign in', [
      field('Username', input('username', { required: true, autofocus: true })),
      field('Password', input('password', { type: 'password', required: true })),
    ], (v) => run('login', v), s.mode === 'member' ? [button('Leave team', () => attempt('leave'))] : []));
}

// ------------------------------------------------------------ main screen
const isAdmin = () => s.data.me.role === 'admin';
const userName = (id) => s.data.users.find((u) => u.id === id)?.name || 'Unknown';
const projectName = (id) => s.data.projects.find((p) => p.id === id)?.name || '';
const today = () => new Date().toLocaleDateString('en-CA');

function visibleTasks() {
  const me = s.data.me.id;
  const q = search.toLowerCase();
  return s.data.tasks.filter((t) => {
    if (view === 'mine' && t.assigneeId !== me) return false;
    if (view.startsWith('project:') && t.projectId !== view.slice(8)) return false;
    if (person && view !== 'mine' && t.assigneeId !== person) return false;
    return !q || `${t.title} ${t.description} ${t.notes}`.toLowerCase().includes(q);
  });
}

const RANK = { high: 0, normal: 1, low: 2 };
const byUrgency = (a, b) => RANK[a.priority] - RANK[b.priority] || (a.due || '9999').localeCompare(b.due || '9999') || a.createdAt - b.createdAt;

function card(t) {
  const late = t.due && t.status !== 'done' && t.due < today();
  return h('button', {
    type: 'button', class: 'card', draggable: true, onclick: () => taskDialog(t),
    ondragstart: (e) => e.dataTransfer.setData('text/plain', t.id),
  },
    h('div', { class: 't' }, t.title),
    h('div', { class: 'tags' },
      t.priority !== 'normal' ? h('span', { class: 'tag ' + t.priority }, t.priority === 'high' ? 'High' : 'Low') : null,
      projectName(t.projectId) ? h('span', { class: 'tag' }, projectName(t.projectId)) : null,
      view !== 'mine' ? h('span', { class: 'tag' }, userName(t.assigneeId)) : null,
      t.due ? h('span', { class: 'tag' + (late ? ' late' : '') }, (late ? 'Overdue ' : 'Due ') + t.due) : null));
}

function board() {
  const tasks = visibleTasks();
  return h('div', { class: 'board' }, Object.entries(STATUS).map(([key, label]) => {
    const list = tasks.filter((t) => t.status === key).sort(byUrgency);
    return h('div', {
      class: 'col',
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('drop'); },
      ondragleave: (e) => e.currentTarget.classList.remove('drop'),
      ondrop: (e) => {
        e.preventDefault();
        e.currentTarget.classList.remove('drop');
        const t = s.data.tasks.find((x) => x.id === e.dataTransfer.getData('text/plain'));
        if (t && t.status !== key) attempt('queue', { type: 'task.update', id: t.id, data: { status: key } });
      },
    }, h('h3', {}, label, h('span', {}, String(list.length))), list.map(card));
  }));
}

// ------------------------------------------------------------ dialogs
function openDialog(title, content) {
  $('modal').replaceChildren(h('div', { class: 'dialog' }, h('h3', {}, title), content));
  $('modal').hidden = false;
  $('modal').querySelector('input, textarea, select')?.focus();
}
function closeDialog() { $('modal').hidden = true; $('modal').replaceChildren(); render(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modal').hidden) closeDialog(); });

function taskDialog(task) {
  const me = s.data.me.id;
  const full = isAdmin() || !task || task.createdBy === me; // otherwise only status + progress notes
  const t = task || {
    title: '', description: '', notes: '', status: 'todo', priority: 'normal', due: '', assigneeId: me,
    projectId: view.startsWith('project:') ? view.slice(8) : '',
  };
  const projects = [['', 'No project'], ...s.data.projects.map((p) => [p.id, p.name])];
  const people = s.data.users.filter((u) => u.active !== false || u.id === t.assigneeId).map((u) => [u.id, u.name]);
  const lock = (el) => { el.disabled = !full; return el; };

  openDialog(task ? 'Task' : 'New task', form('Save', [
    field('Title', lock(input('title', { value: t.title, required: true, maxLength: 200 }))),
    field('Details', lock(h('textarea', { name: 'description', value: t.description }))),
    h('div', { class: 'two' },
      field('Status', select('status', Object.entries(STATUS), t.status)),
      field('Priority', lock(select('priority', [['high', 'High'], ['normal', 'Normal'], ['low', 'Low']], t.priority))),
      field('Project', lock(select('projectId', projects, t.projectId))),
      field('Due date', lock(input('due', { type: 'date', value: t.due }))),
      isAdmin() ? field('Assigned to', select('assigneeId', people, t.assigneeId)) : null),
    field('Progress notes', h('textarea', { name: 'notes', value: t.notes })),
    task ? h('p', { class: 'hint' }, `Created by ${userName(t.createdBy)}, assigned to ${userName(t.assigneeId)}`) : null,
  ], async (values) => {
    // send only what changed, so offline edits don't overwrite other people's changes
    const data = task ? Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== (task[k] ?? ''))) : values;
    if (!task || Object.keys(data).length) await run('queue', { type: task ? 'task.update' : 'task.create', id: task?.id, data });
    closeDialog();
  }, [
    button('Cancel', closeDialog),
    task && (isAdmin() || task.createdBy === me) ? button('Delete', async () => {
      if (!confirm('Delete this task?')) return;
      await attempt('queue', { type: 'task.delete', id: task.id });
      closeDialog();
    }, 'danger spread') : null,
  ]));
}

function projectDialog(project) {
  const members = s.data.users.filter((u) => u.active).map((u) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', value: u.id, checked: !!project?.memberIds.includes(u.id) }), h('span', {}, u.name)));
  openDialog(project ? 'Project' : 'New project', form('Save', [
    field('Project name', input('name', { value: project?.name || '', required: true, maxLength: 80 })),
    h('b', {}, 'Members'), members,
  ], async (v, el) => {
    const memberIds = [...el.querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value);
    await run('queue', { type: 'project.save', id: project?.id, data: { name: v.name, memberIds } });
    closeDialog();
  }, [
    button('Cancel', closeDialog),
    project ? button('Delete', async () => {
      if (!confirm('Delete this project? Its tasks are kept without a project.')) return;
      await attempt('queue', { type: 'project.delete', id: project.id });
      view = 'all';
      closeDialog();
    }, 'danger spread') : null,
  ]));
}

function userDialog(user) {
  openDialog(user ? 'Edit account' : 'New account', form('Save', [
    field('Full name', input('name', { value: user?.name || '', required: true })),
    field('Username', input('username', { value: user?.username || '', required: true })),
    field(user ? 'New password (leave empty to keep)' : 'First password (6+ characters)', input('password', { type: 'password', required: !user })),
    field('Role', select('role', [['employee', 'Employee'], ['admin', 'Admin']], user?.role || 'employee')),
    user ? field('Account', select('active', [['yes', 'Active'], ['no', 'Disabled']], user.active ? 'yes' : 'no')) : null,
    h('b', {}, 'Projects'),
    s.data.projects.length ? s.data.projects.map((p) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', value: p.id, checked: !!user && p.memberIds.includes(user.id) }), h('span', {}, p.name)))
      : h('p', { class: 'hint' }, 'No projects yet. Create them on the Projects page.'),
  ], async (v, el) => {
    const projectIds = [...el.querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value);
    await run('saveUser', { ...v, projectIds, id: user?.id, password: v.password || undefined, active: user ? v.active === 'yes' : true });
    closeDialog();
  }, [button('Cancel', closeDialog)]));
}

// ------------------------------------------------------------ pages
function peoplePage() {
  const open = (id) => s.data.tasks.filter((t) => t.assigneeId === id && t.status !== 'done');
  return h('div', { class: 'page' },
    h('div', { class: 'group' },
      h('h4', {}, 'Team code'),
      h('div', { class: 'code' }, s.code),
      h('p', { class: 'hint' }, 'Employees type this once to join. This PC must be on and on the same network for others to sync.')),
    h('table', {},
      h('tr', {}, ['Name', 'Username', 'Role', 'Projects', 'Open', 'Overdue', ''].map((c) => h('th', {}, c))),
      s.data.users.map((u) => h('tr', {},
        h('td', {}, avatar(u.name), u.name + (u.active ? '' : ' (disabled)')),
        h('td', {}, u.username), h('td', {}, u.role),
        h('td', {}, s.data.projects.filter((p) => p.memberIds.includes(u.id)).map((p) => p.name).join(', ') || '—'),
        h('td', {}, String(open(u.id).length)),
        h('td', {}, String(open(u.id).filter((t) => t.due && t.due < today()).length)),
        h('td', {}, button('Edit', () => userDialog(u)))))),
    h('div', { class: 'row' }, addButton('Add account', () => userDialog(null), 'primary')));
}

let remote = { people: [] };

async function startShare(to, mode, control) {
  const r = await api.remoteStart({ to, mode, control });
  toast(r.ok ? 'Request sent. Waiting for an answer…' : r.error);
}

// turned on only here, by the person using this PC, with their own password
function anytimeDialog() {
  const control = h('input', { type: 'checkbox', name: 'control', checked: remote.canControl, disabled: !remote.canControl });
  openDialog('Allow anytime access to this PC', form('Turn on', [
    h('p', { class: 'hint' }, 'Admins of your team will be able to connect to this PC without asking you first, including when you are away from it. A red bar shows while anyone is connected. You can turn this off here or from the tray icon.'),
    h('label', { class: 'check' }, control, h('span', {}, 'Also allow control of mouse and keyboard')),
    field('Your password', input('password', { type: 'password', required: true })),
  ], async (v) => {
    const r = await api.remoteAnytime({ enable: true, control: control.checked, password: v.password });
    if (!r.ok) throw new Error(r.error);
    closeDialog();
    toast('Anytime access is on for this PC');
  }, [button('Cancel', closeDialog)]));
}

function anytimeCard() {
  const on = remote.anytime;
  return h('div', { class: 'group' + (on ? ' warn' : '') },
    h('h4', {}, on ? 'Anytime access is ON for this PC' : 'Anytime access'),
    h('p', { class: 'hint' }, on
      ? `Admins can connect without asking${on.control ? ' and control this PC' : ' (view only)'}. On since ${new Date(on.since).toLocaleString()}.`
      : 'Off. Admins must ask and you must accept each time.'),
    h('div', { class: 'row' }, on
      ? button('Turn off', () => api.remoteAnytime({ enable: false }), 'danger')
      : button('Allow anytime access…', anytimeDialog)));
}

function remotePage() {
  const admin = isAdmin();
  const busy = remote.waiting || !!remote.active;
  const row = (p) => {
    const off = !p.online || p.accepting === false || busy;
    const act = (label, mode, control, disabled) => {
      const b = button(label, () => startShare(p.id, mode, control));
      b.disabled = off || !!disabled;
      return b;
    };
    return h('tr', {},
      h('td', {}, avatar(p.name), p.name, p.anytime ? h('span', { class: 'tag' }, 'Anytime access') : null), h('td', {}, p.role),
      h('td', {}, h('span', { class: 'status' + (p.online ? '' : ' off') }, !p.online ? 'Offline' : p.accepting === false ? 'Online, requests off' : 'Online'),
        p.viewOnly ? h('span', { class: 'tag', title: 'This PC cannot be controlled, only viewed' }, 'View only') : null),
      h('td', {}, h('div', { class: 'row' },
        admin ? [act(p.anytime ? 'View' : 'Ask to view', 'ask', false), act(p.anytime ? 'Control' : 'Ask to control', 'ask', true, p.viewOnly)] : null,
        p.role === 'admin' ? [act('Share my screen', 'share', false), act('Share with control', 'share', true, !remote.canControl)] : null)));
  };
  const allow = h('input', { type: 'checkbox', checked: remote.allowRequests !== false });
  allow.onchange = () => api.setSettings({ remoteRequests: allow.checked }).then(() => { remote.allowRequests = allow.checked; });

  return h('div', { class: 'page' },
    h('p', { class: 'hint' }, 'The person at a PC must accept each request, unless they have switched on anytime access for it (office network only; from outside they are always asked). While sharing, a red bar stays on their screen with a Stop button (or Ctrl+Alt+X).'),
    remote.controlProblem ? h('div', { class: 'banner' }, remote.controlProblem) : null,
    remote.waiting ? h('div', { class: 'banner' }, 'Waiting for an answer…', button('Cancel request', () => api.remoteCancel())) : null,
    remote.active ? h('div', { class: 'banner' }, remote.active.role === 'sharer' ? `Sharing your screen with ${remote.active.peer}` : `Viewing ${remote.active.peer}'s screen`) : null,
    remote.people.length
      ? h('table', {}, h('tr', {}, ['Name', 'Role', 'Status', ''].map((c) => h('th', {}, c))), remote.people.map(row))
      : h('p', { class: 'hint' }, 'Nobody else to share with yet, or the hub is not reachable.'),
    h('label', { class: 'check' }, allow, h('span', {}, admin ? 'Let others on the team send me screen requests' : 'Let admins ask to see my screen')),
    anytimeCard(),
    (s.data.remoteLog || []).length ? h('div', { class: 'group' },
      h('h4', {}, 'Recent sessions'),
      [...s.data.remoteLog].reverse().slice(0, 10).map((e) => h('p', { class: 'hint' },
        `${new Date(e.at).toLocaleString()} · ${e.viewer} → ${e.sharer}'s screen · ${e.control ? 'with control' : 'view only'}${e.unattended ? ' · anytime access' : ''} · ${e.outcome}`))) : null);
}

// ------------------------------------------------------------ file sharing
let sharing = { people: [], transfers: [] };

const readable = (bytes) => {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes; let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
  return `${u ? n.toFixed(1) : n} ${units[u]}`;
};

async function sendPaths(to, paths) {
  if (!paths.length) return;
  const r = await api.filesSend({ to, paths });
  toast(r.ok ? 'Offered. Waiting for them to accept…' : r.error);
}
const choose = async (to, kind) => sendPaths(to, await api.filesPick(kind));

const TRANSFER_STATUS = { asking: 'Wants to send', waiting: 'Waiting for them to accept', sending: 'Sending', receiving: 'Receiving', done: 'Done', declined: 'Declined', cancelled: 'Cancelled', failed: 'Failed' };

function transferRow(t) {
  const moving = t.status === 'sending' || t.status === 'receiving';
  const percent = t.size ? Math.floor((t.done / t.size) * 100) : 0;
  return h('div', { class: 'group transfer' },
    h('b', {}, `${t.dir === 'in' ? 'From' : 'To'} ${t.peer}: ${t.name}`),
    h('p', { class: 'hint' }, `${t.count} ${t.count === 1 ? 'file' : 'files'} · ${readable(t.size)} · ${TRANSFER_STATUS[t.status]}${moving ? ` ${percent}%` : ''}${t.error ? ` · ${t.error}` : ''}`),
    moving ? h('progress', { max: 100, value: percent }) : null,
    h('div', { class: 'row' },
      t.status === 'asking' ? [
        button('Accept', () => api.filesAnswer({ id: t.id, accept: true }), 'primary'),
        button('Decline', () => api.filesAnswer({ id: t.id, accept: false })),
      ] : null,
      moving || t.status === 'waiting' ? button('Cancel', () => api.filesCancel(t.id)) : null,
      t.dir === 'in' && t.status === 'done' ? button('Show in folder', () => api.filesReveal(t.id)) : null));
}

function filesPage() {
  const row = (p) => {
    const act = (label, kind) => {
      const b = button(label, () => choose(p.id, kind));
      b.disabled = !p.online;
      return b;
    };
    return h('tr', {
      class: p.online ? 'droprow' : '',
      ondragover: (e) => { if (p.online) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
      ondragleave: (e) => e.currentTarget.classList.remove('drop'),
      ondrop: (e) => {
        e.preventDefault();
        e.currentTarget.classList.remove('drop');
        if (p.online) sendPaths(p.id, [...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean));
      },
    },
      h('td', {}, avatar(p.name), p.name),
      h('td', {}, h('span', { class: 'status' + (p.online ? '' : ' off') }, p.online ? 'Online' : 'Offline')),
      h('td', {}, h('div', { class: 'row' }, act('Send files…', 'files'), act('Send folder…', 'folder'))));
  };
  return h('div', { class: 'page' },
    h('p', { class: 'hint' }, 'Drag files or folders onto a name, or use the buttons. They go straight to that PC over your local network, encrypted, and only after the person accepts.'),
    sharing.people.length
      ? h('table', {}, h('tr', {}, ['Name', 'Status', ''].map((c) => h('th', {}, c))), sharing.people.map(row))
      : h('p', { class: 'hint' }, s.via === 'relay' ? 'File sharing works only on the office network.' : 'Nobody else to send to yet, or the hub is not reachable.'),
    sharing.folder ? h('p', { class: 'hint' }, `Files you receive are saved in ${sharing.folder}. Change it in the clipboard's Settings.`) : null,
    sharing.transfers.map(transferRow));
}

function projectsPage() {
  const count = (id, done) => s.data.tasks.filter((t) => t.projectId === id && (t.status === 'done') === done).length;
  return h('div', { class: 'page' },
    isAdmin() ? h('div', { class: 'row' }, addButton('New project', () => projectDialog(null), 'primary')) : null,
    s.data.projects.length ? null : h('p', { class: 'hint' }, isAdmin()
      ? 'No projects yet. Create as many as you need and choose who works on each.'
      : 'You have not been added to a project yet.'),
    s.data.projects.map((p) => h('div', { class: 'group project' },
      h('h3', {}, p.name),
      h('div', { class: 'tags' }, p.memberIds.length
        ? p.memberIds.map((id) => h('span', { class: 'tag' }, userName(id)))
        : h('span', { class: 'hint' }, 'No members yet')),
      h('p', { class: 'hint' }, `${count(p.id, false)} open · ${count(p.id, true)} done${isAdmin() ? '' : ' (your tasks)'}`),
      h('div', { class: 'row' },
        button('Open board', () => { view = 'project:' + p.id; render(true); }),
        isAdmin() ? button('Members & name', () => projectDialog(p)) : null))));
}

// the admin's relay server, so people can work from outside the office (set on the hub PC)
const relayText = () => (!s.relay ? 'Off. The team works on the office network only.'
  : s.relayStatus === 'connected' ? 'Connected to your relay. People get the link automatically the next time they sync in the office.'
    : !s.relayStatus ? 'Connecting…' : `Not connected: ${relayProblem(s.relayStatus)} It keeps trying by itself.`);

// what to look at, for the two usual network errors
const relayProblem = (error) => (/ETIMEDOUT|timeout|aborted/i.test(error) ? `no answer from the server (${error}). Open the port in your server provider’s firewall.`
  : /ECONNREFUSED/.test(error) ? `the server refused the connection (${error}). The relay is not running there.`
    : `${error.replace(/.$/, '')}.`);

function outsideAccess() {
  return h('div', { class: 'group' }, h('h4', {}, 'Outside access'),
    h('p', { class: 'hint relay-status' }, relayText()),
    form('Save', [
      field('Relay link (printed by the installer on your server)', input('link', { type: 'password', value: s.relay || '', placeholder: 'dexter-relay://…', autocomplete: 'off' })),
    ], async (v) => { await run('setRelay', v); toast(v.link ? 'Saved' : 'Outside access is off'); render(true); },
    s.relay ? [
      button('Reconnect', () => run('reconnectRelay').then(() => { toast('Trying again…'); render(true); }).catch((e) => toast(e.message))),
      button('Copy link', async () => { await api.useText(s.relay, false); toast('Copied. Share it privately.'); }),
    ] : []),
    h('p', { class: 'hint' }, 'The link is like a password. Only send it to someone who must join while outside the office.'));
}

function teamNameGroup() {
  return h('div', { class: 'group' }, h('h4', {}, 'Team name'),
    form('Rename', [
      field('Shown to everyone on the sign-in screen and sidebar', input('teamName', { value: s.teamName, required: true, maxLength: 60 })),
    ], async (v) => { await run('setTeamName', v); toast('Team renamed'); render(true); }));
}

function accountPage() {
  return h('div', { class: 'page' },
    s.mode === 'host' && isAdmin() ? teamNameGroup() : null,
    s.mode === 'host' && isAdmin() ? outsideAccess() : null,
    h('div', { class: 'group' }, h('h4', {}, 'Change password'),
      form('Change password', [
        field('Current password', input('oldPassword', { type: 'password', required: true })),
        field('New password', input('newPassword', { type: 'password', required: true, minLength: 6 })),
      ], async (v, el) => { await run('changePassword', v); el.reset(); toast('Password changed'); })),
    s.mode === 'host' ? h('div', { class: 'group' }, h('h4', {}, 'Complete team backup'),
      h('p', { class: 'hint' }, `Saved automatically on this PC, one file per day for 30 days, in the "Team" folder inside your backup folder. ${s.lastTeamBackup ? 'Latest: ' + s.lastTeamBackup : 'No backup yet.'}`),
      h('p', { class: 'hint' }, 'It contains the hub key and password hashes. Keep that folder private.'),
      h('div', { class: 'row' },
        button('Back up now', () => run('backupTeam').then(() => toast('Team backup saved')).catch((e) => toast(e.message)), 'primary'),
        button('Restore…', () => attempt('restoreTeam'), 'danger')))
      : h('div', { class: 'group' }, h('h4', {}, 'This PC'),
        h('p', { class: 'hint' }, 'Your tasks are kept on this PC for offline use and included in your daily clipboard backup.'),
        h('div', { class: 'row' }, button('Leave team', () => attempt('leave'), 'danger'))));
}

function mainScreen() {
  const nav = (key, label, count, glyph = 'folder') => h('button', {
    type: 'button', class: 'nav' + (view === key ? ' on' : ''), onclick: () => { view = key; person = ''; render(true); },
  }, icon(glyph, 15), h('span', {}, label), count ? h('span', { class: 'count' }, String(count)) : null);
  const open = (fn) => s.data.tasks.filter((t) => t.status !== 'done' && fn(t)).length;

  const project = view.startsWith('project:') ? s.data.projects.find((p) => p.id === view.slice(8)) : null;
  if (view.startsWith('project:') && !project) view = 'mine';
  if (!isAdmin() && (view === 'all' || view === 'people')) view = 'mine';

  const side = h('aside', { class: 'side' },
    h('div', { class: 'side-brand' }, h('img', { src: '../assets/icon.png', alt: '' }), h('b', {}, s.teamName)),
    nav('mine', 'My tasks', open((t) => t.assigneeId === s.data.me.id), 'inbox'),
    isAdmin() ? nav('all', 'All tasks', open(() => true), 'list') : null,
    nav('projects', 'Projects', s.data.projects.length, 'board'),
    isAdmin() ? nav('people', 'Team members', 0, 'users') : null,
    nav('files', 'Send files', sharing.transfers.filter((t) => t.status === 'asking').length, 'send'),
    nav('remote', 'Screen sharing', 0, 'monitor'),
    nav('account', s.mode === 'host' ? 'Account & backup' : 'Account', 0, 'user'),
    s.data.projects.length ? h('h4', {}, 'Project boards') : null,
    s.data.projects.map((p) => nav('project:' + p.id, p.name, open((t) => t.projectId === p.id))),
    isAdmin() ? addButton('New project', () => projectDialog(null), 'quiet') : null,
    h('div', { class: 'who' }, h('b', {}, s.data.me.name), s.data.me.role === 'admin' ? 'Admin' : 'Employee',
      h('div', { class: 'row' }, button('Sign out', () => attempt('logout')))));

  const isBoard = view === 'mine' || view === 'all' || !!project;
  const pages = { projects: projectsPage, people: peoplePage, files: filesPage, remote: remotePage, account: accountPage };
  const title = project ? project.name : { mine: 'My tasks', all: 'All tasks', projects: 'Projects', people: 'Team members', files: 'Send files', remote: 'Screen sharing', account: 'Account' }[view];
  const pending = s.pending ? ` · ${s.pending} waiting to send` : '';
  const status = s.mode === 'host'
    ? h('span', { class: 'status' + (s.serverError ? ' off' : '') }, s.serverError ? 'Hub not running' : 'Hub running')
    : h('span', { class: 'status' + (s.online ? '' : ' off') }, (s.online ? (s.via === 'relay' ? 'Synced from outside' : 'Synced') : 'Offline') + pending);

  const filter = isAdmin() && isBoard && view !== 'mine'
    ? select('person', [['', 'Everyone'], ...s.data.users.map((u) => [u.id, u.name])], person) : null;
  if (filter) filter.onchange = () => { person = filter.value; render(true); };

  return [side, h('section', { class: 'main' },
    h('div', { class: 'top' },
      h('h2', {}, title), status,
      isBoard ? input('search', { type: 'search', id: 'search', placeholder: 'Search tasks…', value: search, oninput: (e) => { search = e.target.value; $('board').replaceChildren(board()); } }) : null,
      filter,
      project && isAdmin() ? button('Edit project', () => projectDialog(project)) : null,
      isBoard ? addButton('New task', () => taskDialog(null), 'primary') : null),
    s.problem ? h('div', { class: 'banner' }, s.problem, button('Dismiss', () => attempt('clearProblem'))) : null,
    s.serverError ? h('div', { class: 'banner' }, 'Other PCs cannot connect: ' + s.serverError) : null,
    isBoard ? h('div', { id: 'board', style: 'display:contents' }, board())
      : pages[view]())];
}

// ------------------------------------------------------------ render
let screenKey = '';
function render(force) {
  if (!$('modal').hidden) return; // never rebuild under someone who is typing
  const key = s.loadError && !s.mode ? 'error' : !s.mode ? 'setup:' + setupMode : !s.signedIn ? 'login' : 'main';
  // keep half-typed forms when background sync reports in
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (!force && key === screenKey && (key !== 'main' || (typing && document.activeElement.id !== 'search') || view === 'account')) return;
  const searching = document.activeElement?.id === 'search';
  screenKey = key;
  const content = key === 'error' ? h('div', { class: 'center' }, h('p', {}, s.loadError))
    : key.startsWith('setup') ? setupScreen() : key === 'login' ? loginScreen() : mainScreen();
  $('root').replaceChildren(...[content].flat());
  if (searching && $('search')) { $('search').focus(); $('search').setSelectionRange(search.length, search.length); }
}

function update(next) {
  if (!next) return;
  const signedOut = s.signedIn && !next.signedIn;
  s = next;
  if (signedOut) { closeDialog(); view = 'mine'; search = ''; }
  render();
  // the Account page is not rebuilt (it holds forms), so refresh this line by itself
  const relayLine = document.querySelector('.relay-status');
  if (relayLine) relayLine.textContent = relayText();
}

api.onTeam(update);
const remoteChanged = (next) => { remote = next; if (view === 'remote' && s.signedIn) render(true); };
api.onRemoteState(remoteChanged);
api.remoteState().then(remoteChanged);
const filesChanged = (next) => {
  const asked = (list) => list.filter((t) => t.status === 'asking').length;
  const badge = asked(next.transfers) !== asked(sharing.transfers);
  sharing = next;
  if (s.signedIn && (view === 'files' || badge)) render(view === 'files');
};
api.onFilesState(filesChanged);
api.filesState().then(filesChanged);
// "Send files" from the tray or its shortcut
const openPage = (page) => { if (page === 'files') { view = 'files'; if (s.signedIn) render(true); } };
api.onOpenPage(openPage);
openPage(location.hash.slice(1));
// a file dropped beside a name must not open in this window
for (const type of ['dragover', 'drop']) document.addEventListener(type, (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
api.team('state').then((r) => { s = r.state; render(true); });
