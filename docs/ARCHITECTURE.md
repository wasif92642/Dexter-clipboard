# Architecture

Plain JavaScript on Electron. No bundler, no framework, no runtime dependencies.

## Folders

| Folder | What lives there | May use Electron? |
|---|---|---|
| `src/core/` | History, backup, text transforms, developer tools | No (unit-testable) |
| `src/team/` | Team workspace: data rules, network, encryption, offline queue | Only `index.js` |
| `src/platform/` | Windows and Linux specifics (paste helper, shortcuts, autostart) | Little |
| `src/main/` | Electron main process, one file per feature | Yes |
| `src/renderer/` | The windows: popup, sticky note, team board | Browser only |
| `src/preload.js` | The only bridge between windows and main (`window.clip`) | Yes |
| `tests/unit/` | `node --test` tests | No |
| `tests/ui/` | Drives the real app through the DevTools protocol | Yes |

## Main process

`main/index.js` creates a `ctx` object, and each feature module is a factory that receives it:

```js
module.exports = function createThing(ctx) {
  // reach other features through ctx.library, ctx.popup, ctx.clipboard, ...
  return { /* public functions */ };
};
```

Windows never touch Node directly (`contextIsolation` is on, `nodeIntegration` off). To add something a window can do: add a handler in `main/ipc.js`, expose it in `preload.js`, call `window.clip.yourThing()`.

## Popup

`renderer.js` owns the tabs, the list, search and keyboard routing. `tasks.js` and `tools.js` each export one object (`Tasks`, `Tools`) that `renderer.js` delegates to for its tab. The scripts share the page's global scope.

The popup hides when it loses focus, so never use `window.confirm` or `alert`; use `api.confirm()`.

## Adding a developer tool

Add one line to `TOOLS` in `src/core/devtools.js`:

```js
'reverse': ['Lines', 'Reverse', (text) => text.split('\n').reverse().join('\n')],
```

The Tools tab picks it up. Add a case to `tests/unit/devtools.test.js`. Tools run on the user's PC and must not call the network.

## Team sync

- The admin PC is the **hub**. `team/store.js` holds the authoritative data and **all permission checks**; never rely on a window to enforce one.
- Clients keep a cached snapshot and an **outbox** of operations (`task.create`, `task.update`, ...). Each has an `opId`, so resending is harmless.
- Updates carry only changed fields; for the same field, the later one wins.
- A sync sends the outbox and receives a full snapshot of what that user may see.
- Discovery is a UDP broadcast. Requests are HTTP, encrypted with X25519 + HKDF + AES-256-GCM. The team code is a fingerprint of the hub's public key. See [SECURITY.md](../SECURITY.md).

## Screen sharing and notifications

- `team/remote-broker.js` (hub): who may ask whom, session history, and relaying connection messages.
- `main/remote.js`: consent popups and session windows. `renderer/remote.js`: the WebRTC connection.
- `core/remote-input.js` validates input; `platform/input.js` performs it (PowerShell `SendInput` on Windows, `xdotool` on X11).
- `core/anytime-access.js` stores the opt-in for connecting without a popup.
- Rule for changes: capture and control must require consent given at that PC (a click for the session, or anytime access switched on there with a password), and a visible bar while sharing. Nothing received from the network may grant or extend that consent.
- `main/notifier.js` draws popup notifications.

Icons are in `renderer/icons.js`; the logo is drawn by `scripts/make-icon.js`.

## File sharing

- `team/files-broker.js` (hub) passes an offer to one person. `team/file-transfer.js` sends the bytes PC to PC (plain Node, unit tested). `main/files.js` asks, shows progress and chooses the folder.
- Rule for changes: never write a received file before the person accepts, and treat every name and size from the network as untrusted.

## Relay (outside access)

- `relay/server.js` runs on a server (no dependencies). It forwards sealed requests between members and the hub's held-open poll, and issues coturn logins.
- `team/relay.js` is the app side: link parsing, certificate pinning, the hub connection.
- `team/client.js` uses the office network first and the relay when the hub is not found.
- Rule for changes: the relay is untrusted. Never send it anything it needs to read, and treat requests that arrive through it as coming from the internet.

## Files on disk

In the app's data folder: `settings.json`, `items.json`, `notes.json`, `images/`, `team-client.json`, `remote-access.json` (only while anytime access is on), and on the hub `team-server.json`.

## Testing safely

- `DEXTER_DATA_DIR=<folder>` uses a separate profile, so an installed copy is untouched.
- `DEXTER_TEST=1` registers no global shortcuts, does not read the clipboard, makes the paste helper do nothing and keeps the popup open. Screen sharing sends a generated picture and logs control events instead of performing them.
- `DEXTER_TEAM_HOST`, `DEXTER_TEAM_PORT`, `DEXTER_TEAM_UDP` keep team tests on loopback.

**Never test by sending operating-system keystrokes or mouse clicks.** They land in whatever window has focus. Drive the app through `--remote-debugging-port` as `tests/ui/` does. Test mode does not block writing to the clipboard, so UI tests must not trigger copy or paste.
