# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 1.1.x | Yes |
| 1.0.x | No |
| < 1.0 | No |

Only the latest release receives security fixes. If you run from `main`, update
before reporting a problem that may already be fixed.

## Reporting a vulnerability

Do **not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting:

**https://github.com/SofyanEkaFebriyanto/opc-ulmt/security/advisories/new**

If that form is unavailable, email **sofyanekafebriyanto@gmail.com** with
`SECURITY` in the subject.

Please include:

- The affected version or commit.
- Your platform and Node version.
- A description of the issue and its impact.
- Steps to reproduce, or a proof of concept.
- Any suggested fix, if you have one.

## What to expect

| Stage | Target |
|---|---|
| Acknowledgement | within 72 hours |
| Initial assessment | within 7 days |
| Fix or mitigation plan | within 30 days for high and critical issues |
| Public disclosure | coordinated with you after a fix ships |

You will be credited in the advisory unless you ask to stay anonymous. There is
no paid bounty.

## Scope

In scope:

- The Node CLI (`bin/opencode-unlimited`) and the PowerShell CLI
  (`bin/opencode-unlimited.ps1`).
- The setup scripts (`setup-linux.sh`, `setup-macos.sh`, `setup-windows.ps1`).
- The shield plugin (`plugins/unlimited-shield.js`) and the proxy bridge
  (`lib/proxy-bridge.js`).
- The WARP engine (`lib/warp-engine.js`) and the autostart renderer
  (`lib/autostart.js`).
- Release artifacts published from this repository.

Out of scope:

- Vulnerabilities in OpenCode itself. Report those to the OpenCode project.
- Vulnerabilities in Cloudflare WARP, `wgcf`, `wireproxy`, or third-party proxy
  servers.
- Account restrictions, rate limits, or terms-of-service consequences from using
  the tool. Those are documented in the README and are not security issues.
- Reports produced only by an automated scanner without a demonstrated impact.
- Social engineering, physical access, and denial of service against your own
  machine.

## Handling of local data

The tool reads and writes only under the OpenCode config and data directories,
plus its own state under `~/.local/share/opencode-unlimited` (Linux/macOS) or
`%LOCALAPPDATA%\opencode-unlimited` (Windows). It never writes the Windows
`MachineGuid` registry value and never uploads a session database.

If you find a path where the tool writes outside those locations, or sends local
data to a remote host that the README does not describe, treat it as in scope.

## Safe harbor

Good-faith research on your own installation is welcome. Do not test against
other people's machines, do not access data you do not own, and do not publish
exploit details before a fix is available.
