<div align="center">

<h1>OpenCode-Unlimited</h1>

<p><strong>See the meter. Watch the log. Move the exit.</strong></p>

<p>OpenCode counts its free messages per network address block. This tool shows the real limit state, reacts the moment the limit lands, and rotates the identity and the exit that the limit is attached to.</p>

<p>
<a href="https://github.com/SofyanEkaFebriyanto/opc-ulmt/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/SofyanEkaFebriyanto/opc-ulmt/ci.yml?branch=main&label=ci&style=flat-square" alt="CI"></a>
<a href="https://github.com/SofyanEkaFebriyanto/opc-ulmt/releases"><img src="https://img.shields.io/github/v/release/SofyanEkaFebriyanto/opc-ulmt?style=flat-square" alt="Release"></a>
<a href="https://www.npmjs.com/package/opc-ulmt"><img src="https://img.shields.io/npm/v/opc-ulmt?style=flat-square" alt="npm"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/SofyanEkaFebriyanto/opc-ulmt?style=flat-square" alt="License"></a>
<img src="https://img.shields.io/badge/node-%3E%3D22.5-3c873a?style=flat-square" alt="Node 22.5 or newer">
<img src="https://img.shields.io/badge/platform-linux%20%7C%20macos%20%7C%20windows-555?style=flat-square" alt="Linux, macOS, Windows">
<a href="https://github.com/SofyanEkaFebriyanto/opc-ulmt/discussions"><img src="https://img.shields.io/github/discussions/SofyanEkaFebriyanto/opc-ulmt?style=flat-square" alt="Discussions"></a>
</p>

<p>
<a href="#quick-start">Quick start</a> &middot;
<a href="#how-it-works">How it works</a> &middot;
<a href="#commands">Commands</a> &middot;
<a href="#warp-engine">WARP engine</a> &middot;
<a href="#troubleshooting">Troubleshooting</a> &middot;
<a href="CONTRIBUTING.md">Contributing</a>
</p>

</div>

---

<table>
<tr>
<td width="33%" valign="top">
<h3>One-line setup</h3>
<p>Node, the CLI, WARP, the watcher, and autostart. One command per platform, no admin rights.</p>
</td>
<td width="33%" valign="top">
<h3>Zero-cost watch</h3>
<p>Tails <code>opencode.log</code> and reacts only to a real <code>level=ERROR</code> limit line. Idle costs no messages.</p>
</td>
<td width="33%" valign="top">
<h3>WARP rotation</h3>
<p>Registers a fresh WARP account per attempt and swaps a local <code>wireproxy</code> tunnel, or says the block did not move.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<h3>Verified before applied</h3>
<p>Every candidate is screened before OpenCode is touched. A dead proxy costs seconds, not a restart.</p>
</td>
<td width="33%" valign="top">
<h3>No registry writes</h3>
<p>The device id is a local file the tool owns. Your real machine GUID is never written.</p>
</td>
<td width="33%" valign="top">
<h3>Chats stay intact</h3>
<p>A re-id rewrites ids in place, compares row counts, and rolls back on a mismatch. No message is deleted.</p>
</td>
</tr>
</table>

## Quick start

The setup scripts are the full bootstrap: Node.js 22.5+ if it is missing, the CLI on `PATH`, WARP, and the free-limit watcher. If WARP cannot connect, the install itself stays complete, the command exits 1, and it prints the retry path.

| Platform | One command |
|---|---|
| **Linux** | `curl -fsSL https://raw.githubusercontent.com/SofyanEkaFebriyanto/opc-ulmt/main/setup-linux.sh \| bash` |
| **macOS** | `curl -fsSL https://raw.githubusercontent.com/SofyanEkaFebriyanto/opc-ulmt/main/setup-macos.sh \| bash` |
| **Windows** | `irm https://raw.githubusercontent.com/SofyanEkaFebriyanto/opc-ulmt/main/setup-windows.ps1 \| iex` |

