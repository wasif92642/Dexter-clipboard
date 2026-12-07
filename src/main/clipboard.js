// Watches the system clipboard, writes items back to it and pastes into other apps.
const { clipboard, nativeImage, ClipboardItem } = require('electron');
const fs = require('fs');
const { sha1 } = require('../core/library');
const { applyTransform } = require('../core/transforms');

module.exports = function createClipboard(ctx) {
  const { library } = ctx;
  const isLinux = process.platform === 'linux';
  let lastHash = null;
  let lastSeq = null;
  let polling = false;

  // Electron 45+ has an async, W3C-style clipboard API
  async function read() {
    const [entry] = await clipboard.read();
    if (!entry) return;
    if (entry.types.includes('text/plain')) {
      const text = await (await entry.getType('text/plain')).text();
      if (text && text.trim() && text.length <= 2_000_000) {
        const hash = 'txt:' + sha1(text);
        if (hash === lastHash) return;
        lastHash = hash;
        library.capture(hash, () => ({ type: 'text', text }));
        return;
      }
    }
    if (entry.types.includes('image/png')) {
      const png = Buffer.from(await (await entry.getType('image/png')).arrayBuffer());
      if (!png.length) return;
      const hash = 'img:' + sha1(png);
      if (hash === lastHash) return;
      lastHash = hash;
      library.capture(hash, () => {
        const { width, height } = nativeImage.createFromBuffer(png).getSize();
        return { type: 'image', img: library.saveImage(png), w: width, h: height };
      });
    }
  }

  async function poll() {
    if (polling || library.settings.paused) return;
    polling = true;
    try {
      if (!isLinux) {
        // only read when Windows says the clipboard changed, so polling is nearly free
        const seq = await ctx.helper.send('seq', 1000);
        if (!/^\d+$/.test(seq) || seq === lastSeq) return;
        lastSeq = seq;
      }
      await read();
    } catch (e) {
      console.error('clipboard poll failed', e);
    } finally {
      polling = false;
    }
  }

  async function copy(item, transform) {
    if (item.type === 'image') {
      const png = fs.readFileSync(library.imagePath(item.img));
      lastHash = 'img:' + sha1(png);
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    } else {
      const text = transform ? applyTransform(item.text, transform) : item.text;
      lastHash = 'txt:' + sha1(text);
      await clipboard.writeText(text);
    }
    library.markUsed(item);
  }

  // The helper re-focuses the app you came from and sends Ctrl+V. If it can't,
  // the item is still on the clipboard for a manual Ctrl+V.
  async function sendPaste() {
    const reply = await ctx.helper.send('paste');
    if (!reply.startsWith('pasted')) console.warn('auto-paste skipped:', reply);
  }

  async function paste(id, transform) {
    const item = library.find(id);
    if (!item) return;
    await copy(item, transform);
    ctx.popup.hide();
    if (library.settings.autoPaste) await sendPaste();
  }

  // Text made inside the app (developer tools, task titles). It is deliberately not
  // marked as already seen, so the watcher adds it to the history like any copy.
  async function useText(text, pasteIt) {
    if (!text) return;
    await clipboard.writeText(String(text));
    if (!pasteIt) return;
    ctx.popup.hide();
    if (library.settings.autoPaste) await sendPaste();
    else await ctx.helper.send('restore');
  }

  async function pastePinned(n) {
    const item = library.pinned()[n - 1];
    if (!item) return;
    await ctx.helper.send('save', 250);
    await copy(item);
    await sendPaste();
  }

  function start() {
    setInterval(poll, isLinux ? 800 : 400);
  }

  return { start, copy, paste, pastePinned, useText };
};
