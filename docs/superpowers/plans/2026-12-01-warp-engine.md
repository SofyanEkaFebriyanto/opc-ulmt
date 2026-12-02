# WARP Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ganti `warp rotate` berbasis `warp-cli` dengan engine `wgcf` + `wireproxy` yang menjamin perubahan blok egress atau gagal dengan jujur, plus migrasi aman dari setup `~/.9router-warp`.

**Architecture:** `lib/warp-engine.js` adalah modul tunggal dengan dependency injection untuk register, generate profile, tunnel lifecycle, sampling, dan state machine rotasi. CLI `bin/opencode-unlimited` menjadi backend-aware (`wgcf` di Linux, `warp-cli` fallback), watcher memanggil `warp rotate --json` dan memberi cooldown 5 menit saat gagal.

**Tech Stack:** Node.js 22 CommonJS, `node:child_process`, `curl`, binary `wgcf` + `wireproxy`, `node:test` tidak dipakai (harness assert sederhana), cron `@reboot`.

**Spec:** `docs/superpowers/specs/2026-12-01-warp-engine-design.md`

## Global Constraints

- Node.js 22+; CommonJS; tanpa dependency npm baru.
- Engine `wgcf` hanya untuk Linux. Windows/macOS memakai backend `warp-cli`.
- Port tunnel utama `51888`; port validasi akun `51889`.
- Path state: `~/.config/opencode/unlimited-warp.json`, `unlimited-warp.lock`, `unlimited-warp.log`.
- Path data: `~/.local/share/opencode-unlimited/warp/` (atau `$XDG_DATA_HOME/opencode-unlimited/warp/`).
- Permission: direktori `700`, file sensitif `600`.
- Jangan pernah `pkill -f wireproxy`. Hanya PID yang `/proc/<pid>/cmdline`-nya memuat direktori engine.
- Jangan menulis private key, access token, atau isi profile ke stdout/log.
- Exit code: `0` sukses, `1` gagal, `2` usage/config, `3` lock dipegang proses lain.
- Setiap task diakhiri dengan test yang relevan lulus dan satu commit.
- Commit memakai identitas git repo yang sudah terpasang: `SofyanEkaFebriyanto <sofyanekafebriyanto@gmail.com>`.

---

### Task 1: Port `watch` dan `clear` dari salinan live

**Files:**
- Create: `lib/watcher.js`
- Modify: `bin/opencode-unlimited` (tambahkan fungsi setelah `cmdWarp`, lalu help + dispatch)
- Test: `node --check lib/watcher.js`, `node --check bin/opencode-unlimited`

**Interfaces:**
- Consumes: `removeStuckErrors()`, `getDatabasePath()`, `testNodeSqlite()`, `getConfig()`, `writeOk/writeWarn/writeInfo/writeStep`, `resolveOpenCode()` yang sudah ada di CLI.
- Produces: perintah `clear [path]`, `watch start|stop|status`, file `lib/watcher.js`, cron marker ` watch start`.

- [ ] **Step 1: Salin watcher live ke workspace**

```bash
cp /home/sofyan/OpenCode-Unlimited/lib/watcher.js \
   /home/sofyan/Documents/project/hermes-uncensored/OpenCode-Unlimited/lib/watcher.js
node --check lib/watcher.js
```

Expected: tidak ada output (syntax valid).

- [ ] **Step 2: Tambahkan `cmdClear` ke CLI**

Sisipkan tepat setelah fungsi `cmdWarp` (sebelum `function cmdRun(rest)`):

```js
function cmdClear(rest) {
  const target = rest.find((item) => item && !item.startsWith("-"));
  writeStep("==> clearing stored free-limit errors");
  removeStuckErrors();
  const dbTools = path.join(rootDir, "lib", "db-tools.js");
  const dbPath = getDatabasePath();
  if (dbPath && fs.existsSync(dbTools) && testNodeSqlite()) {
    try {
      const out = childProcess.execSync(
        `"${process.execPath}" "${dbTools}" clear "${dbPath}"${target ? ` "${target}"` : ""}`,
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      if (out) writeInfo(out.split("\n").join(" "));
    } catch (e) {
      writeWarn("db clear helper: " + e.message);
    }
  }
  writeOk("done. next 'continue' re-enters cleanly");
}
```

- [ ] **Step 3: Tambahkan helper crontab generik**

Sisipkan setelah `cmdClear`:

```js
function readCrontab() {
  try {
    return childProcess.execSync("crontab -l 2>/dev/null", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

function updateCrontab(marker, line) {
  if (process.platform !== "linux") return false;
  const existing = readCrontab()
    .split("\n")
    .filter((item) => item && !item.includes(marker));
  if (line) existing.push(line);
  const text = existing.join("\n") + (existing.length ? "\n" : "");
  try {
    childProcess.execSync("crontab -", { input: text, stdio: ["pipe", "ignore", "ignore"] });
    return true;
  } catch (e) {
    writeWarn("crontab update failed: " + e.message);
    return false;
  }
}
```

- [ ] **Step 4: Tambahkan watcher lifecycle dan `cmdWatch`**

Sisipkan setelah `updateCrontab`:

```js
const WATCH_PID_FILE = path.join(configDir, "unlimited-watch.pid");
const WATCH_LOG_FILE = path.join(configDir, "unlimited-watch.log");

function getWatchPid() {
  const raw = readTextFile(WATCH_PID_FILE);
  if (raw && /^\d+$/.test(raw.trim())) return parseInt(raw.trim(), 10);
  return 0;
}

function startWatcher() {
  const watcherJs = path.join(rootDir, "lib", "watcher.js");
  if (!fs.existsSync(watcherJs)) {
    writeBad(`watcher not found: ${watcherJs}`);
    return false;
  }
  const pid = getWatchPid();
  if (pid > 0 && isProcessRunning(pid)) {
    writeInfo(`watcher already running (pid ${pid})`);
    return true;
  }
  const outFd = fs.openSync(WATCH_LOG_FILE, "a");
  const child = childProcess.spawn(process.execPath, [watcherJs], {
    detached: true,
    stdio: ["ignore", outFd, outFd],
  });
  child.unref();
  writeTextFile(WATCH_PID_FILE, String(child.pid));
  const start = Date.now();
  while (Date.now() - start < 800) {}
  if (isProcessRunning(child.pid)) {
    writeOk(`watcher running (pid ${child.pid}), log ${WATCH_LOG_FILE}`);
    return true;
  }
  writeBad("watcher exited, see the log");
  return false;
}

function stopWatcher() {
  const pid = getWatchPid();
  if (pid > 0 && isProcessRunning(pid)) {
    try {
      process.kill(pid, "SIGTERM");
      writeOk(`watcher stopped (pid ${pid})`);
    } catch {}
  }
  try {
    fs.unlinkSync(WATCH_PID_FILE);
  } catch {}
}

function getWatchAutostartState() {
  if (process.platform !== "linux") return "not supported (linux only)";
  return readCrontab().includes(" watch start") ? "installed" : "absent";
}

function installWatchAutostart() {
  if (process.platform !== "linux") {
    writeInfo("autostart via cron is linux-only, skipped");
    return;
  }
  const cli = path.join(rootDir, "bin", "opencode-unlimited");
  if (updateCrontab(" watch start", `@reboot /usr/bin/env node "${cli}" watch start >/dev/null 2>&1`)) {
    writeOk("autostart installed: watcher restarts on boot (crontab @reboot)");
  }
}

function removeWatchAutostart() {
  if (process.platform !== "linux") return;
  if (updateCrontab(" watch start", "")) {
    writeOk("autostart removed: watcher no longer starts on boot");
  }
}

function cmdWatch(rest) {
  const sub = rest.length >= 1 ? rest[0].toLowerCase() : "status";
  switch (sub) {
    case "start":
    case "on":
      startWatcher();
      installWatchAutostart();
      break;
    case "stop":
    case "off":
      stopWatcher();
      removeWatchAutostart();
      break;
    case "status":
    default: {
      const pid = getWatchPid();
      if (pid > 0 && isProcessRunning(pid)) {
        writeOk(`watcher running (pid ${pid}), log ${WATCH_LOG_FILE}`);
      } else {
        writeInfo("watcher not running");
      }
      writeInfo(`autostart : ${getWatchAutostartState()}`);
      break;
    }
  }
}
```

- [ ] **Step 5: Daftarkan help dan dispatch**

Di `cmdHelp`, setelah baris `warp on|off|rotate`:

```js
writeInfo("clear [path]         strip stored free-limit errors from sessions");
writeInfo("watch start|stop     background auto: rotate + clear on free-limit");
```

Di blok `switch (command)` utama, setelah `case "warp":`:

```js
  case "clear":
    cmdClear(rest);
    break;
  case "watch":
    cmdWatch(rest);
    break;
```

- [ ] **Step 6: Verifikasi**

```bash
node --check lib/watcher.js
node --check bin/opencode-unlimited
node bin/opencode-unlimited help | grep -E "watch|clear"
node bin/opencode-unlimited watch status
```

Expected: syntax valid; help memuat dua baris baru; `watch status` mencetak `watcher not running` dan status autostart tanpa error.

- [ ] **Step 7: Commit**

```bash
git add lib/watcher.js bin/opencode-unlimited
git commit -m "feat: port watcher and clear commands from live tree"
```

---

### Task 2: Engine skeleton, binary resolution, dan parser profile

**Files:**
- Create: `lib/warp-engine.js`
- Create: `scripts/test-warp.js`
- Test: `node scripts/test-warp.js`

**Interfaces:**
- Consumes: tidak ada.
- Produces: `defaultPaths(env, home)`, `ensureDirs(paths)`, `resolveBinaries(options)`, `parseProfile(text)`, `splitAddressFamilies(addresses)`, `buildTunnelConfig(profileText, options)`, `DEFAULT_TUNNEL_PORT`.

- [ ] **Step 1: Tulis test yang gagal**

Buat `scripts/test-warp.js`:

```js
#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const engine = require("../lib/warp-engine");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${name}`);
    console.error("  " + String(error.message || error).split("\n").join("\n  "));
  }
}

function tempPaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "warp-test-"));
  const paths = engine.defaultPaths(
    { XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data") },
    root,
  );
  engine.ensureDirs(paths);
  return {
    root,
    paths,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

const V4 = "172.16.0.2/32";
const V6 = "2606:4700:110:8677:961c:7cf6:b50d:4a6/128";

function profileText(addressLine = `Address = ${V4}, ${V6}`) {
  return [
    "[Interface]",
    "PrivateKey = aaaa",
    addressLine,
    "DNS = 1.1.1.1, 1.0.0.1",
    "MTU = 1280",
    "",
    "[Peer]",
    "PublicKey = bbbb",
    "AllowedIPs = 0.0.0.0/0, ::/0",
    "Endpoint = engage.cloudflareclient.com:2408",
    "",
  ].join("\n");
}

test("buildTunnelConfig: comma-separated pair becomes one Address line", () => {
  const out = engine.buildTunnelConfig(profileText(), { port: 51888 });
  const addressLines = out.split("\n").filter((line) => line.startsWith("Address ="));
  assert.equal(addressLines.length, 1);
  assert.equal(addressLines[0], `Address = ${V4}, ${V6}`);
  assert.match(out, /BindAddress = 127\.0\.0\.1:51888/);
  assert.match(out, /DNS = 1\.1\.1\.1, 1\.0\.0\.1/);
});

test("buildTunnelConfig: split Address lines are merged", () => {
  const out = engine.buildTunnelConfig(profileText(`Address = ${V4}\nAddress = ${V6}`), {});
  const addressLines = out.split("\n").filter((line) => line.startsWith("Address ="));
  assert.equal(addressLines.length, 1);
  assert.equal(addressLines[0], `Address = ${V4}, ${V6}`);
});

test("buildTunnelConfig: IPv6 first still emits IPv4 first", () => {
  const out = engine.buildTunnelConfig(profileText(`Address = ${V6}, ${V4}`), {});
  const addressLines = out.split("\n").filter((line) => line.startsWith("Address ="));
  assert.equal(addressLines.length, 1);
  assert.equal(addressLines[0], `Address = ${V4}, ${V6}`);
});

test("buildTunnelConfig: no hardcoded address fallback", () => {
  const custom = profileText("Address = 10.9.8.7/32, fd00::1/128");
  const out = engine.buildTunnelConfig(custom, {});
  assert.match(out, /Address = 10\.9\.8\.7\/32, fd00::1\/128/);
  assert.doesNotMatch(out, /172\.16\.0\.2/);
  assert.doesNotMatch(out, /2606:4700:110:8c7c/);
});

test("buildTunnelConfig: missing PrivateKey throws", () => {
  assert.throws(() => engine.buildTunnelConfig(profileText().replace(/^PrivateKey = .*$/m, ""), {}), /PrivateKey/);
});

test("buildTunnelConfig: missing PublicKey throws", () => {
  assert.throws(() => engine.buildTunnelConfig(profileText().replace(/^PublicKey = .*$/m, ""), {}), /PublicKey/);
});

test("buildTunnelConfig: missing Endpoint throws", () => {
  assert.throws(() => engine.buildTunnelConfig(profileText().replace(/^Endpoint = .*$/m, ""), {}), /Endpoint/);
});

test("buildTunnelConfig: missing Address throws", () => {
  assert.throws(() => engine.buildTunnelConfig(profileText(""), {}), /Address/);
});

test("defaultPaths: honors XDG directories", () => {
  const paths = engine.defaultPaths({ XDG_CONFIG_HOME: "/tmp/c", XDG_DATA_HOME: "/tmp/d" }, "/home/u");
  assert.equal(paths.stateFile, "/tmp/c/opencode/unlimited-warp.json");
  assert.equal(paths.warpDir, "/tmp/d/opencode-unlimited/warp");
});

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
```

Run:

```bash
node scripts/test-warp.js
```

Expected: FAIL dengan `Cannot find module '../lib/warp-engine'`.

- [ ] **Step 2: Implementasi engine skeleton dan parser**

Buat `lib/warp-engine.js`:

```js
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const net = require("node:net");

const DEFAULT_TUNNEL_PORT = 51888;
const ACCOUNT_NAME = "wgcf-account.toml";
const PROFILE_NAME = "wgcf-profile.conf";
const TUNNEL_NAME = "wireproxy.conf";
const TRACE_URL = "https://cloudflare.com/cdn-cgi/trace";

function defaultPaths(env = process.env, home = os.homedir()) {
  const configDir = env.XDG_CONFIG_HOME
    ? path.join(env.XDG_CONFIG_HOME, "opencode")
    : path.join(home, ".config", "opencode");
  const dataRoot = env.XDG_DATA_HOME
    ? env.XDG_DATA_HOME
    : path.join(home, ".local", "share");
  const warpDir = path.join(dataRoot, "opencode-unlimited", "warp");
  return {
    configDir,
    stateFile: path.join(configDir, "unlimited-warp.json"),
    lockFile: path.join(configDir, "unlimited-warp.lock"),
    logFile: path.join(configDir, "unlimited-warp.log"),
    warpDir,
    binDir: path.join(warpDir, "bin"),
    accountFile: path.join(warpDir, ACCOUNT_NAME),
    profileFile: path.join(warpDir, PROFILE_NAME),
    tunnelFile: path.join(warpDir, TUNNEL_NAME),
    currentDir: path.join(warpDir, "current"),
    candidateDir: path.join(warpDir, "candidate"),
    attemptsDir: path.join(warpDir, "attempts"),
    rollbackDir: path.join(warpDir, "rollback"),
    backupDir: path.join(warpDir, "backup"),
    pidFile: path.join(warpDir, "wireproxy.pid"),
    legacyDir: path.join(home, ".9router-warp"),
  };
}

function ensureDirs(paths) {
  const dirs = [
    paths.configDir,
    paths.warpDir,
    paths.binDir,
    paths.currentDir,
    paths.candidateDir,
    paths.attemptsDir,
    paths.rollbackDir,
    paths.backupDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function which(name) {
  const cmd = process.platform === "win32" ? "where" : "which";
  try {
    const out = childProcess
      .execSync(`${cmd} ${name}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .trim();
    return out.split(/\r?\n/)[0] || "";
  } catch {
    return "";
  }
}

function resolveBinaries(options = {}) {
  const env = options.env || process.env;
  const paths = options.paths || defaultPaths(env, options.home);
  const exe = process.platform === "win32" ? ".exe" : "";
  const pick = (envKey, name) => {
    if (env[envKey]) return env[envKey];
    const local = path.join(paths.binDir, name + exe);
    if (fs.existsSync(local)) return local;
    const legacy = path.join(paths.legacyDir, "bin", name + exe);
    if (fs.existsSync(legacy)) return legacy;
    return which(name + exe);
  };
  return {
    wgcf: pick("OPENCODE_UNLIMITED_WGCF", "wgcf"),
    wireproxy: pick("OPENCODE_UNLIMITED_WIREPROXY", "wireproxy"),
    warpCli: which(process.platform === "win32" ? "warp-cli.exe" : "warp-cli"),
  };
}

function parseProfile(text) {
  const sections = {};
  let current = "";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      current = header[1].trim().toLowerCase();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0 || !current) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    const bucket = sections[current] || (sections[current] = {});
    if (key === "address") {
      if (!bucket.addresses) bucket.addresses = [];
      for (const item of value.split(",")) {
        const addr = item.trim();
        if (addr) bucket.addresses.push(addr);
      }
    } else {
      bucket[key] = value;
    }
  }
  return sections;
}

function splitAddressFamilies(addresses) {
  const v4 = [];
  const v6 = [];
  for (const raw of addresses || []) {
    const addr = String(raw).trim();
    const bare = addr.split("/")[0];
    const kind = net.isIP(bare);
    if (kind === 4) v4.push(addr);
    else if (kind === 6) v6.push(addr);
  }
  return { v4, v6 };
}

function buildTunnelConfig(profileTextValue, options = {}) {
  const profile = parseProfile(profileTextValue);
  const iface = profile.interface || {};
  const peer = profile.peer || {};
  if (!iface.privatekey) throw new Error("profile missing PrivateKey");
  if (!peer.publickey) throw new Error("profile missing PublicKey");
  if (!peer.endpoint) throw new Error("profile missing Endpoint");
  const families = splitAddressFamilies(iface.addresses || []);
  if (!families.v4.length && !families.v6.length) throw new Error("profile missing Address");
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("invalid tunnel port");
  const address = [...families.v4.slice(0, 1), ...families.v6.slice(0, 1)].join(", ");
  const dns = iface.dns || "1.1.1.1, 1.0.0.1";
  const mtu = iface.mtu || "1280";
  const allowed = peer.allowedips || "0.0.0.0/0, ::/0";
  return [
    "[Interface]",
    `PrivateKey = ${iface.privatekey}`,
    `Address = ${address}`,
    `DNS = ${dns}`,
    `MTU = ${mtu}`,
    "",
    "[Peer]",
    `PublicKey = ${peer.publickey}`,
    `AllowedIPs = ${allowed}`,
    `Endpoint = ${peer.endpoint}`,
    "",
    "[Socks5]",
    `BindAddress = 127.0.0.1:${port}`,
    "",
  ].join("\n");
}

module.exports = {
  DEFAULT_TUNNEL_PORT,
  defaultPaths,
  ensureDirs,
  resolveBinaries,
  parseProfile,
  splitAddressFamilies,
  buildTunnelConfig,
};
```

- [ ] **Step 3: Jalankan test sampai lulus**

```bash
node scripts/test-warp.js
```

Expected: `10 passed`.

- [ ] **Step 4: Commit**

```bash
git add lib/warp-engine.js scripts/test-warp.js
git commit -m "feat: add warp profile parser and binary resolution"
```

---

### Task 3: State, lock, logging, dan sampling blok

**Files:**
- Modify: `lib/warp-engine.js`
- Modify: `scripts/test-warp.js`
- Test: `node scripts/test-warp.js`

**Interfaces:**
- Consumes: `blockKey()` dan `record()` dari `lib/egress.js`; `defaultPaths`, `ensureDirs`.
- Produces: `loadState(paths)`, `saveState(paths, patch)`, `acquireLock(paths, options)`, `sampleBlock(proxyUrl, options)`, `tunnelHealth` belum (Task 4), `sleepSync`, `redact`, `log`.

- [ ] **Step 1: Tambahkan test state, lock, dan sample**

Tambahkan sebelum blok `if (failed > 0)`:

```js
test("state: save/load round-trip and mode 600", () => {
  const tmp = tempPaths();
  try {
    engine.saveState(tmp.paths, { backend: "wgcf", lastBlock: "1.2.3.4/32" });
    const state = engine.loadState(tmp.paths);
    assert.equal(state.backend, "wgcf");
    assert.equal(state.lastBlock, "1.2.3.4/32");
    assert.equal(fs.statSync(tmp.paths.stateFile).mode & 0o777, 0o600);
  } finally {
    tmp.cleanup();
  }
});

test("acquireLock: second holder gets code 3, release frees it", () => {
  const tmp = tempPaths();
  try {
    const first = engine.acquireLock(tmp.paths);
    assert.equal(first.ok, true);
    const second = engine.acquireLock(tmp.paths);
    assert.equal(second.ok, false);
    assert.equal(second.code, 3);
    first.release();
    const third = engine.acquireLock(tmp.paths);
    assert.equal(third.ok, true);
    third.release();
  } finally {
    tmp.cleanup();
  }
});

test("acquireLock: stale lock is taken over", () => {
  const tmp = tempPaths();
  try {
    fs.writeFileSync(tmp.paths.lockFile, JSON.stringify({ pid: 999999, at: 0 }) + "\n");
    const got = engine.acquireLock(tmp.paths, { now: Date.now() });
    assert.equal(got.ok, true);
    got.release();
  } finally {
    tmp.cleanup();
  }
});

test("sampleBlock: majority wins and stable is false on disagreement", () => {
  const seq = [
    { ip: "1.2.3.4", block: "1.2.3.4/32" },
    { ip: "5.6.7.8", block: "5.6.7.8/32" },
    { ip: "5.6.7.8", block: "5.6.7.8/32" },
  ];
  const out = engine.sampleBlock("socks5://127.0.0.1:51888", {
    count: 3,
    gapMs: 0,
    sleep: () => {},
    probe: () => seq.shift(),
  });
  assert.equal(out.block, "5.6.7.8/32");
  assert.equal(out.ip, "5.6.7.8");
  assert.equal(out.stable, false);
});

test("sampleBlock: stable true when all samples agree", () => {
  const out = engine.sampleBlock("socks5://127.0.0.1:51888", {
    count: 3,
    gapMs: 0,
    sleep: () => {},
    probe: () => ({ ip: "1.2.3.4", block: "1.2.3.4/32" }),
  });
  assert.equal(out.block, "1.2.3.4/32");
  assert.equal(out.stable, true);
});

test("sampleBlock: all errors produce an empty block", () => {
  const out = engine.sampleBlock("socks5://127.0.0.1:51888", {
    count: 3,
    gapMs: 0,
    sleep: () => {},
    probe: () => {
      throw new Error("no route");
    },
  });
  assert.equal(out.block, "");
  assert.equal(out.stable, false);
  assert.equal(out.samples.length, 3);
});

test("blockKey: /32 IPv4 and /64 IPv6", () => {
  const { blockKey, sameBlock } = require("../lib/egress");
  assert.equal(blockKey("1.2.3.4"), "1.2.3.4/32");
  assert.equal(blockKey("2606:4700:110:8677:961c:7cf6:b50d:4a6"), "2606:4700:110:8677::/64");
  assert.equal(sameBlock("1.2.3.4", "1.2.3.4"), true);
  assert.equal(sameBlock("1.2.3.4", "1.2.3.5"), false);
});
```

- [ ] **Step 2: Jalankan test, pastikan gagal**

```bash
node scripts/test-warp.js
```

Expected: FAIL pada `engine.saveState is not a function` atau `engine.sampleBlock is not a function`.

- [ ] **Step 3: Tambahkan require egress dan konstanta**

Di bagian atas `lib/warp-engine.js`, setelah `const net = require("node:net");`:

```js
const { blockKey, record } = require("./egress");
```

Setelah `const TRACE_URL = ...`:

```js
const DEFAULT_ATTEMPTS = 8;
const MAX_ATTEMPTS = 20;
const TOTAL_BUDGET_MS = 10 * 60 * 1000;
const HEALTH_TIMEOUT_MS = 20 * 1000;
const SAMPLE_COUNT = 3;
const SAMPLE_GAP_MS = 1000;
const LOCK_STALE_MS = 15 * 60 * 1000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;
```

- [ ] **Step 4: Tambahkan state, lock, log, dan sampling**

Sisipkan sebelum `module.exports`:

```js
function sleepSync(ms) {
  if (!(ms > 0)) return;
  const shared = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(shared), 0, 0, ms);
}

function isAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function redact(text) {
  return String(text ?? "")
    .replace(/(private_key|access_token)\s*[=:]\s*\S+/gi, "$1=<redacted>")
    .replace(/(PrivateKey)\s*=\s*\S+/g, "$1=<redacted>")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1<redacted>");
}

function log(paths, message) {
  const line = `${new Date().toISOString()} ${redact(message)}`;
  try {
    if (fs.existsSync(paths.logFile) && fs.statSync(paths.logFile).size > LOG_MAX_BYTES) {
      fs.renameSync(paths.logFile, paths.logFile + ".1");
    }
    fs.appendFileSync(paths.logFile, line + "\n", { mode: 0o600 });
    try {
      fs.chmodSync(paths.logFile, 0o600);
    } catch {}
  } catch {}
}

function defaultState() {
  return {
    version: 1,
    backend: "auto",
    lastIp: "",
    lastBlock: "",
    lastRotatedAt: "",
    attempts: 0,
    lastResult: "",
    lastError: "",
    updatedAt: "",
  };
}

function loadState(paths) {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.stateFile, "utf8"));
    return { ...defaultState(), ...raw };
  } catch {
    return defaultState();
  }
}

function saveState(paths, patch) {
  const next = { ...loadState(paths), ...patch, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(paths.stateFile), { recursive: true });
  fs.writeFileSync(paths.stateFile, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(paths.stateFile, 0o600);
  } catch {}
  return next;
}

function acquireLock(paths, options = {}) {
  const rawNow = options.now;
  const now =
    typeof rawNow === "function" ? rawNow() : Number.isFinite(rawNow) ? rawNow : Date.now();
  const staleMs = options.staleMs || LOCK_STALE_MS;
  fs.mkdirSync(path.dirname(paths.lockFile), { recursive: true });
  const create = () => {
    const fd = fs.openSync(paths.lockFile, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now }) + "\n");
    fs.closeSync(fd);
  };
  const release = () => {
    try {
      fs.unlinkSync(paths.lockFile);
    } catch {}
  };
  try {
    create();
    return { ok: true, release };
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  let holder = null;
  try {
    holder = JSON.parse(fs.readFileSync(paths.lockFile, "utf8"));
  } catch {}
  const stale = !holder || !holder.pid || !isAlive(holder.pid) || now - Number(holder.at || 0) > staleMs;
  if (!stale) return { ok: false, code: 3, holder };
  try {
    fs.unlinkSync(paths.lockFile);
  } catch {}
  try {
    create();
    return { ok: true, release };
  } catch {
    return { ok: false, code: 3, holder: null };
  }
}

function runCommand(cmd, args, options = {}) {
  const res = childProcess.spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: options.timeoutMs || 60000,
    stdio: ["ignore", "pipe", "pipe"],
    cwd: options.cwd,
  });
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : "",
  };
}

function findCurl(options = {}) {
  if (options.curl) return options.curl;
  return which(process.platform === "win32" ? "curl.exe" : "curl");
}

function traceIp(proxyUrl, options = {}) {
  const curl = findCurl(options);
  if (!curl) throw new Error("curl not found");
  const timeoutSec = options.timeoutSec || 10;
  const args = ["-s", "--max-time", String(timeoutSec)];
  if (proxyUrl) args.push("--proxy", proxyUrl);
  args.push(options.traceUrl || TRACE_URL);
  const res = (options.run || runCommand)(curl, args, { timeoutMs: timeoutSec * 1000 + 2000 });
  if (res.error) throw new Error(res.error);
  if (res.status !== 0) throw new Error(`trace failed (exit ${res.status})`);
  const match = /^ip=(.+)$/m.exec(res.stdout || "");
  if (!match) throw new Error("trace did not return ip");
  const ip = match[1].trim();
  return { ip, block: blockKey(ip) };
}

function sampleBlock(proxyUrl, options = {}) {
  const count = options.count || SAMPLE_COUNT;
  const gapMs = options.gapMs === undefined ? SAMPLE_GAP_MS : options.gapMs;
  const sleep = options.sleep || sleepSync;
  const probe = options.probe || ((url) => traceIp(url, options));
  const samples = [];
  for (let index = 0; index < count; index += 1) {
    if (index > 0) sleep(gapMs);
    try {
      const hit = probe(proxyUrl);
      samples.push({ ip: hit.ip, block: hit.block || blockKey(hit.ip), error: "" });
    } catch (error) {
      samples.push({ ip: "", block: "", error: error.message });
    }
  }
  const good = samples.filter((sample) => sample.block);
  if (!good.length) return { ip: "", block: "", stable: false, samples };
  const counts = new Map();
  for (const sample of good) counts.set(sample.block, (counts.get(sample.block) || 0) + 1);
  let best = "";
  let bestCount = 0;
  for (const [block, countValue] of counts) {
    if (countValue > bestCount) {
      best = block;
      bestCount = countValue;
    }
  }
  const ip = (good.find((sample) => sample.block === best) || {}).ip || "";
  return { ip, block: best, stable: good.length === count && counts.size === 1, samples };
}
```

- [ ] **Step 5: Perbarui `module.exports`**

Ganti blok export menjadi:

```js
module.exports = {
  DEFAULT_TUNNEL_PORT,
  defaultPaths,
  ensureDirs,
  resolveBinaries,
  parseProfile,
  splitAddressFamilies,
  buildTunnelConfig,
  loadState,
  saveState,
  acquireLock,
  sampleBlock,
  blockKey,
  sleepSync,
  isAlive,
  redact,
  log,
};
```

- [ ] **Step 6: Jalankan test**

```bash
node scripts/test-warp.js
```

Expected: `18 passed`.

- [ ] **Step 7: Commit**

```bash
git add lib/warp-engine.js scripts/test-warp.js
git commit -m "feat: add warp state, lock, and block sampling"
```

---

### Task 4: Account, profile generation, dan tunnel lifecycle

**Files:**
- Modify: `lib/warp-engine.js`
- Modify: `scripts/test-warp.js`
- Test: `node scripts/test-warp.js`

**Interfaces:**
- Consumes: `resolveBinaries`, `runCommand`, `buildTunnelConfig`, `sampleBlock`, `log`, `sleepSync`, `isAlive`.
- Produces: `register(options)`, `generateProfile(options)`, `validateAccount(options)`, `startTunnel(configFile, options)`, `stopTunnel(options)`, `tunnelHealth(options)`, `readPid(paths)`, `writePid(paths, pid)`, `readCmdline(pid)`.

- [ ] **Step 1: Tambahkan test lifecycle**

Tambahkan sebelum `if (failed > 0)`:

```js
test("register: 429 is classified as RATE_LIMIT", () => {
  const tmp = tempPaths();
  try {
    assert.throws(
      () =>
        engine.register({
          paths: tmp.paths,
          binaries: { wgcf: "/fake/wgcf", wireproxy: "/fake/wireproxy" },
          accountFile: tmp.paths.accountFile,
          run: () => ({ status: 22, stdout: "", stderr: "429 Too Many Requests", error: "" }),
        }),
      (error) => error.code === "RATE_LIMIT",
    );
  } finally {
    tmp.cleanup();
  }
});

test("register: success writes a 600 account file", () => {
  const tmp = tempPaths();
  try {
    const result = engine.register({
      paths: tmp.paths,
      binaries: { wgcf: "/fake/wgcf", wireproxy: "/fake/wireproxy" },
      accountFile: tmp.paths.accountFile,
      run: (cmd, args) => {
        const target = args[args.indexOf("--config") + 1];
        fs.writeFileSync(target, 'private_key = "x"\naccess_token = "y"\n');
        return { status: 0, stdout: "registered", stderr: "", error: "" };
      },
    });
    assert.equal(result.accountFile, tmp.paths.accountFile);
    assert.equal(fs.statSync(tmp.paths.accountFile).mode & 0o777, 0o600);
  } finally {
    tmp.cleanup();
  }
});

test("startTunnel: configtest failure is fatal and does not spawn", () => {
  const tmp = tempPaths();
  try {
    fs.writeFileSync(tmp.paths.tunnelFile, "[Interface]\n");
    assert.throws(
      () =>
        engine.startTunnel(tmp.paths.tunnelFile, {
          paths: tmp.paths,
          binaries: { wgcf: "/fake/wgcf", wireproxy: "/fake/wireproxy" },
          run: () => ({ status: 1, stdout: "", stderr: "bad config", error: "" }),
          spawn: () => {
            throw new Error("must not spawn");
          },
        }),
      /configtest failed/,
    );
  } finally {
    tmp.cleanup();
  }
});

test("stopTunnel: refuses a pid outside the engine dir", () => {
  const tmp = tempPaths();
  try {
    const result = engine.stopTunnel({
      paths: tmp.paths,
      pid: process.pid,
      readCmdline: () => "/usr/bin/foreign-process --flag",
      sleep: () => {},
    });
    assert.equal(result.stopped, false);
    assert.equal(result.foreign, true);
  } finally {
    tmp.cleanup();
  }
});

test("tunnelHealth: reports failure without throwing", () => {
  const tmp = tempPaths();
  try {
    const health = engine.tunnelHealth({
      paths: tmp.paths,
      port: 51888,
      trace: () => {
        throw new Error("no route");
      },
    });
    assert.equal(health.ok, false);
    assert.match(health.error, /no route/);
  } finally {
    tmp.cleanup();
  }
});

test("validateAccount: rejects an account without private_key/access_token", () => {
  const tmp = tempPaths();
  try {
    fs.writeFileSync(tmp.paths.accountFile, 'device_id = "x"\n');
    const result = engine.validateAccount({
      paths: tmp.paths,
      accountFile: tmp.paths.accountFile,
      profileFile: tmp.paths.profileFile,
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /private_key|access_token/);
  } finally {
    tmp.cleanup();
  }
});
```

- [ ] **Step 2: Jalankan test, pastikan gagal**

```bash
node scripts/test-warp.js
```

Expected: FAIL pada `engine.register is not a function`.

- [ ] **Step 3: Implementasikan account dan tunnel**

Sisipkan sebelum `module.exports`:

```js
function readPid(paths) {
  try {
    const raw = fs.readFileSync(paths.pidFile, "utf8").trim();
    return /^\d+$/.test(raw) ? Number(raw) : 0;
  } catch {
    return 0;
  }
}

function writePid(paths, pid) {
  fs.writeFileSync(paths.pidFile, String(pid) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(paths.pidFile, 0o600);
  } catch {}
}

function readCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
  } catch {
    return "";
  }
}

function register(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const binaries = options.binaries || resolveBinaries({ ...options, paths });
  if (!binaries.wgcf) throw new Error("wgcf not found (set OPENCODE_UNLIMITED_WGCF)");
  const accountFile = options.accountFile || paths.accountFile;
  fs.mkdirSync(path.dirname(accountFile), { recursive: true, mode: 0o700 });
  const res = (options.run || runCommand)(
    binaries.wgcf,
    ["register", "--accept-tos", "--config", accountFile],
    { timeoutMs: options.timeoutMs || 60000 },
  );
  const text = `${res.stdout}\n${res.stderr}`;
  if (/429|too many requests|rate.?limit/i.test(text)) {
    const error = new Error("warp register rate limited (429)");
    error.code = "RATE_LIMIT";
    throw error;
  }
  if (res.error) throw new Error(`wgcf register failed: ${res.error}`);
  if (res.status !== 0 || !fs.existsSync(accountFile)) {
    throw new Error(`wgcf register failed (exit ${res.status}): ${redact(text).trim()}`);
  }
  try {
    fs.chmodSync(accountFile, 0o600);
  } catch {}
  return { accountFile };
}

function generateProfile(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const binaries = options.binaries || resolveBinaries({ ...options, paths });
  if (!binaries.wgcf) throw new Error("wgcf not found (set OPENCODE_UNLIMITED_WGCF)");
  const accountFile = options.accountFile || paths.accountFile;
  const profileFile = options.profileFile || paths.profileFile;
  const res = (options.run || runCommand)(
    binaries.wgcf,
    ["generate", "--config", accountFile, "--profile", profileFile],
    { timeoutMs: options.timeoutMs || 30000 },
  );
  if (res.error) throw new Error(`wgcf generate failed: ${res.error}`);
  if (res.status !== 0 || !fs.existsSync(profileFile)) {
    throw new Error(`wgcf generate failed (exit ${res.status})`);
  }
  try {
    fs.chmodSync(profileFile, 0o600);
  } catch {}
  return { profileFile, profileText: fs.readFileSync(profileFile, "utf8") };
}

function validateAccount(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const accountFile = options.accountFile || paths.accountFile;
  if (!fs.existsSync(accountFile)) return { ok: false, reason: "account missing" };
  const text = fs.readFileSync(accountFile, "utf8");
  if (!/private_key\s*=/.test(text) || !/access_token\s*=/.test(text)) {
    return { ok: false, reason: "account missing private_key or access_token" };
  }
  const profileFile = options.profileFile || paths.profileFile;
  const generated = generateProfile({ ...options, paths, accountFile, profileFile });
  const port = Number(options.port || 51889);
  fs.mkdirSync(paths.candidateDir, { recursive: true, mode: 0o700 });
  const configFile = path.join(paths.candidateDir, "validate.conf");
  fs.writeFileSync(configFile, buildTunnelConfig(generated.profileText, { port }), { mode: 0o600 });
  const tempPaths = { ...paths, pidFile: path.join(paths.candidateDir, "validate.pid") };
  stopTunnel({ ...options, paths: tempPaths, port });
  try {
    startTunnel(configFile, {
      ...options,
      paths: tempPaths,
      port,
      proxyUrl: `socks5://127.0.0.1:${port}`,
    });
    stopTunnel({ ...options, paths: tempPaths, port });
    return { ok: true, profileText: generated.profileText };
  } catch (error) {
    stopTunnel({ ...options, paths: tempPaths, port });
    return { ok: false, reason: error.message };
  }
}

function startTunnel(configFile, options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const binaries = options.binaries || resolveBinaries({ ...options, paths });
  if (!binaries.wireproxy) throw new Error("wireproxy not found (set OPENCODE_UNLIMITED_WIREPROXY)");
  if (!fs.existsSync(configFile)) throw new Error(`tunnel config missing: ${configFile}`);
  const test = (options.run || runCommand)(
    binaries.wireproxy,
    ["--configtest", "--config", configFile],
    { timeoutMs: 10000 },
  );
  if (test.error || test.status !== 0) {
    throw new Error(`wireproxy configtest failed: ${redact(test.stderr || test.error).trim()}`);
  }
  fs.mkdirSync(paths.configDir, { recursive: true, mode: 0o700 });
  const outFd = fs.openSync(paths.logFile, "a", 0o600);
  const child = (options.spawn || childProcess.spawn)(binaries.wireproxy, ["--config", configFile], {
    detached: true,
    stdio: ["ignore", outFd, outFd],
    cwd: paths.warpDir,
  });
  if (!child || !child.pid) {
    fs.closeSync(outFd);
    throw new Error("failed to spawn wireproxy");
  }
  child.unref();
  writePid(paths, child.pid);
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const proxyUrl = options.proxyUrl || `socks5://127.0.0.1:${port}`;
  const deadline = Date.now() + (options.healthTimeoutMs || HEALTH_TIMEOUT_MS);
  let healthy = false;
  while (Date.now() < deadline) {
    if (!isAlive(child.pid)) break;
    const health = tunnelHealth({ ...options, paths, port, proxyUrl, trace: options.trace });
    if (health.ok) {
      healthy = true;
      break;
    }
    (options.sleep || sleepSync)(500);
  }
  if (!healthy) {
    stopTunnel({ ...options, paths, pid: child.pid });
    throw new Error("tunnel did not become healthy");
  }
  log(paths, `tunnel started (pid ${child.pid}, config ${path.basename(configFile)})`);
  return { pid: child.pid };
}

function stopTunnel(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const pid = options.pid || readPid(paths);
  if (!pid) return { stopped: false };
  const cmdline = (options.readCmdline || readCmdline)(pid);
  if (cmdline && !cmdline.includes(paths.warpDir)) {
    log(paths, `refusing to stop foreign pid ${pid}`);
    return { stopped: false, foreign: true };
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {}
  const deadline = Date.now() + (options.timeoutMs || 5000);
  while (Date.now() < deadline && isAlive(pid)) (options.sleep || sleepSync)(100);
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  if (readPid(paths) === pid) {
    try {
      fs.unlinkSync(paths.pidFile);
    } catch {}
  }
  log(paths, `tunnel stopped (pid ${pid})`);
  return { stopped: true };
}

function tunnelHealth(options = {}) {
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const proxyUrl = options.proxyUrl || `socks5://127.0.0.1:${port}`;
  try {
    const trace = options.trace || traceIp;
    const hit = trace(proxyUrl, options);
    return { ok: Boolean(hit.block), ip: hit.ip, block: hit.block, proxyUrl };
  } catch (error) {
    return { ok: false, error: error.message, proxyUrl };
  }
}
```

- [ ] **Step 4: Perbarui `module.exports`**

Tambahkan ke blok export:

```js
  register,
  generateProfile,
  validateAccount,
  startTunnel,
  stopTunnel,
  tunnelHealth,
  readPid,
  writePid,
  readCmdline,
```

- [ ] **Step 5: Jalankan test**

```bash
node scripts/test-warp.js
```

Expected: `24 passed`.

- [ ] **Step 6: Commit**

```bash
git add lib/warp-engine.js scripts/test-warp.js
git commit -m "feat: add warp account and tunnel lifecycle"
```

---

### Task 5: State machine rotasi

**Files:**
- Modify: `lib/warp-engine.js`
- Modify: `scripts/test-warp.js`
- Test: `node scripts/test-warp.js`

**Interfaces:**
- Consumes: `acquireLock`, `loadState`, `saveState`, `sampleBlock`, `sleepSync`, `register`, `generateProfile`, `buildTunnelConfig`, `startTunnel`, `stopTunnel`, `tunnelHealth`, `record`, `log`, `defaultPaths`.
- Produces: `rotateUntilNewBlock(options)` dengan hasil `{ ok, code, result, before, after, attempts, stable, error, rollback }`.

- [ ] **Step 1: Tambahkan fixture dan test rotasi**

Tambahkan sebelum `if (failed > 0)`:

```js
function rotateFixture(blocks, options = {}) {
  const tmp = tempPaths();
  const calls = {
    register: 0,
    generate: 0,
    start: [],
    stop: 0,
    sleep: [],
    record: [],
    restart: 0,
  };
  let sampleIndex = 0;
  const deps = {
    sampleBlock: () => {
      const block = blocks[Math.min(sampleIndex, blocks.length - 1)];
      sampleIndex += 1;
      return { ip: block.split("/")[0], block, stable: true, samples: [] };
    },
    register: ({ accountFile }) => {
      calls.register += 1;
      fs.mkdirSync(path.dirname(accountFile), { recursive: true });
      fs.writeFileSync(accountFile, 'private_key = "new"\naccess_token = "new"\n');
      return { accountFile };
    },
    generateProfile: ({ profileFile }) => {
      calls.generate += 1;
      fs.writeFileSync(profileFile, profileText());
      return { profileFile, profileText: profileText() };
    },
    startTunnel: (file) => {
      calls.start.push(file);
    },
    stopTunnel: () => {
      calls.stop += 1;
    },
    tunnelHealth: () => ({ ok: true }),
    record: (entry) => calls.record.push(entry),
    restartService: () => {
      calls.restart += 1;
    },
    sleep: (ms) => calls.sleep.push(ms),
  };
  fs.writeFileSync(tmp.paths.accountFile, 'private_key = "old"\naccess_token = "old"\n');
  fs.writeFileSync(tmp.paths.profileFile, profileText());
  fs.writeFileSync(tmp.paths.tunnelFile, engine.buildTunnelConfig(profileText(), {}));
  if (options.baseline) engine.saveState(tmp.paths, { lastBlock: options.baseline });
  return { tmp, calls, deps };
}

test("rotateUntilNewBlock: retries until the block changes", () => {
  const fixture = rotateFixture(["10.0.0.1/32", "10.0.0.1/32", "10.0.0.2/32"], {
    baseline: "10.0.0.1/32",
  });
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 8,
      deps: fixture.deps,
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "changed");
    assert.equal(result.attempts, 2);
    assert.equal(fixture.calls.register, 2);
    assert.equal(fixture.calls.start.length, 2);
    assert.equal(fixture.calls.restart, 1);
    assert.equal(fixture.calls.sleep[0], 1000);
    assert.equal(engine.loadState(fixture.tmp.paths).lastBlock, "10.0.0.2/32");
    assert.equal(
      fs.readFileSync(fixture.tmp.paths.tunnelFile, "utf8"),
      fs.readFileSync(path.join(fixture.tmp.paths.currentDir, "wireproxy.conf"), "utf8"),
    );
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: first run with no state only records a baseline", () => {
  const fixture = rotateFixture(["10.0.0.1/32"]);
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 8,
      deps: fixture.deps,
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "baseline");
    assert.equal(fixture.calls.register, 0);
    assert.equal(engine.loadState(fixture.tmp.paths).lastBlock, "10.0.0.1/32");
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: no baseline and dead tunnel fails honestly", () => {
  const fixture = rotateFixture([""]);
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 8,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.equal(result.reason, "no-baseline");
    assert.equal(fixture.calls.register, 0);
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: exhausted attempts restore the rollback snapshot", () => {
  const fixture = rotateFixture(
    ["10.0.0.1/32", "10.0.0.1/32", "10.0.0.1/32", "10.0.0.1/32"],
    { baseline: "10.0.0.1/32" },
  );
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 3,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.equal(result.reason, "exhausted");
    assert.equal(result.attempts, 3);
    assert.equal(fixture.calls.register, 3);
    assert.ok(fixture.calls.start.some((file) => file === fixture.tmp.paths.tunnelFile));
    assert.match(fs.readFileSync(fixture.tmp.paths.accountFile, "utf8"), /old/);
    assert.deepEqual(fixture.calls.sleep.slice(0, 2), [1000, 2000]);
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: 429 retries 30/60/120 then aborts with rollback", () => {
  const fixture = rotateFixture(["10.0.0.1/32", "10.0.0.1/32"], { baseline: "10.0.0.1/32" });
  fixture.deps.register = () => {
    const error = new Error("rate limited");
    error.code = "RATE_LIMIT";
    throw error;
  };
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 3,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.equal(result.reason, "rate-limit");
    assert.deepEqual(fixture.calls.sleep, [30000, 60000, 120000]);
    assert.ok(fixture.calls.start.some((file) => file === fixture.tmp.paths.tunnelFile));
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: a held lock returns code 3", () => {
  const fixture = rotateFixture(["10.0.0.1/32"], { baseline: "10.0.0.1/32" });
  const lock = engine.acquireLock(fixture.tmp.paths);
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 3,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 3);
    assert.equal(result.reason, "locked");
    assert.equal(fixture.calls.register, 0);
  } finally {
    lock.release();
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: unstable samples still succeed on majority and report stable=false", () => {
  const fixture = rotateFixture(["10.0.0.1/32"], { baseline: "10.0.0.1/32" });
  let call = 0;
  fixture.deps.sampleBlock = () => {
    call += 1;
    if (call === 1) return { ip: "10.0.0.1", block: "10.0.0.1/32", stable: false, samples: [] };
    return { ip: "10.0.0.2", block: "10.0.0.2/32", stable: false, samples: [] };
  };
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 3,
      deps: fixture.deps,
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "changed");
    assert.equal(result.stable, false);
  } finally {
    fixture.tmp.cleanup();
  }
});
```

- [ ] **Step 2: Jalankan test, pastikan gagal**

```bash
node scripts/test-warp.js
```

Expected: FAIL pada `engine.rotateUntilNewBlock is not a function`.

- [ ] **Step 3: Implementasikan snapshot, promote, archive, retry, dan rotasi**

Sisipkan sebelum `module.exports`:

```js
const CORE_FILES = [ACCOUNT_NAME, PROFILE_NAME, TUNNEL_NAME];

