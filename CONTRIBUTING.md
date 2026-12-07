# Contributing

Thanks for helping. Bug reports, fixes, new developer tools and documentation are all welcome.

## Set up

You need Node 22 or newer.

```
npm install
npm start
npm test
```

If `npm start` says Electron is missing, run `node node_modules/electron/install.js` once.

To run next to your installed copy without touching its data, set a separate profile folder first.

```powershell
$env:DEXTER_DATA_DIR = "$PWD\dist\dev-profile"; $env:DEXTER_TEST = "1"; npm start
```

## Where things are

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Good first contributions:

- A developer tool: one line in `src/core/devtools.js` plus a test
- A paste-as transform in `src/core/transforms.js`
- Support for another Linux desktop's shortcuts in `src/platform/`

## Pull requests

- Open an issue first for large changes.
- Keep one topic per pull request.
- Add or update a test for any behaviour change, and run `npm test`.
- Match the surrounding style: 2 spaces, single quotes, semicolons, short comments that explain why.
- Avoid new runtime dependencies. If one is really needed, say why.
- Test on the platform you changed, and say what you could not test.
- Never commit real clipboard contents, team data, backups or passwords.
- Never test with operating-system keystrokes; see "Testing safely" in the architecture notes.

By contributing you agree that your work is released under the [MIT license](LICENSE).
