const $ = (id) => document.getElementById(id);
const api = window.clip;
const id = new URLSearchParams(location.search).get('id');
let note = null;

const ta = $('text');
let saveTimer = null;

function setColor(color, colors) {
  document.documentElement.style.setProperty('--note', colors[color] || colors.yellow);
  document.querySelectorAll('.dot').forEach((d) => d.classList.toggle('on', d.dataset.c === color));
}
function updateCount() {
  const words = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
  $('count').textContent = words ? `${words} word${words === 1 ? '' : 's'}` : '';
}

api.noteGet(id).then(({ note: n, colors }) => {
  if (!n) { window.close(); return; }
  note = n;
  ta.value = n.text;
  for (const [name, hex] of Object.entries(colors)) {
    const d = document.createElement('button');
    d.className = 'dot'; d.dataset.c = name; d.style.background = hex; d.title = name[0].toUpperCase() + name.slice(1);
    d.onclick = () => { api.noteUpdate(id, { color: name }); setColor(name, colors); };
    $('colors').append(d);
  }
  setColor(n.color, colors);
  $('topBtn').classList.toggle('on', !!n.onTop);
  updateCount();
  if (!n.text) ta.focus();
});

ta.addEventListener('input', () => {
  updateCount();
  $('status').textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await api.noteUpdate(id, { text: ta.value });
    $('status').textContent = 'Saved';
  }, 350);
});

function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; return api.noteUpdate(id, { text: ta.value }); }
  return Promise.resolve();
}

$('newBtn').onclick = () => api.noteNew('');
$('topBtn').onclick = () => {
  const on = !$('topBtn').classList.contains('on');
  $('topBtn').classList.toggle('on', on);
  $('topBtn').title = on ? 'Stop keeping on top' : 'Keep on top';
  api.noteUpdate(id, { onTop: on });
};
$('delBtn').onclick = async () => { await flush(); await api.noteDelete(id); };
$('closeBtn').onclick = async () => { await flush(); api.noteClose(id); };

document.addEventListener('keydown', async (e) => {
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === 'n') { e.preventDefault(); api.noteNew(''); }
  if (e.ctrlKey && k === 'w') { e.preventDefault(); await flush(); api.noteClose(id); }
});
window.addEventListener('beforeunload', () => { if (saveTimer) api.noteUpdate(id, { text: ta.value }); });