function snapshot(paths) {
  fs.mkdirSync(paths.rollbackDir, { recursive: true, mode: 0o700 });
  const copied = [];
  for (const name of CORE_FILES) {
    const source = path.join(paths.warpDir, name);
    if (!fs.existsSync(source)) continue;
    const target = path.join(paths.rollbackDir, name);
    fs.copyFileSync(source, target);
    try {
      fs.chmodSync(target, 0o600);
    } catch {}
    copied.push(name);
  }
  return copied;
}

function promote(paths) {
  fs.mkdirSync(paths.currentDir, { recursive: true, mode: 0o700 });
  for (const name of CORE_FILES) {
    const source = path.join(paths.candidateDir, name);
    if (!fs.existsSync(source)) continue;
    fs.copyFileSync(source, path.join(paths.warpDir, name));
    fs.copyFileSync(source, path.join(paths.currentDir, name));
  }
}

function restore(paths, deps, options) {
  const files = CORE_FILES.filter((name) => fs.existsSync(path.join(paths.rollbackDir, name)));
  if (!files.length) return { restored: false, reason: "no rollback snapshot" };
  deps.stopTunnel({ ...options, paths });
  fs.mkdirSync(paths.currentDir, { recursive: true, mode: 0o700 });
  for (const name of files) {
    fs.copyFileSync(path.join(paths.rollbackDir, name), path.join(paths.warpDir, name));
    fs.copyFileSync(path.join(paths.rollbackDir, name), path.join(paths.currentDir, name));
  }
  if (!files.includes(TUNNEL_NAME)) return { restored: false, reason: "rollback tunnel config missing" };
  let lastError = "";
  for (let index = 0; index < 3; index += 1) {
    try {
      deps.startTunnel(paths.tunnelFile, { ...options, paths });
      return { restored: true };
    } catch (error) {
      lastError = error.message;
      deps.sleep(1000);
    }
  }
  return { restored: false, error: lastError };
}

