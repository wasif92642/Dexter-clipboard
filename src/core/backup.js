// The personal daily backup: everything in one JSON file.
const fs = require('fs');
const path = require('path');
const { newId } = require('./library');

const BACKUP_NAME = 'DexterClipboard-Backup.json';
const dayKey = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA');
const backupFile = (library) => (library.settings.backupDir ? path.join(library.settings.backupDir, BACKUP_NAME) : '');

async function writeBackup(library, extra = {}) {
  const { settings } = library;
  if (!settings.backupDir) throw new Error('Choose a backup folder first.');
  await fs.promises.mkdir(settings.backupDir, { recursive: true });

  const items = [];
  for (const it of library.items) {
    if (it.type !== 'image') { items.push(it); continue; }
    if (!settings.backupIncludeImages) continue;
    try {
      const imgData = (await fs.promises.readFile(library.imagePath(it.img))).toString('base64');
      items.push({ ...it, imgData });
    } catch { /* image file missing - skip */ }
  }

  const { lastBackupAt, lastBackupError, ...keepSettings } = settings;
  const data = {
    app: 'Dexter Clipboard', format: 1, createdAt: new Date().toISOString(),
    settings: keepSettings, items, notes: library.notes.map(({ open, ...n }) => n), ...extra,
  };
  const file = backupFile(library);
  await fs.promises.writeFile(file + '.tmp', JSON.stringify(data));
  await fs.promises.rename(file + '.tmp', file);
  library.updateSettings({ lastBackupAt: Date.now(), lastBackupError: '' });
  return file;
}

function isBackupDue(library) {
  const { backupDir, lastBackupAt } = library.settings;
  if (!backupDir) return false;
  return !lastBackupAt || dayKey(lastBackupAt) !== dayKey() || !fs.existsSync(backupFile(library));
}

// Merge a backup into the current data. Nothing is deleted or overwritten by older data.
function restoreBackup(library, file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.app !== 'Dexter Clipboard' || !Array.isArray(data.items)) throw new Error('This is not a Dexter Clipboard backup file.');
  let addedItems = 0; let addedNotes = 0;

  for (const it of data.items) {
    if (!it || !it.hash) continue;
    const existing = library.items.find((i) => i.hash === it.hash);
    if (existing) {
      if (it.pinned && !existing.pinned) { existing.pinned = true; existing.pinnedAt = it.pinnedAt || Date.now(); }
      if (it.label && !existing.label) existing.label = it.label;
      continue;
    }
    if (it.type === 'image' && it.imgData) {
      const { imgData, ...rest } = it;
      library.items.push({ ...rest, id: newId(), img: library.saveImage(Buffer.from(imgData, 'base64')) });
    } else if (it.type === 'text' && typeof it.text === 'string') {
      library.items.push({ ...it, id: newId() });
    } else continue;
    addedItems++;
  }
  library.items.sort((a, b) => b.createdAt - a.createdAt);

  for (const n of data.notes || []) {
    if (!n || !n.id) continue;
    const existing = library.notes.find((x) => x.id === n.id);
    if (!existing) { library.notes.push({ ...n, open: false }); addedNotes++; }
    else if ((n.updatedAt || 0) > (existing.updatedAt || 0)) Object.assign(existing, { text: n.text, color: n.color, updatedAt: n.updatedAt });
  }
  library.commit();
  return { addedItems, addedNotes };
}

module.exports = { BACKUP_NAME, backupFile, writeBackup, isBackupDue, restoreBackup };
