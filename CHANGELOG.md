# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-02

### Added

- npm package `opc-ulmt`, installable with `npm install -g opc-ulmt`, exposing both `opc-ulmt` and `opencode-unlimited`.
- `LICENSE` with the full GNU General Public License v3.0 text.
- `CHANGELOG.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `SUPPORT.md`, and `ACCESSIBILITY.md`.
- Issue forms for bug reports and feature requests, plus a pull request template.
- `SHA256SUMS` and a `.tar.gz` artifact in every release.
- Repository topics, description, and contribution labels.

### Changed

- README rebuilt as a product page: hero, badges, feature cards, quick start, comparison table, and a Mermaid flow, with the reference material kept in collapsible sections.
- The command reference now states which build ships which command: the PowerShell build has the full set, the Node build has the core set.
- `scripts/release.sh` now ships `LICENSE`, `package.json`, and `CHANGELOG.md`, and emits both `.zip` and `.tar.gz`.
- `scripts/release.ps1` reuses the canonical zip when one already exists, so the Scoop manifest hash matches the published artifact.
- The release workflow builds and attaches every artifact from one job.
- Dependabot now tracks `npm` and `github-actions` with grouped weekly updates.

### Fixed

- The Dependabot configuration no longer contains an empty `package-ecosystem` value.

## Earlier versions

Tags `v1.0.0` through `v1.0.3` predate this changelog. See the commit history and
the GitHub releases for their contents.

[1.1.0]: https://github.com/SofyanEkaFebriyanto/opc-ulmt/compare/v1.0.3...v1.1.0
