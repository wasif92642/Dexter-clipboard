const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('clip', {
  getState: invoke('get-state'),
  paste: invoke('paste'),
  copy: invoke('copy'),
  togglePin: invoke('toggle-pin'),
  remove: invoke('delete'),
  clear: invoke('clear'),
  hide: invoke('hide'),
  pinMove: invoke('pin-move'),
  saveText: invoke('save-text'),
  setSettings: invoke('set-settings'),
  contextMenu: invoke('context-menu'),
  // sticky notes
  noteNew: invoke('note-new'),
  noteOpen: invoke('note-open'),
  noteGet: invoke('note-get'),
  noteUpdate: invoke('note-update'),
  noteClose: invoke('note-close'),
  noteDelete: invoke('note-delete'),
  // backup
  backupPickDir: invoke('backup-pick-dir'),
  backupNow: invoke('backup-now'),
  backupRestore: invoke('backup-restore'),
  backupOpenFolder: invoke('backup-open-folder'),
  // developer tools
  toolList: invoke('tools-list'),
  toolRun: invoke('tool-run'),
  useText: invoke('use-text'),
  onOpenTool: (fn) => ipcRenderer.on('open-tool', (_e, text) => fn(text)),
  // team workspace
  teamOpen: invoke('team-open'),
  confirm: invoke('confirm'),
  team: invoke('team'),
  onTeam: (fn) => ipcRenderer.on('team-state', (_e, s) => fn(s)),
  // popup notifications
  toastGet: invoke('toast-get'),
  toastAnswer: invoke('toast-answer'),
  // screen sharing
  remoteState: invoke('remote-state'),
  remoteStart: invoke('remote-start'),
  remoteCancel: invoke('remote-cancel'),
  remoteInfo: invoke('remote-info'),
  remoteReady: invoke('remote-ready'),
  remoteSend: invoke('remote-send'),
  remoteInput: invoke('remote-input'),
  remoteRevoke: invoke('remote-revoke'),
  remoteEnd: invoke('remote-end'),
  remoteFullScreen: invoke('remote-fullscreen'),
  remoteAnytime: invoke('remote-anytime'),
  remoteMonitor: invoke('remote-monitor'),
  remoteElevate: invoke('remote-elevate'),
  onRemoteState: (fn) => ipcRenderer.on('remote-state', (_e, s) => fn(s)),
  onRemoteSignal: (fn) => ipcRenderer.on('remote-signal', (_e, d) => fn(d)),
  // file sharing
  filesState: invoke('files-state'),
  filesPick: invoke('files-pick'),
  filesSend: invoke('files-send'),
  filesAnswer: invoke('files-answer'),
  filesCancel: invoke('files-cancel'),
  filesReveal: invoke('files-reveal'),
  filesChooseFolder: invoke('files-choose-folder'),
  filesDefaultFolder: invoke('files-default-folder'),
  filesOpenFolder: invoke('files-open-folder'),
  pathOf: (file) => webUtils.getPathForFile(file), // for dropped files
  onFilesState: (fn) => ipcRenderer.on('files-state', (_e, s) => fn(s)),
  onOpenPage: (fn) => ipcRenderer.on('open-page', (_e, page) => fn(page)),
  // events
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onOpenTab: (fn) => ipcRenderer.on('open-tab', (_e, t) => fn(t)),
  onEdit: (fn) => ipcRenderer.on('edit', (_e, id) => fn(id)),
  onNewTask: (fn) => ipcRenderer.on('new-task', (_e, text) => fn(text)),
});
