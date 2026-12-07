const api = window.clip;
const $ = (id) => document.getElementById(id);

api.toastGet().then((data) => {
  if (!data) return;
  $('title').textContent = data.title;
  $('body').textContent = data.body;
  $('actions').replaceChildren(...data.actions.map((a) => {
    const b = document.createElement('button');
    b.className = 'btn' + (a.primary ? ' primary' : '');
    b.dataset.id = a.id;
    b.textContent = a.label;
    b.onclick = () => api.toastAnswer(a.id);
    return b;
  }));
  // a question is only answered by its buttons
  if (!data.actions.length) $('body').onclick = () => api.toastAnswer('open');
});
$('close').onclick = () => api.toastAnswer('close');
