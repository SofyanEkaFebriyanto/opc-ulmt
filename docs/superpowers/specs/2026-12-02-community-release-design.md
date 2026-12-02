# Community, packaging, and release design

Date: 2026-12-02
Status: approved

## Goal

Turn the repository from a code dump into a project people can find, trust, install, and contribute to:

- a README that reads like a product page instead of a wall of text;
- a real license;
- an npm package plus the existing Scoop manifest;
- a tagged release with verifiable artifacts;
- the full GitHub community profile (description, CoC, contributing, security, issue and PR templates, accessibility, support).

## Decisions

| Topic | Decision |
|---|---|
| License | GPL-3.0-or-later, full text in `LICENSE` |
| npm name | `opc-ulmt`, public, version `1.1.0` |
| Bin names | `opc-ulmt` and `opencode-unlimited`, both pointing at `bin/opencode-unlimited` |
| Release | tag `v1.1.0`, GitHub Release with zip, tar.gz, `SHA256SUMS`, Scoop manifest |
| README style | centered hero, badge row, HTML feature cards, comparison table, Mermaid flow, collapsible reference sections |
| Community files | CoC 2.1, CONTRIBUTING, SECURITY, SUPPORT, ACCESSIBILITY, CHANGELOG, 2 issue forms, PR template |
| Repo metadata | description, homepage, topics, labels |

## Platform truth

The PowerShell build (`bin/opencode-unlimited.ps1`, Windows) implements the full command set. The Node build (`bin/opencode-unlimited`, Linux, macOS, npm) implements the core set: `install`, `on`, `off`, `reset`, `status`, `doctor`, `plugin`, `proxy`, `warp`, `watch`, `run`, `clear`, `uninstall`, `test`, `id`.

The README must state this instead of implying parity. Two command tables, one per build.

## Files

New:

- `LICENSE`
- `package.json`
- `CHANGELOG.md`
- `CODE_OF_CONDUCT.md`
- `CONTRIBUTING.md`
- `SECURITY.md`
- `SUPPORT.md`
- `ACCESSIBILITY.md`
- `.github/ISSUE_TEMPLATE/bug_report.yml`
- `.github/ISSUE_TEMPLATE/feature_request.yml`
- `.github/ISSUE_TEMPLATE/config.yml`
- `.github/PULL_REQUEST_TEMPLATE.md`

Changed:

- `README.md` — full restructure, all existing technical content preserved
- `.github/dependabot.yml` — valid ecosystems, grouped updates
- `scripts/release.sh` — ship LICENSE, package.json, CHANGELOG; both archives; `SHA256SUMS`
- `scripts/release.ps1` — reuse the canonical zip when present so the Scoop hash matches the released artifact
- `.github/workflows/release.yml` — one build job, attach every artifact
- `.github/workflows/ci.yml` — add `npm pack --dry-run` and a README link check

Untouched:

- `bin/opencode-unlimited.ps1`
- `lib/proxy-bridge.js`
- WARP, identity, db-tools, and session logic

## Acceptance

1. `node scripts/test-warp.js` passes.
2. `node --check` on every JS file, `bash -n` on every shell file, PowerShell parser on every `.ps1`.
3. `npm pack --dry-run` contains only the whitelisted files.
4. `gh api repos/SofyanEkaFebriyanto/opc-ulmt/community/profile` reports 100%.
5. Release `v1.1.0` exists with zip, tar.gz, `SHA256SUMS`, and Scoop manifest.
6. `npm view opc-ulmt version` returns `1.1.0`.
7. No reference to the previous upstream repository name remains in the tree.
