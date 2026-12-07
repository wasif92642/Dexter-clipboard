# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting, or contact the maintainers privately.

## What is protected

- Passwords are stored on the hub as salted scrypt hashes.
- Team traffic is encrypted per request (X25519, HKDF-SHA-256, AES-256-GCM).
- Joining requires the team code, a fingerprint of the hub's key, so a PC will not talk to a different hub.
- The hub checks every permission itself, and locks a username for a minute after five wrong passwords.
- Clipboard history and sticky notes never leave the PC.

## Screen sharing

- The PC being shown starts capturing only after a click on that PC, unless its user has switched on anytime access.
- Anytime access is off by default, is switched on only at that PC with the user's password, applies to that team account only, and is not part of settings or backups. The red bar is always shown. **While it is on, any admin of the team can see and (if allowed) control the PC when nobody is watching.**
- "Allow admin programs" starts a second input helper through the Windows administrator prompt, for one session. It takes commands only from the app's own process over a randomly named pipe. Software already running under your account could still interfere with the app or with this helper as it starts, so approve it only on a PC you trust.
- If the Windows administrator prompt is switched off on a PC, nothing asks for approval there.
- The hub allows only admins to view, and only the invited person to accept.
- Whether control is allowed is enforced on the PC being controlled. Input from the network is checked against fixed lists before use.
- Video and input use WebRTC (DTLS/SRTP) directly between the two PCs.
- **Control gives the admin whatever you can do on your PC.** Allow it only when you expect it, and watch while it runs.
- Anyone who controls the admin PC (the hub) or has an admin password can send requests. They need your click, except while anytime access is on.
- A person you give control to can do what you can, including changing files and settings on your PC.

## File sharing

- Nothing is received until the person accepts. What arrives must match the file count and size that were offered.
- Files go directly between the two PCs with AES-256-GCM, using a one-time key. The key travels with the offer through the hub, so whoever controls the hub PC could obtain it.
- Only local network addresses are used. The sender's listening port closes after one transfer or two minutes.
- File names from the other PC are cleaned so they cannot be written outside the receive folder.
- Files are not scanned for viruses. Windows is told they came from another PC; keep your antivirus on.

## Relay (optional)

- Team messages stay encrypted between each PC and the hub; the relay cannot read or change them. It can see who connects, when, and how much data, and it can block traffic.
- Connections to the relay use TLS with the certificate fingerprint from the relay link. Using the relay needs the link's key; being a team's hub also needs the hub's private key.
- Requests through the relay must be recent and are accepted once. (The hub forgets which it has seen when it restarts, so a recorded request could be repeated within ten minutes of that.)
- **Everyone on the team holds the relay link.** It does not give access to team data, but it allows use of your server's bandwidth. Make a new link when someone leaves.
- With a relay, someone who has a username and password can sign in from anywhere. Use long passwords.
- Screen video relayed by coturn stays encrypted end to end.

## Known limits

On the office network, use team features only if you trust that network.

- Data on disk is **not encrypted**: clipboard history (including any password you copied), notes, cached team tasks, the sign-in token and backups. Rely on your operating system account and disk encryption.
- Anyone on the network can see that a team exists, its name and its code. They still need a username and password.
- Requests carry no timestamp, so someone who records traffic could send an account change again. Task changes are protected against repeats.
- A team backup contains the hub's private key. Whoever has it can impersonate the hub.
- The design has not had an independent security review.