Already have Node 22.5+? The npm package skips the bootstrap:

```bash
npm install -g opc-ulmt
opc-ulmt on
```

The npm package ships the Node build. For WARP, the watcher, and autostart on a fresh machine, use the setup script for your platform.

## What changes

| Before | After |
|---|---|
| The banner appears in the middle of a task | `watch` sees the `level=ERROR` line first |
| You hunt for a VPN server that still works | `warp rotate` moves the exit, or reports that the block did not move |
| You guess whether the address changed | `/32` and `/64` block comparison, not string comparison |
| You keep a terminal open | Background watcher plus autostart |
| A chat history is at risk | No session row and no message row is deleted |

## How it works

```mermaid
flowchart LR
    A["opencode.log"] -->|"level=ERROR free-limit line"| B["watch"]
    B -->|"auto"| C{"route open?"}
    C -->|"no"| D["warp rotate / next proxy"]
    D --> E["new egress block"]
    E --> C
    C -->|"yes"| F["one probe, then delete the probe session"]
    F --> G["keep working"]
```

## The limit is per IP, not per account or device

The free budget is counted per egress block, per UTC day:

- IPv4: one address, `/32`
- IPv6: one prefix, `/64`
- Resets at exactly **00:00 UTC** — 2:00 AM in central Europe, 1:00 AM in the UK, 7:00 PM the previous day on the US east coast.

It is not per project, not per session, not per model, not per device and not per machine id. Rotating `x-opencode-project` or the session id changes nothing. The refusal is about the address you leave from.

So the two honest levers are:

1. Leave through a different address block — VPN, hotspot, router reconnect, or the WARP engine. The Windows build also has `proxy pool`.
2. Switch the session to a provider that does not bill through this gateway: `opencode-unlimited model` (Windows build).

The window is a wall clock, not a rolling one. `Retry-After` always lands on the next midnight UTC.

## Install

### Requirements

| Requirement | Notes |
|---|---|
| Node.js 22.5+ | Only because the session tools use Node's built-in SQLite reader. The setup scripts install it user-locally if missing. |
| OpenCode | Installed and opened at least once, so the database and log exist. |
| Admin rights | Not needed. No registry writes, no global proxy. |
| Linux extras | `wgcf` and `wireproxy`, installed user-locally by `setup-linux.sh` with checksum verification. |
| macOS / Windows extras | Cloudflare WARP via the Homebrew cask or `winget`, installed by the setup script when `warp-cli` is absent. |

### From a checkout

```bash
git clone https://github.com/SofyanEkaFebriyanto/opc-ulmt.git
cd opc-ulmt
./setup-linux.sh        # or ./setup-macos.sh
```

```powershell
git clone https://github.com/SofyanEkaFebriyanto/opc-ulmt.git
cd opc-ulmt
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1
```

Open a new terminal afterwards so `opencode-unlimited` is on `PATH`.

Setup flags: `--ref`/`-Ref` pins a tag, `--archive`/`-Archive` takes a local `.tar.gz`/`.zip` or URL, `--no-warp`/`-NoWarp` installs only the CLI, and `--no-path`/`-NoPath` leaves shell profiles and user `PATH` alone. The app is installed under `~/.local/share/opencode-unlimited/app` on Linux/macOS and `%LOCALAPPDATA%\opencode-unlimited\app` on Windows; Node goes next to it.

