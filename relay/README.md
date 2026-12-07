# Dexter relay

Lets your team work from outside the office: tasks, notifications and screen sharing.
File sharing stays on the office network. The relay cannot read team data.

## You need

- Ubuntu 22.04 or newer, with `sudo`
- A public IP address (a domain pointing to it also works)
- About 1 CPU core, 1 GB RAM

## 1. Copy this folder to the server

From the project folder on your PC (or use WinSCP):

```
scp dist/dexter-relay.tar.gz user@YOUR-SERVER-IP:~
```

## 2. Install (on the server)

```
mkdir -p ~/dexter-relay && tar -xzf ~/dexter-relay.tar.gz -C ~/dexter-relay
cd ~/dexter-relay
sudo bash install.sh YOUR-SERVER-IP
```

The installer prints your **relay link** (`dexter-relay://…`). Keep it private.

## 3. Open the ports

In your VPS provider's firewall (the installer handles `ufw` itself):

| Port | Used for |
|---|---|
| 41880/tcp | the relay |
| 3478/tcp and udp | TURN (screen video) |
| 49160–49400/udp | TURN video traffic |

## 4. Connect the admin PC

1. Install the same app version on every PC.
2. On the admin (hub) PC: **Team board → Account & backup → Outside access**.
3. Paste the link, **Save**. It should say *Connected to your relay*.

## 5. Connect users

**Users who are in the office at least once:** nothing to do. Their app receives the link at the next sync, and switches to the relay by itself when they leave.

**Users who have never been in the office:** send them the team code and the relay link privately.
They choose **Join a team**, enter both, then sign in.

The admin PC must be **on and connected to the internet** for anyone outside to sync. While it is off,
changes are kept on each PC and sent later.

## Check that it works

On the server:

```
cd ~/dexter-relay
sudo bash check.sh
```

Then from a Windows PC, in PowerShell (this also tests your provider's firewall):

```
Test-NetConnection YOUR-SERVER-IP -Port 41880
```

`TcpTestSucceeded : True` means the port is open.

## Looking after it

| Task | Command |
|---|---|
| Is it running? | `systemctl status dexter-relay coturn` |
| Logs | `journalctl -u dexter-relay -n 50` |
| Update | copy the new folder, run `sudo bash install.sh YOUR-SERVER-IP` again |
| New link (for example when someone leaves) | `sudo NEW_KEY=1 bash install.sh YOUR-SERVER-IP`, then paste the new link on the admin PC |
| Remove | `sudo bash uninstall.sh` |

After a new link, users get it at their next sync in the office. Anyone only outside needs it sent again.

## If something fails

- **"Not connected" on the admin PC:** run `sudo bash check.sh` on the server. If it passes, your provider's firewall is blocking port 41880. Then press **Reconnect**.
- **Tasks sync but the screen stays black:** the TURN ports (3478, 49160–49400) are closed.
- **"Check that the date and time are correct":** set both PCs to automatic time.
