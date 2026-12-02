## What changed

<!-- One paragraph. What does this PR do? -->

## Why

<!-- The problem it solves. Link the issue: Closes #123 -->

## Platforms tested

- [ ] Linux
- [ ] macOS
- [ ] Windows 10/11
- [ ] npm install from a packed tarball (`npm pack`)

## Verification

<!-- Paste the commands you ran and their output. -->

```text

```

## Checklist

- [ ] `node scripts/test-warp.js` passes.
- [ ] `node --check` passes on every changed JavaScript file.
- [ ] `bash -n` passes on every changed shell file.
- [ ] The PowerShell parser passes on every changed `.ps1` file.
- [ ] Every changed `.js`, `.ps1`, `.cmd`, and `.sh` file is pure ASCII.
- [ ] The README command tables match the build that owns the command.
- [ ] `CHANGELOG.md` has an entry for a user-visible change.
- [ ] The change never deletes a session row or a message row.
- [ ] A new command has a dry-run path if it writes to the database.

## Notes for the reviewer

<!-- Anything that needs context: a trade-off, a platform you could not test, a follow-up. -->
