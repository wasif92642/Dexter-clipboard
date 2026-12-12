<div align="center">

<img src="src/assets/icon.png" width="88" alt="Dexter Clipboard icon">

# Dexter Clipboard

**Your team's clipboard, tasks and tools in one place.**

A tray app for Windows and Ubuntu/Debian. Self-hosted, no cloud account, no sign-up.

[![tests](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-555)

[Install](#install) · [Team setup](#team-tasks) · [Outside the office](#working-from-outside-the-office) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

![Team task board](docs/screenshots/board.png)

</div>

## Why

Small tech teams often juggle a clipboard manager, a task board, a remote-help tool, a file-sharing service and a handful of websites for decoding tokens. Dexter Clipboard puts the everyday parts of those one shortcut away, and keeps the data on your own machines. One PC in the office acts as the team hub; there is no server to buy unless you want to work from outside.

| | |
|---|---|
| ![Clipboard history](docs/screenshots/history.png) | ![Developer tools](docs/screenshots/tools.png) |
| **Clipboard history** with pins and snippets | **Developer tools** that run on your PC |

![Sign-in screen](docs/screenshots/sign-in.png)

**Project status:** young and under active development. Automated tests cover the app on Windows. The Linux package and the relay for outside access have had little real-world testing, so try them with a few people first. Releases are not code-signed.

## What it does

- **Clipboard history** for text and images, with pinned items, snippets and paste-as transforms
- **Sticky notes** on the desktop
- **Team tasks** over your office network: admin and employee accounts, projects, offline work, no IP addresses to type
- **Developer tools**: JSON, JWT, Base64, URL, timestamps, UUIDs, passwords, hashes, case conversion, SQL `IN` lists and more
- **File sharing** between team PCs on the local network, encrypted, accepted by the receiver
- **Screen sharing and remote help** between team PCs, only with the consent of the person sharing
- **Popup notifications** for assigned and updated tasks, on Windows and Linux
- **Daily backups**, for your own data and (on the admin PC) for the whole team

## Install

**Windows:** run `DexterClipboard-Setup-<version>.exe`. Quit an older version from the tray first. SmartScreen may warn because the app isn't code-signed: **More info → Run anyway**.

**Ubuntu / Debian (64-bit Intel/AMD):**

```bash
sudo apt install ./dexter-clipboard_<version>_amd64.deb
```

To remove it: `sudo apt remove dexter-clipboard`. See [Linux notes](#linux-notes).

## Shortcuts

| Where | Keys | Action |
|---|---|---|
| Anywhere | **Ctrl+Alt+V** | Clipboard history |
| Anywhere | **Ctrl+Alt+P** | Pinned items |
| Anywhere | **Ctrl+Alt+K** | My tasks |
| Anywhere | **Ctrl+Alt+U** | Developer tools |
| Anywhere | **Ctrl+Alt+S** | Send files to a teammate |
| Anywhere | **Ctrl+Alt+N** | New sticky note |
| Anywhere | **Ctrl+Alt+1 … 9** | Paste pinned item #1…#9 |
| While sharing | **Ctrl+Alt+X** | Stop screen sharing |
| Popup | Ctrl+1 … 6, or Tab | Switch tabs |
| Popup | type, ↑ ↓, Esc | Search, move, close |
| History / Pinned | Enter / Ctrl+Enter | Paste / copy only |
| History / Pinned | Alt+1…9 | Paste the Nth visible item |
| History / Pinned | Ctrl+P / Ctrl+D / Ctrl+E | Pin / delete / edit |
| History / Pinned | Right-click | Paste as…, create task, send to note, open in developer tools |
| Pinned | Ctrl+↑ / Ctrl+↓ | Reorder |
| Tasks | Enter / Ctrl+Enter | Open task / move to next status |
| Tasks | Ctrl+M / Ctrl+N / Ctrl+D | Done / new / delete |
| Tasks | Ctrl+C / Ctrl+B | Copy title / open the full board |
| Tools | Alt+↑↓ | Change tool |
| Tools | Ctrl+Enter / Ctrl+Shift+Enter / Ctrl+U | Copy result / paste it / use it as input |
| Sticky note | Ctrl+N / Ctrl+W | New note / close note (it's kept) |

The global shortcuts can be changed in the popup's Settings.

## Team tasks

One PC, the admin's, is the **hub**. Everyone else finds it automatically on the same network.

1. **Admin:** open the popup, choose **▦ Board → Create a team**. Allow the app through the firewall for private networks when asked.
2. Share the **team code** (like `ABCD-EFGH-JKLM`) shown on the board.
3. Add a username and password for each person under **Members**.
4. **Employees:** install the app, choose **▦ Board → Join a team**, enter the code, then sign in.

| | Admin | Employee |
|---|---|---|
| See tasks | Everyone's | Their own |
| Create tasks | For anyone | For themself |
| Change a task someone assigned to them | Everything | Status and progress notes |
| Delete tasks | Any | Ones they created |
| Manage accounts and projects | Yes | No |

**Forgot a password?** An admin can set a new one for anyone under **Team members → Edit**. If the only admin forgot theirs: quit the app on the hub PC (tray icon → Quit), then from this source folder run `node scripts/reset-password.js <username>` and type a new password. A wrong username lists the accounts. Nothing else changes, and a copy of the old data is kept as `team-server.json.before-reset`. Anyone who can use the hub PC's Windows account can do this, so keep that account locked.

**Offline:** each PC keeps its own copy. Changes made while the hub is out of reach are queued and sent when it is back. The admin can assign tasks with nobody else online; each person receives them the next time their PC reaches the hub.

**Limits**

- The admin PC must be on, with the app running, for anything to sync between people.
- Discovery uses network broadcast, so it does not cross subnets or VLANs.
- Firewalls must allow TCP 41878 and UDP 41877 on the admin PC. The installers set this up: the Windows one allows the app on **private and domain** networks (an "only me" install asks for administrator approval once), and the `.deb` adds `ufw` rules for private network addresses if `ufw` is on. A Windows network marked **Public** stays blocked. On Linux with `ufw` on, file sending and screen sharing may still need ports opened by hand.
- Clipboard history and sticky notes are **never** sent to the hub or the admin.

## Projects

On the board open **Projects → New project**, name it and tick its members. Create as many as you need. You can also tick a person's projects under **Team members → Edit**.

## Working from outside the office

Optional. Run your own small relay on an Ubuntu server: see [relay/README.md](relay/README.md). Tasks and screen sharing then work from anywhere; file sharing stays on the office network. From outside, screen sharing always asks the person first, even with anytime access.

## Sending files

Press **Ctrl+Alt+S** (or tray → **Send files**). Drag files or folders onto a name, or use **Send files… / Send folder…**.

- The other person must click **Accept**, in a popup or on the same page. Offers expire after two minutes.
- Files go straight between the two PCs, encrypted. They never pass through the internet or the admin PC; only the offer does.
- Local network only. Both people must be signed in and online.
- Received files are saved in **Downloads/Dexter Files**, or the folder you choose under **Settings → Received files**. Nothing is overwritten or opened automatically.
- Allow the app through the firewall on private networks. The **sender's** PC must accept the connection.
- Up to 20,000 files at a time; zip larger folders. Empty folders are not sent. A stopped transfer starts again from the beginning.

## Screen sharing

Board → **Screen sharing**.

| Who starts | Buttons | Who must accept |
|---|---|---|
| Admin | Ask to view / Ask to control | The employee, in a popup |
| Employee | Share my screen / Share with control | The admin, in a popup |

- Nothing is shown until that popup is accepted, unless the person has switched on anytime access (below). Unanswered requests expire after a minute.
- When asked for control, the person sharing may allow viewing only.
- While sharing, a red bar stays on screen with **Stop control** and **Stop sharing**. **Ctrl+Alt+X** also stops it.
- Both PCs need to be online and on the same network. Video and input go directly between them, encrypted. Allow the app through the firewall on both.
- The viewer has a **Full screen** button (or **Ctrl+Alt+F**). Esc and other keys still go to the other PC.
- The main screen is shown first. With more than one monitor, the viewer picks which one from a list. No sound is sent.
- On Linux, control needs an X11 session (choose **Ubuntu on Xorg** at the login screen, Ubuntu 24.04 and older); Wayland is view only and the desktop picks the screen.
- **Online, requests off** means that person has unticked *Let admins ask to see my screen* on their own PC. Only they can tick it again.
- Sessions are listed under *Recent sessions*. Employees can turn off incoming requests on the same page.

### Anytime access (connect without asking)

On the PC to be reached: **Screen sharing → Allow anytime access…**, choose whether control is included, and enter your password. Admins can then connect without a popup there.

- The red bar still appears for every session, and the history marks it *anytime access*.
- Turn it off on the same page or from the tray icon. Signing out turns it off too.
- The PC must be switched on, signed in to Windows or Linux, with the app running. A locked or sleeping PC cannot be used.
- It cannot be switched on during a screen-sharing session, and is not available on Wayland.

### Programs running as administrator (Windows)

Control normally cannot operate windows that run as administrator. During a session with control, the person at that PC can click **Allow admin programs** and approve the Windows prompt. It lasts until that session ends.

- Someone must be at the PC: the admin cannot approve the prompt remotely, including with anytime access.
- On a standard (non-administrator) account, Windows asks for an administrator's password.
- The lock screen and the Windows permission prompts themselves can never be seen or clicked.

## Backups

Choose a folder under **Settings → Daily backup**.

- **Every PC:** once a day, history, pinned items, notes, settings and your own team tasks go into one file, `DexterClipboard-Backup.json`.
- **Admin PC, additionally:** the whole team (accounts, projects, all tasks) goes into `Team/TeamBackup-YYYY-MM-DD.json`; the last 30 days are kept. Restore it from the board on a new admin PC.

The team backup holds the hub's private key and password hashes. Keep it somewhere only admins can read.

## Linux notes

Check your session with `echo $XDG_SESSION_TYPE`.

- **x11:** shortcuts and auto-paste work.
- **wayland:** apps can't type into other apps, so choose an item and press **Ctrl+V** yourself. Clipboard capture runs through XWayland and may miss copies on some desktops.

On GNOME the app adds its shortcuts to the system keyboard settings when it starts (named "Dexter Clipboard: …"). They stay after uninstalling, so delete them there if you remove the app. On other Wayland desktops add them yourself: `dexter-clipboard --show=all|pinned|tasks|tools`, `--new-note`, `--paste-pin=1`.

If there is no tray icon, enable the *AppIndicator* extension.

## Data and command line

Data lives in `%APPDATA%\Dexter Clipboard` (Windows) or `~/.config/Dexter Clipboard` (Linux).

Switches: `--show=all|pinned|notes|tasks|tools|settings|team`, `--new-note`, `--paste-pin=1..9`, `--backup-now`, `--restore=<file>`.

## Develop

```
npm install
npm start
npm test             # unit tests, no Electron window needed
npm run dist         # Windows installer in dist/
npm run dist:linux   # .deb in dist/ (can be built on Windows too)
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing code.

## License

[MIT](LICENSE)