function archiveAttempt(paths, attempt) {
  fs.mkdirSync(paths.attemptsDir, { recursive: true, mode: 0o700 });
  const pairs = [
    [ACCOUNT_NAME, `attempt-${attempt}.toml`],
    [PROFILE_NAME, `attempt-${attempt}-profile.conf`],
    [TUNNEL_NAME, `attempt-${attempt}.conf`],
  ];
  for (const [sourceName, targetName] of pairs) {
    const source = path.join(paths.candidateDir, sourceName);
    if (!fs.existsSync(source)) continue;
    const target = path.join(paths.attemptsDir, targetName);
    fs.copyFileSync(source, target);
    try {
      fs.chmodSync(target, 0o600);
    } catch {}
  }
}

function backoff(attempt) {
  return Math.min(15000, 1000 * 2 ** Math.max(0, attempt - 1));
}

function normalizeBlock(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const slash = text.indexOf("/");
  const bare = slash > 0 ? text.slice(0, slash) : text;
  return blockKey(bare);
}

function registerWithRetry(deps, paths, attempt, options) {
  const waits = [30000, 60000, 120000];
  for (let index = 0; index <= waits.length; index += 1) {
    try {
      return deps.register({
        ...options,
        paths,
        accountFile: path.join(paths.candidateDir, ACCOUNT_NAME),
      });
    } catch (error) {
      if (error.code !== "RATE_LIMIT" || index === waits.length) throw error;
      log(paths, `attempt ${attempt}: 429, retry ${index + 1}/3 in ${waits[index] / 1000}s`);
      deps.sleep(waits[index]);
    }
  }
  throw new Error("unreachable");
}

