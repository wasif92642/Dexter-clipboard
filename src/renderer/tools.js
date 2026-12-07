// The popup's Tools tab. This file is only the screen; the tools are in core/devtools.js.
const Tools = (() => {
  let tools = [];
  let current = 'json-format';
  let offered = null; // the newest copy already loaded, so your own edits are not overwritten
  let runs = 0;
  let timer = null;

  const tool = () => tools.find((t) => t.id === current);
  const latestText = () => [...state.items].filter((i) => i.type === 'text').sort((a, b) => b.createdAt - a.createdAt)[0]?.text || '';

  // pick the obvious tool for what was copied
  function detect(text) {
    const t = text.trim();
    if (/^(Bearer\s+)?eyJ[\w-]+\.[\w-]+\.[\w-]*$/i.test(t)) return 'jwt';
    if (/^[[{]/.test(t)) return 'json-format';
    if (/^https?:\/\/\S+\?\S+$/i.test(t)) return 'query';
    if (/^(\d{10}|\d{13})$/.test(t)) return 'timestamp';
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(t)) return 'color';
    return null;
  }

  function setInput(text) {
    $('toolInput').value = text;
    current = detect(text) || current;
  }

  function chip(label, on, onClick) {
    return btn(label, label, onClick, on ? 'on' : '');
  }

  function draw() {
    if (!tool()) return;
    const group = tool().group;
    const groups = [...new Set(tools.map((t) => t.group))];
    $('toolGroups').replaceChildren(...groups.map((g) => chip(g, g === group, () => select(tools.find((t) => t.group === g).id))));
    $('toolChips').replaceChildren(...tools.filter((t) => t.group === group).map((t) => chip(t.label, t.id === current, () => select(t.id))));
  }

  async function run() {
    clearTimeout(timer);
    const t = tool();
    if (!t) return;
    const mine = ++runs;
    const input = $('toolInput').value;
    // timestamp with no input means "now"
    const result = !input.trim() && !t.generator && t.id !== 'timestamp'
      ? { ok: true, output: '' }
      : await api.toolRun(t.id, input);
    if (mine !== runs) return; // a newer run has started
    $('toolOutput').value = result.ok ? result.output : '';
    $('toolError').textContent = result.ok ? '' : result.error;
  }

  // choosing a generator again gives a new value
  function select(id) {
    current = id;
    draw();
    run();
  }

  async function copy() {
    const output = $('toolOutput').value;
    if (!output) return;
    offered = output; // do not load our own result back as the next input
    await api.useText(output, false);
    toast('Copied');
  }

  async function paste() {
    const output = $('toolOutput').value;
    if (!output) return;
    offered = output;
    await api.useText(output, true);
  }

  function chain() {
    const output = $('toolOutput').value;
    if (!output) return;
    $('toolInput').value = output;
    run();
  }

  $('toolCopy').onclick = copy;
  $('toolPaste').onclick = paste;
  $('toolChain').onclick = chain;
  $('toolClear').onclick = () => { $('toolInput').value = ''; run(); $('toolInput').focus(); };
  $('toolLatest').onclick = () => { setInput(latestText()); draw(); run(); };
  $('toolInput').addEventListener('input', () => {
    clearTimeout(timer);
    if (!tool()?.generator) timer = setTimeout(run, 150);
  });

  return {
    async open() {
      if (!tools.length) tools = await api.toolList();
      const latest = latestText();
      if (latest && latest !== offered) { offered = latest; setInput(latest); }
      draw();
      if (!tool().generator || !$('toolOutput').value) await run();
      $('toolInput').focus();
      $('toolInput').select(); // typing or Ctrl+V replaces it
    },
    // from "Open in developer tools" on a history item
    use(text) {
      offered = latestText();
      setInput(text);
    },
    onKey(e) {
      const k = e.key.toLowerCase();
      if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) paste(); else copy(); }
      else if (e.ctrlKey && k === 'u') { e.preventDefault(); chain(); }
      else if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && tools.length) {
        e.preventDefault();
        const at = tools.findIndex((t) => t.id === current);
        select(tools[(at + (e.key === 'ArrowDown' ? 1 : tools.length - 1)) % tools.length].id);
      }
    },
  };
})();
