# Contributing to OpenCode-Unlimited

Thanks for taking the time to contribute. This project is a command-line tool,
so the bar is simple: it has to work on the platform it claims, it has to fail
honestly, and it must not damage a user's sessions.

## Ways to contribute

- **Bug report** -- use the bug report form. Include the command, the output,
  your OS, and your Node version.
- **Feature request** -- use the feature request form. Describe the problem
  before the solution.
- **Documentation** -- corrections to the README, command descriptions, and
  troubleshooting entries are genuinely useful.
- **Code** -- bug fixes, platform fixes, and small features. Open an issue
  first for anything larger than a one-file change.
- **Accessibility** -- see [ACCESSIBILITY.md](ACCESSIBILITY.md) for the known
  barriers and how to report a new one.

## Development setup

Requirements:

- Node.js 22.5 or newer (the session tools use `node:sqlite`).
- Git.
- Optional: PowerShell 7 for the Windows build, `wgcf` and `wireproxy` for the
  Linux WARP backend.

```bash
git clone https://github.com/SofyanEkaFebriyanto/opc-ulmt.git
cd opc-ulmt
node --version          # must be 22.5+
```

There are no runtime dependencies and no build step. The CLI runs directly from
the checkout:

```bash
node bin/opencode-unlimited help
```

## Repository layout

| Path | Purpose |
|---|---|
| `bin/opencode-unlimited` | Node CLI, used on Linux, macOS, and npm |
| `bin/opencode-unlimited.ps1` | PowerShell CLI, used on Windows |
| `bin/opencode-unlimited.cmd` | Windows dispatcher: `warp` and `watch` go to Node, everything else to PowerShell |
| `lib/` | WARP engine, autostart renderer, database tools, identity, log watcher, proxy bridge |
| `plugins/unlimited-shield.js` | The OpenCode plugin installed by `on` |
| `setup-linux.sh`, `setup-macos.sh`, `setup-windows.ps1` | Full bootstrap installers |
| `scripts/` | Release build and the WARP test harness |
| `.github/workflows/` | CI and release automation |

## Tests and checks

Run these before opening a pull request:

```bash
node scripts/test-warp.js
```

That is the WARP engine suite: block comparison, account rotation, tunnel
lifecycle, autostart rendering, and the Windows Task Scheduler XML.

The same checks CI runs:

```bash
# JavaScript syntax
for f in plugins/*.js lib/*.js bin/opencode-unlimited; do node --check "$f"; done

# Shell syntax
bash -n install.sh scripts/release.sh setup-linux.sh setup-macos.sh

# PowerShell syntax (PowerShell 7)
pwsh -NoProfile -Command '
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile(
    (Resolve-Path "bin/opencode-unlimited.ps1").Path, [ref]$null, [ref]$errors)
  if ($errors.Count) { $errors | ForEach-Object { Write-Error $_.Message } }
'

# The CLI answers
node bin/opencode-unlimited help
```

### ASCII-only rule

Every `.js`, `.ps1`, `.cmd`, and `.sh` file must be pure ASCII. The CI job fails
on a single non-ASCII byte. Use `->` instead of an arrow, `>=` instead of the
symbol, and plain quotes.

### Style

- CommonJS only. No bundler, no transpiler, no runtime dependency.
- Two-space indentation in JavaScript.
- Prefer `node:` prefixed built-ins (`node:fs`, `node:path`).
- Error messages say what failed and what to run next.
- Never delete a session row or a message row. If an operation rewrites ids, it
  compares row counts before and after and rolls back on mismatch.

## Adding a command

The two builds share the same data files but not the same dispatcher:

1. Add the handler to the build that should own it.
2. Add the command to the help text in that build.
3. Add a row to the right table in the README: "Core commands" for the Node
   build, "Windows extras" for the PowerShell build.
4. If the command touches sessions, add a dry-run path and test it on a copy of
   a real database.

## Commit messages

Use a short imperative subject, optionally with a conventional prefix:

```
fix: keep the legacy warp route during setup
docs: explain the two builds
feat: add a dry-run to reset
test: cover IPv6 /64 block comparison
```

One logical change per commit. If a change touches both builds, say so in the
body.

## Pull requests

The PR template asks for four things:

1. What changed and why.
2. Which platforms you tested (Linux, macOS, Windows, npm install).
3. The commands you ran to verify it.
4. Whether the README needs an update.

Small PRs are reviewed quickly. Large PRs should start as an issue so the
direction is agreed before the code is written.

## Release process (maintainers)

1. Update `CHANGELOG.md` and the version in `package.json`.
2. Run `bash scripts/release.sh` and confirm the archives and `SHA256SUMS`.
3. Commit, tag `vX.Y.Z`, and push the tag.
4. The release workflow builds the artifacts and publishes the GitHub Release.
5. Publish npm with `npm publish --access public`.
6. Verify `npm view opc-ulmt version` and the release assets.

## License

By contributing, you agree that your contribution is licensed under the GNU
General Public License v3.0 or later, the same license as the project.