function rotateUntilNewBlock(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const deps = {
    sampleBlock,
    register,
    generateProfile,
    buildTunnelConfig,
    startTunnel,
    stopTunnel,
    tunnelHealth,
    record,
    restartService: () => {},
    sleep: sleepSync,
    ...(options.deps || {}),
  };
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const proxyUrl = options.proxyUrl || `socks5://127.0.0.1:${port}`;
  const requestedAttempts = Number(options.attempts);
  const maxAttempts = Number.isFinite(requestedAttempts)
    ? Math.min(MAX_ATTEMPTS, Math.max(1, Math.trunc(requestedAttempts)))
    : DEFAULT_ATTEMPTS;
  const budgetMs = Number(options.budgetMs || TOTAL_BUDGET_MS);
  const startedAt = Date.now();
  ensureDirs(paths);
  const lock = acquireLock(paths);
  if (!lock.ok) return { ok: false, code: 3, reason: "locked", holder: lock.holder };
  try {
    const state = loadState(paths);
    const before = deps.sampleBlock(proxyUrl, { ...options, sleep: deps.sleep });
    const baselineBlock = normalizeBlock(state.lastBlock);
    if (!baselineBlock) {
      if (!before.block) {
        log(paths, "rotate aborted: no baseline and tunnel unreadable");
        return { ok: false, code: 1, reason: "no-baseline", before, attempts: 0 };
      }
      saveState(paths, {
        lastIp: before.ip,
        lastBlock: before.block,
        lastRotatedAt: new Date().toISOString(),
        attempts: 0,
        lastResult: "baseline",
        lastError: "",
      });
      log(paths, `baseline set: ${before.block}`);
      return { ok: true, code: 0, result: "baseline", before: null, after: before, attempts: 0, stable: before.stable };
    }
    snapshot(paths);
    let lastError = "";
    let attemptsDone = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (Date.now() - startedAt > budgetMs) {
        lastError = "total time budget exceeded";
        break;
      }
      attemptsDone = attempt;
      log(paths, `attempt ${attempt}/${maxAttempts}: registering`);
      try {
        registerWithRetry(deps, paths, attempt, options);
      } catch (error) {
        if (error.code === "RATE_LIMIT") {
          const rollback = restore(paths, deps, options);
          saveState(paths, { lastResult: "failed", lastError: error.message, attempts: attempt });
          log(paths, `rotate aborted: ${error.message}`);
          return { ok: false, code: 1, reason: "rate-limit", before, attempts: attempt, stable: false, error: error.message, rollback };
        }
        lastError = error.message;
        log(paths, `attempt ${attempt}: register failed: ${error.message}`);
        deps.sleep(backoff(attempt));
        continue;
      }
      try {
        const generated = deps.generateProfile({
          ...options,
          paths,
          accountFile: path.join(paths.candidateDir, ACCOUNT_NAME),
          profileFile: path.join(paths.candidateDir, PROFILE_NAME),
        });
        const tunnelText = deps.buildTunnelConfig(generated.profileText, { port });
        fs.mkdirSync(paths.candidateDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(paths.candidateDir, TUNNEL_NAME), tunnelText, { mode: 0o600 });
      } catch (error) {
        lastError = error.message;
        log(paths, `attempt ${attempt}: profile failed: ${error.message}`);
        deps.sleep(backoff(attempt));
        continue;
      }
      deps.stopTunnel({ ...options, paths });
      try {
        deps.startTunnel(path.join(paths.candidateDir, TUNNEL_NAME), { ...options, paths, port, proxyUrl });
      } catch (error) {
        lastError = error.message;
        log(paths, `attempt ${attempt}: tunnel failed: ${error.message}`);
        deps.stopTunnel({ ...options, paths });
        deps.sleep(backoff(attempt));
        continue;
      }
      const after = deps.sampleBlock(proxyUrl, { ...options, sleep: deps.sleep });
      if (after.block && after.block !== baselineBlock) {
        promote(paths);
        saveState(paths, {
          lastIp: after.ip,
          lastBlock: after.block,
          lastRotatedAt: new Date().toISOString(),
          attempts: attempt,
          lastResult: "changed",
          lastError: "",
        });
        deps.record({ ip: after.ip, status: 200 });
        if (options.reason === "free-limit" && before.ip) {
          deps.record({ ip: before.ip, status: 429, note: "free-limit" });
        }
        if (!options.noRestart) deps.restartService();
        log(paths, `rotated ${baselineBlock} -> ${after.block} in ${attempt} attempt(s)`);
        return { ok: true, code: 0, result: "changed", before, after, attempts: attempt, stable: after.stable };
      }
      lastError = after.block ? `block unchanged: ${after.block}` : "candidate tunnel unreadable";
      archiveAttempt(paths, attempt);
      deps.stopTunnel({ ...options, paths });
      log(paths, `attempt ${attempt}: ${lastError}`);
      if (attempt < maxAttempts) deps.sleep(backoff(attempt));
    }
    const rollback = restore(paths, deps, options);
    saveState(paths, {
      lastResult: "failed",
      lastError: lastError || "attempts exhausted",
      attempts: attemptsDone,
    });
    log(paths, `rotate failed: ${lastError || "attempts exhausted"}`);
    return {
      ok: false,
      code: 1,
      reason: "exhausted",
      before,
      attempts: attemptsDone,
      stable: false,
      error: lastError || "attempts exhausted",
      rollback,
    };
  } finally {
    lock.release();
  }
}
```

- [ ] **Step 4: Perbarui `module.exports`**

Tambahkan `rotateUntilNewBlock` ke blok export.

- [ ] **Step 5: Jalankan test**

```bash
node scripts/test-warp.js
```

Expected: `31 passed`.

- [ ] **Step 6: Commit**

```bash
git add lib/warp-engine.js scripts/test-warp.js
git commit -m "feat: add warp rotation state machine with rollback"
```

---

### Task 6: `ensure`, `status`, dan `doctor`

**Files:**
- Modify: `lib/warp-engine.js`
- Modify: `scripts/test-warp.js`
- Test: `node scripts/test-warp.js`

**Interfaces:**
- Consumes: `loadState`, `saveState`, `ensureDirs`, `resolveBinaries`, `readPid`, `isAlive`, `tunnelHealth`, `startTunnel`, `stopTunnel`, `sleepSync`, `runCommand`, `redact`.
- Produces: `resolveBackend(options)`, `portOwner(port, options)`, `ensure(options)`, `collectStatus(options)`, `collectDoctor(options)`.

- [ ] **Step 1: Tambahkan test ensure, status, dan doctor**

Tambahkan sebelum `if (failed > 0)`:

```js
test("ensure: healthy tunnel is not started again", () => {
  const tmp = tempPaths();
  const calls = [];
  try {
    fs.writeFileSync(tmp.paths.tunnelFile, "[Interface]\n");
    const result = engine.ensure({
      paths: tmp.paths,
      deps: {
        tunnelHealth: () => ({ ok: true, ip: "1.2.3.4", block: "1.2.3.4/32" }),
        startTunnel: () => calls.push("start"),
        stopTunnel: () => calls.push("stop"),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "already-up");
    assert.deepEqual(calls, []);
    assert.equal(engine.loadState(tmp.paths).lastBlock, "1.2.3.4/32");
  } finally {
    tmp.cleanup();
  }
});

test("ensure: dead tunnel starts the last config", () => {
  const tmp = tempPaths();
  const calls = [];
  let healthCalls = 0;
  try {
    fs.writeFileSync(tmp.paths.tunnelFile, "[Interface]\n");
    const result = engine.ensure({
      paths: tmp.paths,
      deps: {
        tunnelHealth: () => {
          healthCalls += 1;
          return healthCalls === 1
            ? { ok: false, error: "down" }
            : { ok: true, ip: "5.6.7.8", block: "5.6.7.8/32" };
        },
        startTunnel: (file) => calls.push(file),
        stopTunnel: () => {},
        sleep: () => {},
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "started");
    assert.deepEqual(calls, [tmp.paths.tunnelFile]);
  } finally {
    tmp.cleanup();
  }
});

test("ensure: no tunnel config returns code 2", () => {
  const tmp = tempPaths();
  try {
    const result = engine.ensure({
      paths: tmp.paths,
      deps: {
        tunnelHealth: () => ({ ok: false, error: "down" }),
        startTunnel: () => {
          throw new Error("must not start");
        },
        stopTunnel: () => {},
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 2);
    assert.equal(result.reason, "no-tunnel-config");
  } finally {
    tmp.cleanup();
  }
});

test("collectStatus: reports backend and the stored block without probing a dead tunnel", () => {
  const tmp = tempPaths();
  try {
    engine.saveState(tmp.paths, {
      backend: "wgcf",
      lastIp: "9.9.9.9",
      lastBlock: "9.9.9.9/32",
    });
    const status = engine.collectStatus({
      paths: tmp.paths,
      binaries: { wgcf: "/x/wgcf", wireproxy: "/x/wireproxy", warpCli: "" },
      config: { proxy: "socks5://127.0.0.1:51888", ipMode: "warp" },
    });
    assert.equal(status.backend, "wgcf");
    assert.equal(status.tunnel.running, false);
    assert.equal(status.tunnel.block, "9.9.9.9/32");
    assert.equal(status.config.ipMode, "warp");
  } finally {
    tmp.cleanup();
  }
});

test("collectDoctor: missing binaries fail the report", () => {
  const tmp = tempPaths();
  try {
    engine.saveState(tmp.paths, { backend: "wgcf" });
    const report = engine.collectDoctor({
      paths: tmp.paths,
      binaries: { wgcf: "", wireproxy: "", warpCli: "" },
      deps: {
        run: () => ({ status: 1, stdout: "inactive\n", stderr: "", error: "" }),
        portOwner: () => ({ listening: false, pid: 0 }),
      },
    });
    assert.equal(report.ok, false);
    assert.ok(report.checks.some((check) => check.name === "wgcf" && !check.ok));
    assert.ok(report.checks.some((check) => check.name === "wireproxy" && !check.ok));
  } finally {
    tmp.cleanup();
  }
});

test("collectDoctor: active warp-rotator is an error for the wgcf backend", () => {
  const tmp = tempPaths();
  try {
    engine.saveState(tmp.paths, { backend: "wgcf" });
    const report = engine.collectDoctor({
      paths: tmp.paths,
      binaries: { wgcf: "/x/wgcf", wireproxy: "/x/wireproxy", warpCli: "" },
      deps: {
        run: (cmd, args) => {
          if (args && args.includes("is-active")) {
            return { status: 0, stdout: "active\n", stderr: "", error: "" };
          }
          return { status: 1, stdout: "", stderr: "", error: "" };
        },
        portOwner: () => ({ listening: false, pid: 0 }),
      },
    });
    assert.equal(report.ok, false);
    assert.ok(
      report.checks.some(
        (check) => check.name === "legacy-service" && !check.ok && check.severity === "error",
      ),
    );
  } finally {
    tmp.cleanup();
  }
});
```

- [ ] **Step 2: Jalankan test, pastikan gagal**

```bash
node scripts/test-warp.js
```

Expected: FAIL pada `engine.ensure is not a function`.

- [ ] **Step 3: Implementasikan backend, port, ensure, status, dan doctor**

Sisipkan sebelum `module.exports`:

```js
function resolveBackend(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const state = loadState(paths);
  const configured = String(options.backend || state.backend || "auto").toLowerCase();
  if (configured === "wgcf" || configured === "cli") return configured;
  const binaries = options.binaries || resolveBinaries({ ...options, paths });
  return binaries.wgcf && binaries.wireproxy ? "wgcf" : "cli";
}

function portOwner(port, options = {}) {
  const run = options.run || runCommand;
  if (process.platform === "linux") {
    const res = run("ss", ["-ltnp", `sport = :${port}`], { timeoutMs: 3000 });
    const text = `${res.stdout || ""}\n${res.stderr || ""}`;
    const pids = [...text.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]));
    const listening = /LISTEN/.test(text) || pids.length > 0;
    return { listening, pids, pid: pids[0] || 0, source: "ss" };
  }
  return { listening: false, pids: [], pid: 0, source: "unknown" };
}

function ensure(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const deps = {
    tunnelHealth,
    startTunnel,
    stopTunnel,
    sleep: sleepSync,
    ...(options.deps || {}),
  };
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const proxyUrl = options.proxyUrl || `socks5://127.0.0.1:${port}`;
  ensureDirs(paths);
  const first = deps.tunnelHealth({ ...options, paths, port, proxyUrl });
  if (first.ok) {
    saveState(paths, { lastIp: first.ip, lastBlock: first.block });
    return { ok: true, result: "already-up", health: first, port, proxyUrl };
  }
  if (!fs.existsSync(paths.tunnelFile)) {
    return {
      ok: false,
      code: 2,
      reason: "no-tunnel-config",
      error: "no tunnel config; run warp migrate or warp on first",
      health: first,
      port,
      proxyUrl,
    };
  }
  deps.stopTunnel({ ...options, paths, port });
  let lastError = first.error || "tunnel unhealthy";
  for (let index = 0; index < 3; index += 1) {
    try {
      deps.startTunnel(paths.tunnelFile, { ...options, paths, port, proxyUrl });
      const health = deps.tunnelHealth({ ...options, paths, port, proxyUrl });
      if (health.ok) {
        saveState(paths, { lastIp: health.ip, lastBlock: health.block });
        return { ok: true, result: "started", health, port, proxyUrl };
      }
      lastError = health.error || "tunnel unhealthy";
    } catch (error) {
      lastError = error.message;
    }
    deps.sleep(1000);
  }
  return { ok: false, code: 1, reason: "unhealthy", error: lastError, port, proxyUrl };
}

function collectStatus(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const state = loadState(paths);
  const binaries = options.binaries || resolveBinaries({ ...options, paths });
  const backend = resolveBackend({ ...options, paths, binaries });
  const cfg = options.config || {};
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const proxyUrl = options.proxyUrl || `socks5://127.0.0.1:${port}`;
  const pid = readPid(paths);
  const running = isAlive(pid);
  const health = running && !options.skipHealth
    ? tunnelHealth({ ...options, paths, port, proxyUrl })
    : null;
  return {
    backend,
    binaries,
    state,
    tunnel: {
      pid,
      running,
      port,
      healthy: health ? Boolean(health.ok) : false,
      ip: (health && health.ip) || state.lastIp,
      block: (health && health.block) || state.lastBlock,
    },
    config: { proxy: cfg.proxy || "", ipMode: cfg.ipMode || "manual" },
  };
}

function fileMode(file) {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return 0;
  }
}

function collectDoctor(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const deps = { run: runCommand, portOwner, ...(options.deps || {}) };
  const binaries = options.binaries || resolveBinaries({ ...options, paths });
  const backend = resolveBackend({ ...options, paths, binaries });
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const checks = [];
  const add = (name, ok, detail, severity = "error") => {
    checks.push({ name, ok: Boolean(ok), detail: String(detail || ""), severity });
  };

  if (backend === "wgcf") {
    add("wgcf", Boolean(binaries.wgcf), binaries.wgcf || "not found");
    add("wireproxy", Boolean(binaries.wireproxy), binaries.wireproxy || "not found");
  } else {
    add("warp-cli", Boolean(binaries.warpCli), binaries.warpCli || "not found");
  }

  const owner = deps.portOwner(port, { run: deps.run });
  const pid = readPid(paths);
  const running = isAlive(pid);
  const portOk = !owner.listening || (pid > 0 && owner.pid === pid);
  add(
    "port",
    portOk,
    owner.listening
      ? `51888 listening (pid ${owner.pid || "unknown"})`
      : "51888 free",
  );
  if (pid > 0 && !running) {
    add("pid", false, `stale pid file: ${pid}`, "warn");
  } else {
    add("pid", true, pid > 0 ? `tunnel pid ${pid}` : "no tunnel pid", "info");
  }

  if (fs.existsSync(paths.stateFile)) {
    const mode = fileMode(paths.stateFile);
    add("state-perms", (mode & 0o077) === 0, `mode ${mode.toString(8)}`);
  }
  if (fs.existsSync(paths.warpDir)) {
    const mode = fileMode(paths.warpDir);
    add("data-perms", (mode & 0o077) === 0, `mode ${mode.toString(8)}`, "warn");
  }

  const legacy = deps.run("systemctl", ["is-active", "warp-rotator"], { timeoutMs: 3000 });
  const legacyActive = String(legacy.stdout || "").trim() === "active";
  add(
    "legacy-service",
    !legacyActive,
    legacyActive ? "warp-rotator is still active" : "inactive",
    backend === "wgcf" ? "error" : "warn",
  );

  const artifacts = deps.run("pgrep", ["-af", "tjk-warp"], { timeoutMs: 3000 });
  add(
    "tjk-warp",
    artifacts.status !== 0,
    artifacts.status === 0 ? "tjk-warp processes found (not managed)" : "none",
    "info",
  );

  return { ok: !checks.some((check) => !check.ok && check.severity === "error"), checks };
}
```

- [ ] **Step 4: Perbarui `module.exports`**

Tambahkan ke blok export:

```js
  resolveBackend,
  portOwner,
  ensure,
  collectStatus,
  collectDoctor,
```

- [ ] **Step 5: Jalankan test**

```bash
node scripts/test-warp.js
```

Expected: `38 passed`.

- [ ] **Step 6: Commit**

```bash
git add lib/warp-engine.js scripts/test-warp.js
git commit -m "feat: add warp ensure, status, and doctor"
```

---

### Task 7: Tulis ulang `cmdWarp` sebagai backend-aware CLI

**Files:**
- Modify: `bin/opencode-unlimited`
- Test: `node --check bin/opencode-unlimited`, perintah `warp status` dengan direktori sementara

**Interfaces:**
- Consumes: `warpEngine` (`defaultPaths`, `ensureDirs`, `resolveBackend`, `register`, `generateProfile`, `buildTunnelConfig`, `ensure`, `stopTunnel`, `rotateUntilNewBlock`, `collectStatus`, `collectDoctor`, `migrate`, `saveState`, `blockKey`), `getConfig`, `saveConfig`, `applyProxy`, `stopBridge`, `restartService`, `getWarpCli`, `getEgressIp`, `updateCrontab`.
- Produces: `warp on|off|rotate|ensure|status|doctor|migrate|backend`, flag `--json`, `--reason`, `--attempts`, `--no-restart`, `--dry-run`; exit code 0/1/2/3.

- [ ] **Step 1: Muat engine setelah `rootDir` ditentukan**

Tambahkan tepat setelah blok:

```js
const bundledPlugin = path.join(rootDir, "plugins", "unlimited-shield.js");
```

baris:

```js
const warpEngine = require(path.join(rootDir, "lib", "warp-engine.js"));
```

- [ ] **Step 2: Tambahkan helper WARP sebelum `cmdWarp`**

Tambahkan tepat sebelum `function cmdWarp(rest) {`:

```js
const WARP_TUNNEL_PORT = 51888;

function getWarpPaths() {
  return warpEngine.defaultPaths(process.env, userHome);
}

function parseWarpFlags(rest) {
  const flags = { attempts: 8, json: false, reason: "", noRestart: false, dryRun: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--no-restart") flags.noRestart = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--reason") flags.reason = String(rest[++i] || "");
    else if (arg.startsWith("--reason=")) flags.reason = arg.slice("--reason=".length);
    else if (arg === "--attempts") flags.attempts = Number(rest[++i]);
    else if (arg.startsWith("--attempts=")) flags.attempts = Number(arg.slice("--attempts=".length) || NaN);
  }
  return flags;
}

function spinWait(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {}
}

function installWarpAutostart() {
  if (process.platform !== "linux") {
    writeInfo("autostart via cron is linux-only, skipped");
    return;
  }
  const cli = path.join(rootDir, "bin", "opencode-unlimited");
  if (
    updateCrontab(
      " warp ensure",
      `@reboot /usr/bin/env node "${cli}" warp ensure >/dev/null 2>&1`,
    )
  ) {
    writeOk("autostart installed: warp ensure on boot");
  }
}

function removeWarpAutostart() {
  if (process.platform !== "linux") return;
  if (updateCrontab(" warp ensure", "")) {
    writeInfo("autostart removed: warp ensure no longer runs on boot");
  }
}
```

- [ ] **Step 3: Ganti seluruh fungsi `cmdWarp`**

Ganti hanya fungsi `cmdWarp` lama: mulai `function cmdWarp(rest) {` sampai kurung tutup fungsi itu (brace seimbang). **Jangan** menghapus `cmdClear`, `readCrontab`/`updateCrontab`, atau `cmdWatch` yang disisipkan Task 1 di antara `cmdWarp` dan `cmdRun`. Ganti dengan:

```js
function cmdWarpOn() {
  const paths = getWarpPaths();
  const backend = warpEngine.resolveBackend({ paths });
  if (backend === "cli") {
    const warp = getWarpCli();
    if (!warp) {
      writeBad("warp-cli not found, install Cloudflare WARP or set warp backend auto");
      process.exitCode = 2;
      return;
    }
    try {
      childProcess.execSync(`"${warp}" mode proxy`, { stdio: "ignore" });
      childProcess.execSync(`"${warp}" proxy port 40000`, { stdio: "ignore" });
      childProcess.execSync(`"${warp}" connect`, { stdio: "ignore" });
    } catch {}
    const cfg = getConfig();
    cfg.proxy = "socks5://127.0.0.1:40000";
    cfg.ipMode = "warp";
    saveConfig(cfg);
    if (!applyProxy(cfg)) {
      process.exitCode = 1;
      return;
    }
    restartService();
    installWarpAutostart();
    writeOk("warp proxy mode on, opencode routed through the bridge");
    return;
  }

  warpEngine.ensureDirs(paths);
  try {
    const accountText = fs.existsSync(paths.accountFile)
      ? fs.readFileSync(paths.accountFile, "utf8")
      : "";
    if (!/private_key\s*=/.test(accountText) || !/access_token\s*=/.test(accountText)) {
      writeStep("==> registering a new WARP account");
      warpEngine.register({ paths });
    }
    if (!fs.existsSync(paths.profileFile)) {
      warpEngine.generateProfile({ paths });
    }
    const profileText = fs.readFileSync(paths.profileFile, "utf8");
    const text = warpEngine.buildTunnelConfig(profileText, { port: WARP_TUNNEL_PORT });
    fs.writeFileSync(paths.tunnelFile, text, { mode: 0o600 });
    fs.chmodSync(paths.tunnelFile, 0o600);
  } catch (error) {
    writeBad("warp setup failed: " + error.message);
    process.exitCode = 1;
    return;
  }

  const result = warpEngine.ensure({ paths, port: WARP_TUNNEL_PORT });
  if (!result.ok) {
    writeBad(`warp tunnel failed: ${result.error || result.reason}`);
    process.exitCode = result.code || 1;
    return;
  }

  const cfg = getConfig();
  cfg.proxy = `socks5://127.0.0.1:${WARP_TUNNEL_PORT}`;
  cfg.ipMode = "warp";
  saveConfig(cfg);
  if (!applyProxy(cfg)) {
    process.exitCode = 1;
    return;
  }
  restartService();
  installWarpAutostart();
  writeOk(`warp on: ${result.health.block || "unknown block"} via ${cfg.proxy}`);
}

function cmdWarpOff() {
  const paths = getWarpPaths();
  const backend = warpEngine.resolveBackend({ paths });
  if (backend === "cli") {
    const warp = getWarpCli();
    if (warp) {
      try {
        childProcess.execSync(`"${warp}" disconnect`, { stdio: "ignore" });
      } catch {}
    }
  } else {
    warpEngine.stopTunnel({ paths });
  }
  stopBridge();
  const cfg = getConfig();
  cfg.proxy = "";
  cfg.ipMode = "manual";
  saveConfig(cfg);
  applyProxy(cfg);
  restartService();
  removeWarpAutostart();
  writeOk("warp off, direct egress");
}

function rotateCli(flags) {
  const cfg = getConfig();
  const warp = getWarpCli();
  if (!warp) {
    writeBad("warp-cli not found");
    process.exitCode = 2;
    return;
  }
  const beforeIp = getEgressIp(cfg.proxy, true) || "";
  try {
    childProcess.execSync(`"${warp}" disconnect`, { stdio: "ignore" });
  } catch {}
  spinWait(2000);
  try {
    childProcess.execSync(`"${warp}" connect`, { stdio: "ignore" });
  } catch {}
  spinWait(4000);
  const afterIp = getEgressIp(cfg.proxy, true) || "";
  const before = { ip: beforeIp, block: warpEngine.blockKey(beforeIp) };
  const after = { ip: afterIp, block: warpEngine.blockKey(afterIp) };
  const changed = Boolean(before.block && after.block && before.block !== after.block);
  if (flags.json) {
    console.log(JSON.stringify({ ok: changed, backend: "cli", before, after }));
  } else if (changed) {
    writeOk(`new egress block: ${before.block} -> ${after.block}`);
  } else {
    writeWarn(`block unchanged: ${after.block || "unknown"}`);
  }
  process.exitCode = changed ? 0 : 1;
}

function cmdWarpRotate(rest) {
  const flags = parseWarpFlags(rest);
  const paths = getWarpPaths();
  const backend = warpEngine.resolveBackend({ paths });
  if (backend === "cli") {
    rotateCli(flags);
    return;
  }
  const result = warpEngine.rotateUntilNewBlock({
    paths,
    attempts: flags.attempts,
    reason: flags.reason,
    noRestart: flags.noRestart,
    port: WARP_TUNNEL_PORT,
  });
  if (flags.json) {
    console.log(JSON.stringify(result));
  } else if (result.ok && result.result === "baseline") {
    writeOk(`baseline block: ${result.after.block}`);
    writeInfo("run rotate again to move off this block");
  } else if (result.ok) {
    writeOk(`${result.before.block} -> ${result.after.block} (attempt ${result.attempts})`);
    if (!result.stable) writeWarn("samples disagreed, majority block used");
  } else if (result.reason === "locked") {
    const holder = result.holder && result.holder.pid ? ` (pid ${result.holder.pid})` : "";
    writeWarn("another rotation is running" + holder);
  } else {
    const rollback = result.rollback && result.rollback.restored ? "rollback restored" : "rollback FAILED";
    writeBad(
      `block unchanged after ${result.attempts} attempt(s): ${result.error || result.reason} (${rollback})`,
    );
  }
  process.exitCode = result.ok ? 0 : result.code || 1;
}

function cmdWarpEnsure() {
  const paths = getWarpPaths();
  const result = warpEngine.ensure({ paths, port: WARP_TUNNEL_PORT });
  if (!result.ok) {
    writeBad(`warp ensure failed: ${result.error || result.reason}`);
    process.exitCode = result.code || 1;
    return;
  }
  let cfg = getConfig();
  if (!cfg.proxy) {
    cfg.proxy = `socks5://127.0.0.1:${WARP_TUNNEL_PORT}`;
    cfg.ipMode = "warp";
    saveConfig(cfg);
  }
  if (!applyProxy(cfg)) {
    process.exitCode = 1;
    return;
  }
  writeOk(`warp ensure: ${result.result}, block ${result.health.block || "unknown"}`);
}

function cmdWarpStatus(rest) {
  const flags = parseWarpFlags(rest);
  const status = warpEngine.collectStatus({
    paths: getWarpPaths(),
    port: WARP_TUNNEL_PORT,
    config: getConfig(),
  });
  if (flags.json) {
    console.log(JSON.stringify(status));
    return;
  }
  writeStep("==> warp");
  writeInfo(`backend  : ${status.backend}`);
  writeInfo(`wgcf     : ${status.binaries.wgcf || "not found"}`);
  writeInfo(`wireproxy: ${status.binaries.wireproxy || "not found"}`);
  writeInfo(
    `tunnel   : ${status.tunnel.running ? `pid ${status.tunnel.pid}` : "stopped"} on ${status.tunnel.port}`,
  );
  writeInfo(`health   : ${status.tunnel.healthy ? "ok" : "down"}`);
  writeInfo(`block    : ${status.tunnel.block || "unknown"}`);
  writeInfo(`last     : ${status.state.lastResult || "never"} (${status.state.lastError || "no error"})`);
  writeInfo(`route    : ${status.config.proxy || "direct"} (${status.config.ipMode})`);
}

function cmdWarpDoctor() {
  const report = warpEngine.collectDoctor({
    paths: getWarpPaths(),
    port: WARP_TUNNEL_PORT,
  });
  for (const check of report.checks) {
    if (check.ok) writeOk(`${check.name}: ${check.detail}`);
    else if (check.severity === "warn") writeWarn(`${check.name}: ${check.detail}`);
    else writeBad(`${check.name}: ${check.detail}`);
  }
  process.exitCode = report.ok ? 0 : 1;
}

function cmdWarpBackend(rest) {
  const value = String(rest[0] || "").toLowerCase();
  if (!["wgcf", "cli", "auto"].includes(value)) {
    writeBad("usage: warp backend wgcf|cli|auto");
    process.exitCode = 2;
    return;
  }
  const paths = getWarpPaths();
  warpEngine.ensureDirs(paths);
  warpEngine.saveState(paths, { backend: value });
  writeOk(`backend set to ${value}`);
}

function cmdWarp(rest) {
  const sub = rest.length >= 1 ? String(rest[0]).toLowerCase() : "status";
  switch (sub) {
    case "on":
      cmdWarpOn();
      break;
    case "off":
      cmdWarpOff();
      break;
    case "rotate":
      cmdWarpRotate(rest.slice(1));
      break;
    case "ensure":
      cmdWarpEnsure();
      break;
    case "status":
      cmdWarpStatus(rest.slice(1));
      break;
    case "doctor":
      cmdWarpDoctor();
      break;
    case "backend":
      cmdWarpBackend(rest.slice(1));
      break;
    default:
      writeBad(`unknown warp command: ${sub}`);
      writeInfo("usage: warp on|off|rotate|ensure|status|doctor|backend");
      process.exitCode = 2;
      break;
  }
}
```

- [ ] **Step 4: Perbarui help**

Ganti baris help `warp on|off|rotate` dengan:

```js
writeInfo("warp on|off          start/stop the tunnel and route OpenCode through it");
writeInfo("warp rotate          move to a different quota block or fail honestly");
writeInfo("warp ensure          idempotent boot path: tunnel, bridge, service env");
writeInfo("warp status|doctor   backend, block, binaries, port, legacy service");
writeInfo("warp backend MODE    wgcf|cli|auto");
```

- [ ] **Step 5: Verifikasi**

```bash
node --check bin/opencode-unlimited
grep -n "installWarpAutostart\|removeWarpAutostart" bin/opencode-unlimited
node bin/opencode-unlimited help | grep -A1 "warp ensure"
TMP=$(mktemp -d)
XDG_CONFIG_HOME="$TMP/config" XDG_DATA_HOME="$TMP/data" \
  node bin/opencode-unlimited warp backend cli
XDG_CONFIG_HOME="$TMP/config" XDG_DATA_HOME="$TMP/data" \
  node bin/opencode-unlimited warp status
rm -rf "$TMP"
```

Expected: syntax valid; `installWarpAutostart` dipanggil di `cmdWarpOn` dan `removeWarpAutostart` di `cmdWarpOff`; help memuat `warp ensure`; `backend set to cli`; `warp status` mencetak `backend : cli`, `tunnel : stopped`, `block : unknown`, exit 0.

- [ ] **Step 6: Commit**

```bash
git add bin/opencode-unlimited
git commit -m "feat: make warp commands backend-aware"
```

---

### Task 8: Migrasi dari `~/.9router-warp`

**Files:**
- Modify: `lib/warp-engine.js`
- Modify: `scripts/test-warp.js`
- Test: `node scripts/test-warp.js`

**Interfaces:**
- Consumes: `defaultPaths`, `ensureDirs`, `runCommand`, `portOwner`, `readPid`, `isAlive`, `redact`, `validateAccount`, `register`, `generateProfile`, `buildTunnelConfig`, `startTunnel`, `stopTunnel`, `tunnelHealth`, `saveState`, `sleepSync`.
- Produces: `legacyWireproxyPids(options)`, `copyDirWithModes(source, target)`, `migrate(options)` dengan hasil `{ ok, code, result, reason, plan, backupDir, health }`.

- [ ] **Step 1: Tambahkan test migrasi**

Tambahkan sebelum `if (failed > 0)`:

```js
test("migrate: dry-run reports the plan without sudo or tunnel changes", () => {
  const tmp = tempPaths();
  const calls = { sudo: 0, start: 0 };
  const run = (cmd, args) => {
    if (cmd === "systemctl" && args[0] === "list-unit-files") {
      return { status: 0, stdout: "warp-rotator.service enabled\n", stderr: "", error: "" };
    }
    if (cmd === "systemctl" && args[0] === "is-active") {
      return { status: 0, stdout: "active\n", stderr: "", error: "" };
    }
    if (cmd === "pgrep") {
      return { status: 1, stdout: "", stderr: "", error: "" };
    }
    if (cmd === "sudo") {
      calls.sudo += 1;
      return { status: 0, stdout: "", stderr: "", error: "" };
    }
    return { status: 0, stdout: "", stderr: "", error: "" };
  };
  try {
    const result = engine.migrate({
      paths: tmp.paths,
      dryRun: true,
      platform: "linux",
      deps: {
        run,
        portOwner: () => ({ listening: false, pid: 0 }),
        startTunnel: () => {
          calls.start += 1;
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "dry-run");
    assert.equal(result.plan.active, true);
    assert.equal(calls.sudo, 0);
    assert.equal(calls.start, 0);
  } finally {
    tmp.cleanup();
  }
});

test("migrate: sudo failure stops before touching the tunnel", () => {
  const tmp = tempPaths();
  const calls = { start: 0 };
  fs.mkdirSync(path.join(tmp.paths.legacyDir, "configs"), { recursive: true });
  fs.writeFileSync(path.join(tmp.paths.legacyDir, "configs", "old.conf"), "secret\n");
  const run = (cmd, args) => {
    if (cmd === "systemctl" && args[0] === "list-unit-files") {
      return { status: 0, stdout: "warp-rotator.service enabled\n", stderr: "", error: "" };
    }
    if (cmd === "systemctl" && args[0] === "is-active") {
      return { status: 0, stdout: "active\n", stderr: "", error: "" };
    }
    if (cmd === "pgrep") {
      return { status: 1, stdout: "", stderr: "", error: "" };
    }
    if (cmd === "sudo") {
      return { status: 1, stdout: "", stderr: "sudo: a password is required", error: "" };
    }
    return { status: 0, stdout: "", stderr: "", error: "" };
  };
  try {
    const result = engine.migrate({
      paths: tmp.paths,
      platform: "linux",
      deps: {
        run,
        portOwner: () => ({ listening: false, pid: 0 }),
        startTunnel: () => {
          calls.start += 1;
        },
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 2);
    assert.equal(result.reason, "service-stop-failed");
    assert.equal(calls.start, 0);
    assert.equal(fs.statSync(result.backupDir).mode & 0o777, 0o700);
    assert.equal(
      fs.statSync(path.join(result.backupDir, "configs", "old.conf")).mode & 0o777,
      0o600,
    );
    assert.equal(fs.existsSync(path.join(tmp.paths.legacyDir, "configs", "old.conf")), true);
  } finally {
    tmp.cleanup();
  }
});

test("copyDirWithModes: creates 700 dirs and 600 files", () => {
  const tmp = tempPaths();
  try {
    const source = path.join(tmp.root, "source");
    const target = path.join(tmp.root, "target");
    fs.mkdirSync(path.join(source, "nested"), { recursive: true });
    fs.writeFileSync(path.join(source, "nested", "file.txt"), "x\n");
    fs.chmodSync(path.join(source, "nested", "file.txt"), 0o644);
    const count = engine.copyDirWithModes(source, target);
    assert.equal(count, 1);
    assert.equal(fs.statSync(target).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(target, "nested", "file.txt")).mode & 0o777, 0o600);
  } finally {
    tmp.cleanup();
  }
});
```

- [ ] **Step 2: Jalankan test, pastikan gagal**

```bash
node scripts/test-warp.js
```

Expected: FAIL pada `engine.migrate is not a function`.

- [ ] **Step 3: Implementasikan migrasi**

Sisipkan sebelum `module.exports`:

```js
function legacyWireproxyPids(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const run = options.run || runCommand;
  const res = run("pgrep", ["-af", "wireproxy"], { timeoutMs: 3000 });
  if (res.error || res.status !== 0) return [];
  const out = [];
  for (const line of String(res.stdout || "").split(/\r?\n/)) {
    const match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const cmd = match[2];
    if (cmd.includes(paths.warpDir)) continue;
    if (!cmd.includes(paths.legacyDir)) continue;
    out.push({ pid, cmd });
  }
  return out;
}

function copyDirWithModes(source, target) {
  if (!fs.existsSync(source)) return 0;
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  fs.chmodSync(target, 0o700);
  let count = 0;
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      count += copyDirWithModes(from, to);
      continue;
    }
    fs.copyFileSync(from, to);
    fs.chmodSync(to, 0o600);
    count += 1;
  }
  return count;
}

function migrate(options = {}) {
  const paths = options.paths || defaultPaths(options.env, options.home);
  const deps = {
    run: runCommand,
    portOwner,
    startTunnel,
    stopTunnel,
    tunnelHealth,
    sleep: sleepSync,
    ...(options.deps || {}),
  };
  const platform = options.platform || process.platform;
  if (platform !== "linux" && !options.force) {
    return {
      ok: false,
      code: 2,
      reason: "unsupported-platform",
      manual: "the wgcf engine is linux-only; use warp backend cli on this platform",
    };
  }
  const port = Number(options.port || DEFAULT_TUNNEL_PORT);
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")
    .replace("T", "-");
  const backupDir = path.join(paths.warpDir, `backup-${stamp}`);
  const unitRes = deps.run("systemctl", ["list-unit-files", "warp-rotator.service", "--no-pager"], {
    timeoutMs: 5000,
  });
  const unitExists = /warp-rotator\.service/.test(String(unitRes.stdout || ""));
  const activeRes = unitExists
    ? deps.run("systemctl", ["is-active", "warp-rotator"], { timeoutMs: 5000 })
    : { status: 3, stdout: "inactive\n", stderr: "", error: "" };
  const active = String(activeRes.stdout || "").trim() === "active";
  const legacyPids = legacyWireproxyPids({ paths, run: deps.run });
  const owner = deps.portOwner(port, { run: deps.run });
  const enginePid = readPid(paths);
  const portOk = !owner.listening || (enginePid > 0 && owner.pid === enginePid);
  const plan = {
    unitExists,
    active,
    legacyPids: legacyPids.map((item) => item.pid),
    port,
    owner,
    backupDir,
  };
  if (options.dryRun) return { ok: true, result: "dry-run", plan };
  if (!portOk) {
    return {
      ok: false,
      code: 2,
      reason: "port-busy",
      manual: `ss -ltnp 'sport = :${port}'`,
      plan,
    };
  }

  ensureDirs(paths);
  let copied = 0;
  copied += copyDirWithModes(path.join(paths.legacyDir, "configs"), path.join(backupDir, "configs"));
  copied += copyDirWithModes(
    path.join(paths.legacyDir, "accounts"),
    path.join(backupDir, "accounts"),
  );
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);

  if (unitExists && active) {
    const stop = deps.run("sudo", ["-n", "systemctl", "disable", "--now", "warp-rotator"], {
      timeoutMs: 60000,
    });
    if (stop.error || stop.status !== 0) {
      return {
        ok: false,
        code: 2,
        reason: "service-stop-failed",
        error: redact(stop.stderr || stop.error).trim(),
        manual: "sudo systemctl disable --now warp-rotator",
        backupDir,
      };
    }
    const verify = deps.run("systemctl", ["is-active", "warp-rotator"], { timeoutMs: 5000 });
    if (String(verify.stdout || "").trim() === "active") {
      return {
        ok: false,
        code: 2,
        reason: "service-still-active",
        manual: "sudo systemctl disable --now warp-rotator",
        backupDir,
      };
    }
  }

  for (const item of legacyPids) {
    try {
      process.kill(item.pid, "SIGTERM");
    } catch {}
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && legacyPids.some((item) => isAlive(item.pid))) deps.sleep(200);
  for (const item of legacyPids) {
    if (!isAlive(item.pid)) continue;
    try {
      process.kill(item.pid, "SIGKILL");
    } catch {}
  }

  fs.mkdirSync(paths.binDir, { recursive: true, mode: 0o700 });
  for (const name of ["wgcf", "wireproxy"]) {
    const source =
      (options.binaries && options.binaries[name]) || path.join(paths.legacyDir, "bin", name);
    if (!fs.existsSync(source)) continue;
    const target = path.join(paths.binDir, name);
    fs.copyFileSync(source, target);
    fs.chmodSync(target, 0o700);
  }

  let profileText = "";
  const validated = validateAccount({ ...options, paths, port: port + 1 });
  if (validated.ok) {
    profileText = validated.profileText;
  } else {
    register({ ...options, paths });
    const generated = generateProfile({ ...options, paths });
    profileText = generated.profileText;
  }

  const tunnelText = buildTunnelConfig(profileText, { port });
  fs.writeFileSync(paths.tunnelFile, tunnelText, { mode: 0o600 });
  fs.chmodSync(paths.tunnelFile, 0o600);
  deps.stopTunnel({ ...options, paths, port });
  deps.startTunnel(paths.tunnelFile, { ...options, paths, port });
  const health = deps.tunnelHealth({ ...options, paths, port });
  if (!health.ok) {
    return {
      ok: false,
      code: 1,
      reason: "unhealthy",
      error: health.error,
      backupDir,
    };
  }
  saveState(paths, {
    backend: "wgcf",
    lastIp: health.ip,
    lastBlock: health.block,
    lastResult: "migrated",
    lastError: "",
  });
  return {
    ok: true,
    result: "migrated",
    backupDir,
    copied,
    health,
    tunnelFile: paths.tunnelFile,
    port,
  };
}
```

- [ ] **Step 4: Pasang `warp migrate` di CLI**

Tambahkan fungsi berikut tepat sebelum `function cmdWarp(rest) {` di `bin/opencode-unlimited`:

```js
function cmdWarpMigrate(rest) {
  const flags = parseWarpFlags(rest);
  const paths = getWarpPaths();
  const result = warpEngine.migrate({
    paths,
    dryRun: flags.dryRun,
    port: WARP_TUNNEL_PORT,
  });
  if (flags.json) {
    console.log(JSON.stringify(result));
  } else if (flags.dryRun && result.ok) {
    writeStep("==> migrate dry-run");
    const unit = result.plan.unitExists
      ? result.plan.active
        ? "warp-rotator active"
        : "warp-rotator inactive"
      : "not installed";
    writeInfo(`unit       : ${unit}`);
    writeInfo(`legacy pids: ${result.plan.legacyPids.join(", ") || "none"}`);
    writeInfo(`backup to  : ${result.plan.backupDir}`);
    writeInfo(`port       : ${result.plan.port}`);
  } else if (!result.ok) {
    writeBad(`migrate aborted: ${result.reason}${result.error ? " (" + result.error + ")" : ""}`);
    if (result.manual) writeInfo(result.manual);
  } else {
    const cfg = getConfig();
    cfg.proxy = `socks5://127.0.0.1:${WARP_TUNNEL_PORT}`;
    cfg.ipMode = "warp";
    saveConfig(cfg);
    if (!applyProxy(cfg)) {
      process.exitCode = 1;
      return;
    }
    restartService();
    installWarpAutostart();
    writeOk(`migrated, backup at ${result.backupDir}`);
  }
  process.exitCode = result.ok ? 0 : result.code || 1;
}
```

Tambahkan case setelah `case "doctor"`:

```js
    case "migrate":
      cmdWarpMigrate(rest.slice(1));
      break;
```

Tambahkan baris help setelah `warp status|doctor`:

```js
writeInfo("warp migrate         migrate from ~/.9router-warp (linux)");
```

- [ ] **Step 5: Perbarui `module.exports`**

Tambahkan ke blok export:

```js
  legacyWireproxyPids,
  copyDirWithModes,
  migrate,
```

- [ ] **Step 6: Jalankan test**

```bash
node scripts/test-warp.js
node --check bin/opencode-unlimited
```

Expected: `47 passed`; syntax CLI valid.

- [ ] **Step 7: Commit**

```bash
git add lib/warp-engine.js scripts/test-warp.js bin/opencode-unlimited
git commit -m "feat: add safe migration from the legacy warp setup"
```

### Task 9: Watcher memakai engine baru

**Files:**
- Modify: `lib/watcher.js`
- Modify: `scripts/test-warp.js`
- Test: `node --check lib/watcher.js`, `node scripts/test-warp.js`

**Interfaces:**
- Consumes: CLI `warp ensure`, `warp rotate --json --reason free-limit --no-restart`, `clear`, `opencode service restart`.
- Produces: `parseRotation(text)`, `runEnsure()`, cooldown 5 menit saat rotasi gagal, `FAIL_COOLDOWN_MS`.

- [ ] **Step 1: Perbarui state watcher**

Ganti fungsi `loadState` dan `saveState` agar menyimpan `cooldownUntil`:

```js
function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"))
    return {
      file: String(raw.file || ""),
      offset: Math.max(0, Number(raw.offset || 0)),
      lastActionAt: Number(raw.lastActionAt || 0),
      cooldownUntil: Number(raw.cooldownUntil || 0),
    }
  } catch {
    return { file: "", offset: 0, lastActionAt: 0, cooldownUntil: 0 }
  }
}
```

`saveState` tidak berubah; ia sudah menulis seluruh objek state.

- [ ] **Step 2: Ganti `runRotation`**

Ganti seluruh fungsi `runRotation(state)` dengan:

```js
const FAIL_COOLDOWN_MS = 5 * 60 * 1000

function parseRotation(text) {
  const lines = String(text || "").trim().split(/\r?\n/).reverse()
  for (const line of lines) {
    try {
      const value = JSON.parse(line)
      if (value && typeof value === "object" && "ok" in value) return value
    } catch {}
  }
  return null
}

function runEnsure() {
  const cli = mainCli()
  const res = spawnSync(cli, ["warp", "ensure"], { encoding: "utf8", timeout: 120000 })
  logLine("warp ensure exit " + (res.status ?? "n/a"))
}

function runRotation(state) {
  const cli = mainCli()
  const now = Date.now()
  logLine("limit detected, rotating")

  const rot = spawnSync(
    cli,
    ["warp", "rotate", "--json", "--reason", "free-limit", "--no-restart"],
    { encoding: "utf8", timeout: 610000 },
  )
  const parsed = parseRotation(rot.stdout || "")
  const summary = parsed
    ? `${parsed.before && parsed.before.block} -> ${parsed.after && parsed.after.block}`
    : "no json"
  logLine("warp rotate exit " + (rot.status ?? "n/a") + " " + summary)

  if (!parsed || !parsed.ok) {
    state.lastActionAt = now
    state.cooldownUntil = now + FAIL_COOLDOWN_MS
    saveState(state)
    logLine("rotation failed, cooldown until " + new Date(state.cooldownUntil).toISOString())
    return false
  }

  state.cooldownUntil = 0
  const clear = spawnSync(cli, ["clear"], { encoding: "utf8", timeout: 30000 })
  if (clear.status === 0) {
    logLine("stuck limit rows cleared")
  } else {
    logLine("clear failed (exit " + (clear.status ?? "n/a") + "), will retry next cycle")
  }

  const oc = resolveOpenCode()
  if (oc) {
    const rr = spawnSync(oc, ["service", "restart"], { encoding: "utf8", timeout: 30000 })
    logLine("service restart exit " + (rr.status ?? "n/a"))
  }

  state.lastActionAt = now
  saveState(state)
  return true
}
```

- [ ] **Step 3: Tambahkan cek cooldown di `tick`**

Sisipkan tepat setelah `const now = Date.now()` di dalam `tick`, sebelum cek `COOLDOWN_MS`:

```js
  if (now < state.cooldownUntil) {
    logLine("rotation cooldown active, ignoring: " + limitLine.slice(0, 120))
    saveState(state)
    return
  }
```

- [ ] **Step 4: Panggil `runEnsure` saat watcher start**

Di `main`, tepat sebelum `const timer = setInterval(...)`:

```js
  runEnsure()
```

- [ ] **Step 5: Ekspor helper untuk test**

Ganti baris export terakhir menjadi:

```js
module.exports = { main, tick, latestLog, LIMIT_PATTERNS, parseRotation, runRotation, FAIL_COOLDOWN_MS }
```

- [ ] **Step 6: Tambahkan test `parseRotation`**

Di `scripts/test-warp.js`, tambahkan require:

```js
const watcher = require("../lib/watcher");
```

Lalu tambahkan sebelum `if (failed > 0)`:

```js
test("watcher: parseRotation reads the last JSON line", () => {
  assert.deepEqual(watcher.parseRotation('noise\n{"ok":true,"attempts":2}\n'), {
    ok: true,
    attempts: 2,
  });
  assert.equal(watcher.parseRotation("no json"), null);
});
```

- [ ] **Step 7: Jalankan test**

```bash
node --check lib/watcher.js
node scripts/test-warp.js
```

Expected: syntax valid; `51 passed`.

- [ ] **Step 8: Commit**

```bash
git add lib/watcher.js scripts/test-warp.js
git commit -m "feat: rotate through the warp engine from the watcher"
```

---

### Task 10: Installer, CI, dan README

**Files:**
- Modify: `install.sh`
- Modify: `.github/workflows/ci.yml`
- Modify: `README.md`
- Test: `bash -n install.sh`, `node scripts/test-warp.js`

- [ ] **Step 1: Salin binary WARP secara opsional di `install.sh`**

Sisipkan tepat setelah blok "Check node":

```bash
# Optional: reuse wgcf and wireproxy from an existing 9router setup.
WARP_BIN_SRC="$USER_HOME/.9router-warp/bin"
WARP_BIN_DST="${XDG_DATA_HOME:-$USER_HOME/.local/share}/opencode-unlimited/warp/bin"
if [ -d "$WARP_BIN_SRC" ]; then
  mkdir -p "$WARP_BIN_DST"
  chmod 700 "$WARP_BIN_DST"
  for name in wgcf wireproxy; do
    if [ -f "$WARP_BIN_SRC/$name" ]; then
      cp -f "$WARP_BIN_SRC/$name" "$WARP_BIN_DST/$name"
      chmod 700 "$WARP_BIN_DST/$name"
      ok "warp binary copied: $name"
    fi
  done
else
  info "no ~/.9router-warp/bin, the warp engine will search PATH"
fi
```

- [ ] **Step 2: Jalankan test engine di CI POSIX**

Tambahkan setelah langkah `bash syntax` di job `check-posix`:

```yaml
      - name: warp engine tests
        run: node scripts/test-warp.js
```

- [ ] **Step 3: Perbarui tabel perintah README**

Ganti baris:

```md
| `opencode-unlimited warp on\|off\|rotate` | Optional Cloudflare WARP path |
```

dengan:

```md
| `opencode-unlimited warp on` | Start the WARP tunnel and route OpenCode through it |
| `opencode-unlimited warp off` | Stop the tunnel and go back to direct egress |
| `opencode-unlimited warp rotate` | Move to a different quota block or fail honestly |
| `opencode-unlimited warp ensure` | Idempotent boot path: tunnel, bridge, service env |
| `opencode-unlimited warp status` | Backend, binaries, tunnel PID, block, last result |
| `opencode-unlimited warp doctor` | Binaries, port, stale PID, legacy service, permissions |
| `opencode-unlimited warp migrate` | Migrate from `~/.9router-warp` (Linux) |
| `opencode-unlimited warp backend wgcf\|cli\|auto` | Pick the rotation backend |
```

- [ ] **Step 4: Tambahkan bagian WARP engine ke README**

Sisipkan setelah tabel Commands, sebelum bagian "Inside the chat":

````md
### WARP engine (wgcf + wireproxy)

The `wgcf` backend registers a fresh WARP account for every attempt and swaps a local `wireproxy` tunnel on port `51888`. Success means the quota block changed (`/32` IPv4, `/64` IPv6), not just the IP string.

Requirements:

- Linux, with `wgcf` and `wireproxy` in `PATH`, `~/.local/share/opencode-unlimited/warp/bin`, or `~/.9router-warp/bin`.
- `sudo` for `warp migrate` only, to disable the old `warp-rotator` service.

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
````

- [ ] **Step 5: Verifikasi**

```bash
bash -n install.sh
node scripts/test-warp.js
git diff --check
```

Expected: tidak ada error sintaks; `51 passed`; tidak ada whitespace error.

- [ ] **Step 6: Commit**

```bash
git add install.sh .github/workflows/ci.yml README.md
git commit -m "docs: document the warp engine and run its tests in CI"
```

---

### Task 11: Acceptance manual di mesin operator

**Files:**
- No source changes expected.
- Test: perintah acceptance di bawah.

**Interfaces:**
- Consumes: semua task sebelumnya.
- Produces: bukti bahwa rotasi, migrasi, watcher, ensure, off/on, failure drill, dan permission sesuai spec.

- [x] **Step 1: Deploy salinan workspace ke salinan live**

```bash
cd /home/sofyan/Documents/project/hermes-uncensored/OpenCode-Unlimited
cp lib/warp-engine.js lib/watcher.js /home/sofyan/OpenCode-Unlimited/lib/
cp scripts/test-warp.js /home/sofyan/OpenCode-Unlimited/scripts/
cp bin/opencode-unlimited /home/sofyan/OpenCode-Unlimited/bin/
cd /home/sofyan/OpenCode-Unlimited
node --check bin/opencode-unlimited
node --check lib/watcher.js
node --check lib/warp-engine.js
```

Expected: semua syntax valid.

- [ ] **Step 2: Migrasi** (live: operator-manual setelah `sudo systemctl disable --now warp-rotator`; sandbox: lulus)

```bash
opencode-unlimited warp migrate --dry-run
opencode-unlimited warp migrate
systemctl is-active warp-rotator
opencode-unlimited warp status
```

Expected: dry-run mencetak rencana tanpa sudo; migrate sukses dengan backup; `systemctl` mencetak `inactive`; status menunjukkan backend `wgcf`, tunnel hidup di `51888`, dan blok terbaca.

- [x] **Step 3: Rotasi tiga kali**

```bash
opencode-unlimited warp rotate
opencode-unlimited warp rotate
opencode-unlimited warp rotate
```

Expected: setiap run exit 0 hanya bila blok berubah; bila pool lengket dan percobaan habis, exit 1 dengan pesan `block unchanged after N attempt(s)` dan rollback `restored`.

- [x] **Step 4: Watcher**

```bash
opencode-unlimited watch start
opencode-unlimited watch status
tail -f ~/.config/opencode/unlimited-watch.log
```

Picu baris limit di log OpenCode, lalu expected: rotasi dalam ~10 detik, `warp rotate exit 0`, `stuck limit rows cleared`, `service restart exit 0`. Bila rotasi gagal, log memuat `rotation failed, cooldown until ...` dan tidak ada clear/restart.

- [x] **Step 5: Ensure, off, dan on**

```bash
opencode-unlimited warp off
opencode-unlimited warp on
pkill -f "lib/proxy-bridge.js" || true
opencode-unlimited warp ensure
opencode-unlimited warp status
```

Expected: `warp off` kembali ke egress langsung; `warp on` memulihkan tunnel dan bridge; `warp ensure` menghidupkan kembali tunnel yang mati tanpa registrasi ulang.

- [x] **Step 6: Failure drill**

```bash
OPENCODE_UNLIMITED_WGCF=/bin/false opencode-unlimited warp rotate --attempts 2
echo "exit=$?"
opencode-unlimited warp status
```

Expected: exit 1, pesan jujur, dan tunnel lama tetap hidup (status `health: ok`).

- [x] **Step 7: Kebocoran secret dan permission**

```bash
grep -ri "private" ~/.config/opencode/unlimited-warp.log ~/.config/opencode/unlimited-warp.json || true
stat -c '%a %n' ~/.config/opencode/unlimited-warp.json ~/.local/share/opencode-unlimited/warp ~/.local/share/opencode-unlimited/warp/wgcf-account.toml
```

Expected: grep kosong; state `600`, direktori `700`, akun `600`.

- [ ] **Step 8: Rollback terdokumentasi** (operator-manual; lihat acceptance doc)

```bash
opencode-unlimited warp off
sudo systemctl enable --now warp-rotator
opencode-unlimited proxy set socks5://127.0.0.1:51001
crontab -l | grep "warp ensure" || true
```

Expected: service lama hidup lagi, rute kembali ke port `51001`, dan tidak ada baris `warp ensure` tersisa.

- [x] **Step 9: Catat hasil**

Simpan output acceptance di `docs/superpowers/plans/2026-12-01-warp-engine-acceptance.md` (satu blok per langkah, sertakan exit code dan blok sebelum/sesudah). Commit:

```bash
git add docs/superpowers/plans/2026-12-01-warp-engine-acceptance.md
git commit -m "docs: record warp engine acceptance results"
```