- No admin rights.
- No registry writes.
- No proxy set behind your back.
- The plugin is only installed by `opencode-unlimited on` (or by the setup script's `install` step), and `off` takes it back out.

### Low-level install

If you already manage Node and just want the files:

```bash
./install.sh
```

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

## Two builds, one tool

The repository ships two entry points. They share the identity, database, proxy, and WARP code, but the command surface is not identical.

| | Node build | PowerShell build |
|---|---|---|
| **Where** | Linux, macOS, npm | Windows |
| **Entry point** | `bin/opencode-unlimited` | `bin/opencode-unlimited.ps1` via `bin/opencode-unlimited.cmd` |
| **Core commands** | yes | yes |
| **`on`** | installs and enables the shield plugin | full auto pass: identity, model, pool, route, sessions, plugin, watcher, autostart |
| **Foreground watch** | `watch start` runs it in the background | `watch -follow -auto` tails in the foreground |
| **Meter, hunt, token, block, sessions, reid, model, verify** | no | yes |

The setup scripts do the equivalent of the full auto pass on Linux and macOS: install the CLI, start WARP, start the watcher, and register autostart.

## Commands

### Core commands (both builds)

| Command | What it does |
|---|---|
| `opencode-unlimited install` | Deploy the plugin, register the slash command, write state |
| `opencode-unlimited on` | Install and enable the shield plugin |
| `opencode-unlimited off` | Disable the plugin and unlist it |
| `opencode-unlimited reset` | New device id, clear stored limit errors, verify the route |
| `opencode-unlimited reset "C:\path"` | Same, plus re-id every session in that folder |
| `opencode-unlimited id "C:\path"` | Rotate the header id, or one project by folder |
| `opencode-unlimited test` | Direct probe, no message spent |
| `opencode-unlimited test -live` | Real app check, costs one message |
| `opencode-unlimited status` | Identity, plugin, network, bucket |
| `opencode-unlimited plugin` | Is the shield loaded, and where it lives |
| `opencode-unlimited plugin install\|off\|verify\|status` | Manage the shield plugin |
| `opencode-unlimited proxy set socks5://host:port` | Route OpenCode through a proxy |
| `opencode-unlimited proxy off` | Back to a direct connection |
| `opencode-unlimited proxy status` | Show the current upstream |
| `opencode-unlimited warp on` | Start the WARP tunnel and route OpenCode through it |
| `opencode-unlimited warp off` | Stop the tunnel and go back to direct egress |
| `opencode-unlimited warp rotate` | Move to a different quota block or fail honestly |
| `opencode-unlimited warp ensure` | Idempotent boot path: tunnel, bridge, service env |
| `opencode-unlimited warp status` | Backend, binaries, tunnel PID, block, last result |
| `opencode-unlimited warp doctor` | Binaries, port, stale PID, legacy service, permissions |
| `opencode-unlimited warp migrate` | Migrate from `~/.9router-warp` (Linux) |
| `opencode-unlimited warp backend wgcf\|cli\|auto` | Pick the rotation backend |
| `opencode-unlimited watch start\|stop\|status` | Background watcher lifecycle and autostart |
| `opencode-unlimited run <args...>` | Run OpenCode, record a free-limit hit |
| `opencode-unlimited clear` | Strip stored "free limit" errors everywhere |
| `opencode-unlimited clear "C:\path"` | Same, scoped to a folder |
| `opencode-unlimited doctor` | Node, service, schema, plugin, egress |
| `opencode-unlimited uninstall` | Remove slash commands, plugin and local state |

### Windows extras (PowerShell build)

| Command | What it does |
|---|---|
| `opencode-unlimited on` | Full auto: identity, model, pool, verified route, sessions, plugin, watcher, autostart |
| `opencode-unlimited on -KeepId -NoProbe` | Same, but keep the identity and skip the probe message |
| `opencode-unlimited reset "C:\path" -Dry` | Preview everything, write nothing |
| `opencode-unlimited reset "C:\path" -KeepIds` | Rotate the device id only |
| `opencode-unlimited usage` | Meter state for today and the reset clock |
| `opencode-unlimited usage -check` | Same, plus one real message through the app |
| `opencode-unlimited watch -follow` | Keep tailing the log in the foreground |
| `opencode-unlimited watch -follow -auto` | Tail, then rotate when a limit lands |
| `opencode-unlimited hunt` | Rotate until the probe says the route is open |
| `opencode-unlimited hunt -Country DE -Prefix 2a00:` | Steer the search |
| `opencode-unlimited token` | Show the local `auth.json` snapshot state |
| `opencode-unlimited token save\|restore` | Keep a local copy, or put it back |
| `opencode-unlimited block` | Egress addresses seen today and which are spent |
| `opencode-unlimited block check` | Is the address you are on now still usable |
| `opencode-unlimited identity` | Show the virtual device id and its generation |
| `opencode-unlimited identity rotate\|restore` | Mint a new id, or remove the shim |
| `opencode-unlimited sessions` | List sessions with ids, folders and sizes |
| `opencode-unlimited reid ses_abc...` | New session id, every message kept |
| `opencode-unlimited reid "C:\path" -Dry` | Show old ids, sizes and row counts |
| `opencode-unlimited model` | Providers with credentials and their free models |
| `opencode-unlimited model provider/model` | Switch this folder |
| `opencode-unlimited verify` | Check for orphaned rows and invalid state |
| `opencode-unlimited verify -fix` | Repair what it found |
| `opencode-unlimited version` | Tool version plus detected OpenCode version |
| `opencode-unlimited proxy pool add socks5://host:port` | Queue a proxy for `reset` to cycle to |
| `opencode-unlimited proxy pool fetch <url>` | Pull a free proxy list into the pool |
| `opencode-unlimited proxy pool refresh` | Refetch the list now |
| `opencode-unlimited proxy stats` | Per-proxy health, latency, failure count, quarantine |
| `opencode-unlimited proxy test -Top 20` | Probe the pool and park the dead ones |
| `opencode-unlimited proxy next` | Jump to the next pooled proxy now |
| `opencode-unlimited proxy healthreset` | Forget every health record |

## One command: `on`

On Windows, `on` runs one pass and leaves the machine in a working state:

1. Checks Node and finds your OpenCode install and database.
2. Mints a fresh virtual device id, in a local file only.
3. Picks a free model so you are not paying for the retry.
4. Loads a proxy list if the pool is empty.
5. Hunts for an exit whose address block is not spent, screening every candidate before it touches OpenCode.
6. Clears the stored "free limit" rows in **every** session, not just the current folder, then re-ids the sessions in this folder without touching messages.
7. Installs the shield plugin, starts the background watcher, and registers it to start at logon.

Then it prints the address you are leaving from and stops. From that point the watcher reads the log and rotates on its own when a limit line lands.

```powershell
opencode-unlimited on -KeepId      # keep the current device id
opencode-unlimited on -NoProbe     # do not spend a probe message on the route
opencode-unlimited on -NoStart     # set everything up, do not start the watcher
opencode-unlimited on -KeepRoute   # leave the network path alone
opencode-unlimited off             # stop watcher, remove autostart, direct egress
```

`off` stops the watcher, removes the logon task, unlists the plugin and puts the service back on a direct connection. It does not touch sessions, messages, or the identity file.

On Linux and macOS the setup script already performed the bootstrap, so `on` only enables the shield plugin and `off` takes it back out.

## The watcher

What runs by itself:

- The watcher tails `opencode.log` and only reacts to a real `level=ERROR` limit line, so it spends zero messages while idle.
- On a hit it walks the pool, screens each candidate, and restarts the service once at the end.
- Rotation is capped at five moves per thirty minutes.

What it will not do: invent an exit address. Public proxy lists are mostly dead, so a hunt can walk a dozen entries and come up empty. When that happens it says so and leaves you on the direct connection instead of silently half-applying a dead proxy.

On the Windows build the pool also keeps a health record: two failures in a row park a proxy for five minutes, doubling up to six hours. A route slower than 3500 ms is treated as bad even when it answers. Ranking is fast-healthy first, then untested, then slow, then parked.

## Hit the message limit? Do this

You get this in the chat:

```text
You've used today's free messages. They reset at 2:00 AM - 10/27/2026
```

Step by step:

1. **Close OpenCode.** The desktop app, the TUI, and `opencode serve` if it is running. Anything still open keeps the old connection warm.
2. **Change your IP.** Pick one:
   - Disconnect and reconnect your VPN, and pick a different server.
   - Turn your phone hotspot on and connect to it.
   - Power-cycle your router until the ISP hands you a new address.

   Check that it actually changed with `opencode-unlimited status` — it prints the egress address and the block you are on. The Windows build also has `opencode-unlimited block`.
3. **Run the reset.**

   ```powershell
   opencode-unlimited reset "C:\my\project"
   ```

   That rotates the local device id, removes the stored limit errors, re-ids the sessions in that folder without touching their messages, and switches to the next proxy in your pool if you added one. It also prints the egress address before and after, so you can see whether the IP really moved.
4. **Open OpenCode again.** The banner is gone and you are on the new block.

If step 3 says `same egress block`, step 2 did not work. Same block means same bucket, and that bucket stays spent until 00:00 UTC. Change the connection again, then re-run `reset`.

Do not use a 121 MB chat for the first test message after a reset. A long session replays its whole history, which costs a lot more than a fresh one.

## The shield plugin

`on` installs one small plugin and lists it in `~/.config/opencode/opencode.jsonc`. It hooks the two places OpenCode builds an outgoing request and stamps the virtual project id and a stable session affinity on it.

It is not a quota lever — the limit is per address block, as explained above. What it does is keep the request identity consistent with the identity file the CLI rotates, so a freshly minted device id is actually the one on the wire.

Check it directly instead of trusting a file on disk:

```powershell
opencode-unlimited plugin          # state, path, config entry, live hook list
opencode-unlimited plugin install  # install and list it again
opencode-unlimited plugin off      # unlist it and park the file
```

OpenCode reloads its config on save, so the plugin appears without a restart. `plugin status` asks the running server, and the answer includes the hook names it registered.

## WARP engine

The `wgcf` backend registers a fresh WARP account for every attempt and swaps a local `wireproxy` tunnel on port `51888`. Success means the quota block changed (`/32` IPv4, `/64` IPv6), not just the IP string.

Requirements:

- Linux, with `wgcf` and `wireproxy` in `PATH`, `~/.local/share/opencode-unlimited/warp/bin`, or `~/.9router-warp/bin`. `setup-linux.sh` installs both.
- `sudo` for `warp migrate` only, to disable the old `warp-rotator` service.
- macOS and Windows use the Cloudflare WARP client; `setup-macos.sh` and `setup-windows.ps1` install it if needed.

If an active `warp-rotator` unit is already running, `setup-linux.sh` leaves the current route untouched and prints the migration path. Run it when you are ready:

```bash
sudo systemctl disable --now warp-rotator
opencode-unlimited warp migrate
opencode-unlimited watch start
```

```bash
opencode-unlimited warp migrate --dry-run
opencode-unlimited warp migrate
opencode-unlimited warp rotate --attempts 8
opencode-unlimited warp status
```

Limitations:

- Windows and macOS use `warp-cli`, which cannot guarantee a new block. The command tries once and exits 1 when the block is unchanged.
- The success check compares the default trace family. IPv4 and IPv6 are both recorded, but only the returned family decides the result.
- A rotation takes the route down while the candidate tunnel is tested. If every attempt fails, the previous account and tunnel are restored.

Rollback:

```bash
opencode-unlimited warp off
sudo systemctl enable --now warp-rotator
opencode-unlimited proxy set socks5://127.0.0.1:51001
```

Then remove the `warp ensure` cron line if it exists.

Inside the chat, the same actions as slash commands:

```text
opencode-unlimited
opencode-unlimited:reset C:\Users\you\projects\my-app
opencode-unlimited:identity rotate
opencode-unlimited:block
opencode-unlimited:usage
opencode-unlimited:watch -follow -auto
opencode-unlimited:hunt -Country DE
opencode-unlimited:token save
opencode-unlimited:reid C:\Users\you\projects\my-app
opencode-unlimited:model openrouter/deepseek/deepseek-v4.1-flash
opencode-unlimited:clear C:\Users\you\projects\my-app
```

Colon separator, so they sort together and do not collide with other plugins.

## Proxy pool

The proxy pool lives in the Windows PowerShell build. On Linux, macOS, and npm, use `proxy set` for one upstream or the WARP engine for rotation.

Manual IP changes work fine. If you have a few proxies and want `reset` to walk them for you:

```powershell
opencode-unlimited proxy pool add socks5://127.0.0.1:1080
opencode-unlimited proxy pool add http://user:pass@10.0.0.1:3128
opencode-unlimited proxy pool
```

From then on, `reset` and `hunt` walk it: each candidate is measured through the proxy *before* OpenCode is touched, so a dead entry costs about six seconds and no service restart. Only the working one is applied, and the service is restarted once at the end. If the new address lands in the same block as the old one it moves to the next proxy instead of pretending it worked.

Every proxy also carries a health record:

```powershell
opencode-unlimited proxy stats        # ranking, latency, failures, quarantine
opencode-unlimited proxy test -Top 20 # probe now, park what is dead
opencode-unlimited proxy healthreset  # clean slate
```

Two failures in a row park a proxy for five minutes, and the wait doubles on every further failure up to six hours. Anything slower than 3500 ms counts as bad even when it answers. The order is: fast and healthy, then untested, then slow, then parked at the back.

You can also point it at a public list and let it shuffle:

```powershell
opencode-unlimited proxy pool fetch https://example.com/proxies.txt
opencode-unlimited proxy pool refresh
```

The list is parsed for every `ip:port` in it, capped at 200 candidates, cached for six hours, and health-tested one at a time as rotation walks it. An empty or truncated response is rejected instead of poisoning the pool.

```powershell
opencode-unlimited proxy next        # walk one step now
opencode-unlimited proxy pool clear  # forget the pool and the cached list
```

SOCKS5 proxies go through a small local bridge, because the OpenCode service speaks HTTP proxies. HTTP proxies are used directly. Proxies are never set globally on the machine — only in the service environment.

## What `reset` rotates, and what it refuses to touch

Some flags in this list (`-Hunt`, `identity restore`, `verify -fix`) belong to the Windows PowerShell build. The Node build covers the same ground with `reset`, `warp rotate`, and `doctor`.

`reset` does six things:

1. **Device id** — a virtual id stored in `~/.config/opencode/unlimited-identity.json` and `%LOCALAPPDATA%\opencode-unlimited\shim\machine-guid.txt`. It **never** writes `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`. `identity restore` deletes the shim and your real machine guid is still exactly where it was.
2. **Stored limit errors** — removes the `provider.free-limit` rows a failed prompt left in your history, and flips the session outcome back to succeeded. No rows deleted.
3. **Session ids** — one transaction per session, every message and part row re-pointed, the event counter moved along with the id so the app keeps numbering above the messages it kept, row counts compared before and after, rollback on mismatch.
4. **Egress route** — next proxy in the pool, if you have one. With `-Hunt`, it keeps rotating until a probe answers, instead of taking the next entry on trust.
5. **Egress block** — measures the address you are leaving from, records it with its country in a local ledger, and compares the `/32` or `/64` block, not the literal string. Two addresses in one IPv6 `/64` are the same bucket and are now reported as such.
6. **Database** — `verify -fix`: invalid idle flags, duplicate project folders.

Restarting the background service never touches sessions. `clear` never deletes a session or a message row. A re-id is not a refill; it gives the session a clean new identity and keeps its content.

## Troubleshooting

Some commands in this section come from the Windows PowerShell build (`usage`, `sessions`, `verify`). On Linux, macOS, and npm, `status` and `doctor` cover the same ground.

**`usage` says the block is spent but prompts still work.**
Remaining budget is not linear. A long session replays its whole history, so a heavy chat can burn dozens of calls for one visible turn while a fresh session still gets through.

**The banner is still there after `clear`.**
Restart the app so the session reloads from disk.

**`reset` says `same egress block`.**
Your VPN, hotspot, or router handed you an address inside the same block — for IPv6 that means the same `/64`, which string comparison would have missed. Same block, same bucket. Change the connection and run it again, or wait for 00:00 UTC.

**`watch` finds nothing.**
It starts at the end of the log on the first run, so it only sees what happens next. On the Windows build, pass `-all` to rescan the recent backlog, and make sure OpenCode has written a log at least once.

**`watch -auto` rotated but the prompt still fails.**
The watcher moved the route and verified it with a probe. If the chat was open the whole time, it kept the old connection; send the prompt again or restart the app.

**`sessions` prints nothing for a folder.**
Run `opencode-unlimited doctor`. It prints the database path and the detected session table. Folder matching ignores case and slash direction.

**A re-id felt slow on a big folder.**
Each session is its own transaction and the history is rewritten in place. A 200 MB folder takes a few seconds. Use `-Dry` first.

**An old session fails with a SQLite `insert into "session_message"` error after a re-id.**
A re-id from an older build moved the session id but left its event counter behind, so the app restarted numbering at 1 and collided with a message it had already kept. Close OpenCode, run `opencode-unlimited verify -fix`, then reopen the chat. `verify` alone shows the drift without writing anything.

**Everything looks fine but prompts fail.**
Compare `opencode-unlimited usage` with the exit address your VPN reports. Leaking DNS or an IPv6 route can keep you on the old block.

**I want my machine id back.**
Nothing was changed. `opencode-unlimited identity restore` deletes the shim and the state file.

## Community

| | |
|---|---|
| **Contributing** | [CONTRIBUTING.md](CONTRIBUTING.md) — setup, tests, and the PR checklist |
| **Code of conduct** | [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — Contributor Covenant 2.1 |
| **Security** | [SECURITY.md](SECURITY.md) — private reporting through GitHub Advisories |
| **Support** | [SUPPORT.md](SUPPORT.md) — where to ask, and what to include |
| **Accessibility** | [ACCESSIBILITY.md](ACCESSIBILITY.md) — supported environments and known barriers |
| **Changelog** | [CHANGELOG.md](CHANGELOG.md) — what changed in each release |
| **Discussions** | [github.com/SofyanEkaFebriyanto/opc-ulmt/discussions](https://github.com/SofyanEkaFebriyanto/opc-ulmt/discussions) |
| **Discord** | [discord.gg/8RfQBJh5JZ](https://discord.gg/8RfQBJh5JZ) |

Small pull requests are welcome. Open an issue with the command you ran and the output; that is enough to start.

## License

GNU General Public License v3.0 or later. See [LICENSE](LICENSE).

## Disclaimer

Educational and research use only. Not affiliated with, endorsed by, or supported by OpenCode or any of their partners; all trademarks belong to their owners.

- It unlocks no entitlement. The free limit is enforced by OpenCode's servers and stays in force.
- It does not modify your machine id, your registry, or any system identifier. The identity it rotates is a local file the tool owns.
- Using it may break a provider's terms of service. That is your responsibility, and so is any consequence, including account restrictions.
- Provided "as is", with no warranty and no liability for damage, data loss or account action. Use at your own risk.
- Rights holder and want it gone? Open an issue and it gets removed promptly, no argument.

<div align="center">

<br>

<strong>If this saved you a morning, a star helps the next person find it.</strong>

<br><br>

<a href="https://github.com/SofyanEkaFebriyanto/opc-ulmt/stargazers"><img src="https://img.shields.io/github/stars/SofyanEkaFebriyanto/opc-ulmt?style=social" alt="Star the repository"></a>

</div>
