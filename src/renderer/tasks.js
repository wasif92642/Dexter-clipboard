// The popup's Tasks tab: your team tasks, driven from the keyboard.
// Shares the list, search box and selection with renderer.js. The full board is team.html.
const Tasks = (() => {
  const STATUS = { doing: 'In progress', todo: 'To do', review: 'In review', done: 'Done' }; // list order
  const NEXT = { todo: 'doing', doing: 'review', review: 'done', done: 'todo' };
  const RANK = { high: 0, normal: 1, low: 2 };

  let team = {};
  let editing = null; // the task open in the dialog, or null for a new one

  const data = () => (team.signedIn ? team.data : null);
  const isAdmin = () => data()?.me.role === 'admin';
  const userName = (id) => data().users.find((u) => u.id === id)?.name || 'Unknown';
  const projectName = (id) => data().projects.find((p) => p.id === id)?.name || '';
  const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
  const canEditAll = (t) => !t || isAdmin() || t.createdBy === data().me.id;
  const mine = () => (data() ? data().tasks.filter((t) => t.assigneeId === data().me.id) : []);

  async function send(cmd, args) {
    const r = await api.team(cmd, args);
    update(r.state);
    return r;
  }
  const queue = (type, id, changes) => send('queue', { type, id, data: changes });

  function update(next) {
    if (!next) return;
    const keep = tab === 'tasks' ? visible[selected]?.id : null;
    team = next;
    $('taskFilter').querySelector('[value="everyone"]').hidden = !isAdmin();
    if (!isAdmin() && $('taskFilter').value === 'everyone') $('taskFilter').value = 'open';
    if (tab !== 'tasks') { count(); return; }
    if (keep) {
      const at = list().findIndex((t) => t.id === keep); // follow the task if it moved group
      if (at >= 0) selected = at;
    }
    render();
  }

  function count() {
    $('countTasks').textContent = mine().filter((t) => t.status !== 'done').length || '';
  }

  function list() {
    if (!data()) return [];
    const filter = $('taskFilter').value;
    const words = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const order = Object.keys(STATUS);
    return (filter === 'everyone' ? data().tasks : mine())
      .filter((t) => (filter === 'done' ? t.status === 'done' : t.status !== 'done'))
      .filter((t) => {
        const text = [t.title, t.description, t.notes, projectName(t.projectId), userName(t.assigneeId)].join(' ').toLowerCase();
        return words.every((w) => text.includes(w));
      })
      .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)
        || RANK[a.priority] - RANK[b.priority]
        || (a.due || '9999').localeCompare(b.due || '9999')
        || b.updatedAt - a.updatedAt);
  }

  function row(t, idx) {
    const li = el('li', `item ${t.status}` + (idx === selected ? ' selected' : ''));
    li.dataset.id = t.id;
    const mark = el('div', `dot ${t.status}`);
    mark.title = STATUS[t.status];
    mark.append(icon(t.status, 16));
    li.append(mark);

    const body = el('div', 'body');
    body.append(el('div', 'note-title wrap', t.title));
    const meta = el('div', 'meta');
    const parts = [];
    if ($('taskFilter').value === 'everyone') parts.push(el('span', '', userName(t.assigneeId)));
    if (projectName(t.projectId)) parts.push(el('span', '', projectName(t.projectId)));
    if (t.priority === 'high') parts.push(el('span', 'high', 'High priority'));
    if (t.due) parts.push(el('span', t.status !== 'done' && t.due < today() ? 'late' : '', `Due ${t.due}`));
    if (t.notes) parts.push(el('span', '', 'has notes'));
    if (!parts.length) parts.push(el('span', '', ago(t.updatedAt)));
    parts.forEach((p, i) => meta.append(...(i ? [' · ', p] : [p])));
    body.append(meta);
    li.append(body);

    const actions = el('div', 'actions');
    actions.append(
      iconBtn('forward', `Move to ${STATUS[NEXT[t.status]]} (Ctrl+Enter)`, () => setStatus(t, NEXT[t.status])),
      iconBtn('check', 'Mark done (Ctrl+M)', () => setStatus(t, 'done')),
      iconBtn('copy', 'Copy title (Ctrl+C)', () => copyTitle(t)),
      iconBtn('trash', 'Delete (Ctrl+D)', () => remove(t)),
    );
    li.append(actions);
    li.onclick = () => { selected = idx; highlight(); openDialog(t); };
    return li;
  }

  function render() {
    count();
    visible = list();
    if (selected >= visible.length) selected = Math.max(0, visible.length - 1);

    const frag = document.createDocumentFragment();
    let group = null;
    visible.forEach((t, idx) => {
      if (t.status !== group) { group = t.status; frag.append(el('li', 'group-head', STATUS[group])); }
      frag.append(row(t, idx));
    });
    $('list').replaceChildren(frag);
    renderEmpty();
    renderStatus();
  }

  function renderEmpty() {
    const empty = $('empty');
    empty.hidden = visible.length > 0;
    if (visible.length) return;
    const say = (text, button) => {
      empty.replaceChildren(el('div', '', text));
      if (button) empty.append(btn(button, 'Open the team window', () => api.teamOpen(), 'btn primary'));
    };
    if (team.loadError) say(team.loadError);
    else if (!team.mode) say('Team tasks are not set up on this PC yet. Create a team, or join one with its team code.', 'Set up team');
    else if (!team.signedIn) say('Sign in to see your tasks.', 'Sign in');
    else if ($('search').value) say('No matches.');
    else if ($('taskFilter').value === 'done') say('Nothing finished yet.');
    else say('No open tasks. Press Ctrl+N to add one.');
  }

  function renderStatus() {
    const bar = $('teamStatus');
    bar.replaceChildren();
    if (!team.signedIn) return;
    const waiting = team.pending ? ` · ${team.pending} change(s) waiting` : '';
    if (team.mode === 'host') bar.append(el('span', team.serverError ? 'err' : 'ok', team.serverError ? `Hub not running: ${team.serverError}` : '● This PC is the team hub'));
    else if (team.online) bar.append(el('span', 'ok', `● Synced${team.syncedAt ? ' ' + ago(team.syncedAt) : ''}${waiting}`));
    else bar.append(el('span', '', `○ Offline, changes are kept on this PC${waiting}`));
    if (team.problem) {
      bar.append(el('span', 'err', team.problem), btn('Dismiss', 'Hide this message', () => send('clearProblem'), 'link-btn'));
    }
  }

  // ---------- actions ----------
  async function setStatus(t, status) {
    if (t.status === status) return;
    const r = await queue('task.update', t.id, { status });
    if (r.ok) toast(`${STATUS[status]}: ${t.title}`); else toast(r.error, 'err');
  }

  async function copyTitle(t) {
    await api.useText(t.title, false);
    toast('Title copied');
  }

  async function remove(t) {
    if (!canEditAll(t)) { toast('Only an admin can delete an assigned task.', 'err'); return; }
    if (!(await api.confirm('Delete this task?', t.title))) return;
    const r = await queue('task.delete', t.id);
    if (!r.ok) toast(r.error, 'err');
  }

  // ---------- new / edit dialog ----------
  const FIELDS = { title: 'tTitle', description: 'tDesc', status: 'tStatus', priority: 'tPriority', projectId: 'tProject', due: 'tDue', assigneeId: 'tAssignee', notes: 'tNotes' };

  function options(select, entries, value) {
    select.replaceChildren(...entries.map(([id, label]) => { const o = el('option', '', label); o.value = id; return o; }));
    select.value = value;
  }

  function openDialog(task, prefill = {}) {
    if (!data()) { toast(team.mode ? 'Sign in to your team first.' : 'Set up or join a team first.', 'err'); return; }
    editing = task;
    const me = data().me.id;
    const t = task || { title: '', description: '', notes: '', status: 'todo', priority: 'normal', due: '', projectId: '', assigneeId: me, ...prefill };

    const projects = data().projects.filter((p) => isAdmin() || p.memberIds.includes(me) || p.id === t.projectId);
    options($('tProject'), [['', 'No project'], ...projects.map((p) => [p.id, p.name])], t.projectId);
    const people = data().users.filter((u) => u.active !== false || u.id === t.assigneeId);
    options($('tAssignee'), people.map((u) => [u.id, u.id === me ? `${u.name} (me)` : u.name]), t.assigneeId);
    $('tAssigneeWrap').hidden = !isAdmin();

    for (const [key, id] of Object.entries(FIELDS)) if (key !== 'assigneeId' && key !== 'projectId') $(id).value = t[key];
    // on a task someone else gave you, only progress can change
    const all = canEditAll(task);
    for (const [key, id] of Object.entries(FIELDS)) $(id).disabled = !all && key !== 'status' && key !== 'notes';

    $('tHeading').textContent = task ? (all ? 'Edit task' : 'Update progress') : 'New task';
    $('tError').textContent = '';
    $('taskModal').hidden = false;
    $(all ? 'tTitle' : 'tNotes').focus();
  }

  function closeDialog() { $('taskModal').hidden = true; editing = null; if (tab !== 'tools') $('search').focus(); }

  async function save() {
    const values = {};
    for (const [key, id] of Object.entries(FIELDS)) {
      if ($(id).disabled || (key === 'assigneeId' && !isAdmin())) continue;
      values[key] = key === 'title' ? $(id).value.trim() : $(id).value;
    }
    if (values.title === '') { $('tError').textContent = 'A task needs a title.'; return; }

    let r;
    if (editing) {
      // send only what changed, so a teammate's other edits survive
      const changes = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== editing[k]));
      if (!Object.keys(changes).length) { closeDialog(); return; }
      r = await queue('task.update', editing.id, changes);
    } else {
      r = await queue('task.create', null, values);
    }
    if (!r.ok) { $('tError').textContent = r.error; return; }
    toast(editing ? 'Task saved' : 'Task added');
    closeDialog();
  }

  $('tSave').onclick = save;
  $('tCancel').onclick = closeDialog;
  $('tTitle').addEventListener('input', () => { $('tError').textContent = ''; });
  $('taskFilter').addEventListener('change', () => { selected = 0; render(); $('search').focus(); });
  api.onTeam(update);

  return {
    count,
    render,
    // called when the tab is opened: show what we have, then fetch the latest
    async open() {
      await send('state');
      if (team.signedIn) send('sync');
    },
    load: () => send('state'),
    // title from the first line, the rest becomes details
    async create(text = '') {
      if (!team.mode) await send('state');
      const [first = '', ...rest] = String(text).trim().split('\n');
      openDialog(null, { title: first.trim().slice(0, 200), description: (first.length > 200 ? String(text).trim() : rest.join('\n')).trim() });
    },
    onKey(e) {
      const t = visible[selected];
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === 'b') { e.preventDefault(); api.teamOpen(); return; }
      if (!t) return;
      if (e.key === 'Enter') {
        if (document.activeElement?.tagName === 'BUTTON') return;
        e.preventDefault();
        if (e.ctrlKey) setStatus(t, NEXT[t.status]); else openDialog(t);
      } else if (e.ctrlKey && k === 'm') { e.preventDefault(); setStatus(t, 'done'); }
      else if (e.ctrlKey && k === 'd') { e.preventDefault(); remove(t); }
      else if (e.ctrlKey && k === 'c' && $('search').selectionStart === $('search').selectionEnd && !String(getSelection())) { e.preventDefault(); copyTitle(t); }
    },
    onModalKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); closeDialog(); }
      else if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); save(); }
    },
  };
})();
