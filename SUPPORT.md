# Support

## Where to ask

| Channel | Use it for |
|---|---|
| [GitHub Discussions](https://github.com/SofyanEkaFebriyanto/opc-ulmt/discussions) | Setup help, usage questions, showing a working configuration |
| [Bug report](https://github.com/SofyanEkaFebriyanto/opc-ulmt/issues/new?template=bug_report.yml) | A command that fails, a crash, wrong output |
| [Feature request](https://github.com/SofyanEkaFebriyanto/opc-ulmt/issues/new?template=feature_request.yml) | A capability you want added |
| [Security advisory](https://github.com/SofyanEkaFebriyanto/opc-ulmt/security/advisories/new) | A vulnerability. Never a public issue. |
| [Discord](https://discord.gg/8RfQBJh5JZ) | Faster, less structured questions |

## What to include

For anything that fails, include:

1. The exact command you ran.
2. The full output, including the exit code if you have it.
3. Your OS and version.
4. `node --version`.
5. `opencode-unlimited doctor` output, when the command exists on your build.

For WARP problems, also include `opencode-unlimited warp doctor` and
`opencode-unlimited warp status`.

Redact anything private before posting: home directory names, proxy credentials,
tokens, and session content.

## What support is not

- It is not a way around OpenCode's terms of service. The limit is enforced by
  their servers and this project does not remove it.
- It does not cover third-party proxy providers, VPN vendors, or Cloudflare WARP
  outages.
- It cannot recover a database that was edited by hand without a backup.

## Before you post

1. Update to the latest release.
2. Read the troubleshooting section of the [README](README.md#troubleshooting).
3. Search existing issues and discussions. Someone may have hit it already.
4. Try `opencode-unlimited doctor` and include what it says.
