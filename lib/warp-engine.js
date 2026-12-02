"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const net = require("node:net");
const { blockKey, record } = require("./egress");

const DEFAULT_TUNNEL_PORT = 51888;
const ACCOUNT_NAME = "wgcf-account.toml";
const PROFILE_NAME = "wgcf-profile.conf";
const TUNNEL_NAME = "wireproxy.conf";
const TRACE_URL = "https://cloudflare.com/cdn-cgi/trace";
const DEFAULT_ATTEMPTS = 8;
const MAX_ATTEMPTS = 20;
const TOTAL_BUDGET_MS = 10 * 60 * 1000;
const HEALTH_TIMEOUT_MS = 20 * 1000;
const SAMPLE_COUNT = 3;
const SAMPLE_GAP_MS = 1000;
const LOCK_STALE_MS = 15 * 60 * 1000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;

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
    if (env[envKey]) {
      const override = path.resolve(env[envKey]);
      if (fs.existsSync(override)) return override;
    }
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

function sleepSync(ms) {
  if (!(ms > 0)) return;
  const shared = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(shared), 0, 0, ms);
}

function isAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== "EPERM") return false;
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close >= 0 && stat.slice(close + 2, close + 3) === "Z") return false;
  } catch {}
  return true;
}

function redact(text) {
  return String(text ?? "")
    .replace(/(private_key|access_token)\s*[=:]\s*\S+/gi, "$1=<redacted>")
    .replace(/(PrivateKey)\s*=\s*\S+/g, "$1=<redacted>")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1<redacted>");
}

function log(paths, message, options = {}) {
  const rawNow = options.now;
  const now =
    typeof rawNow === "function" ? rawNow() : Number.isFinite(rawNow) ? rawNow : Date.now();
  const line = `${new Date(now).toISOString()} ${redact(message)}`;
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
  const readHolder = () => {
    try {
      return JSON.parse(fs.readFileSync(paths.lockFile, "utf8"));
    } catch {
      return null;
    }
  };
  const owns = (holder) =>
    Boolean(holder) && holder.pid === process.pid && Number(holder.at) === now;
  const create = () => {
    const fd = fs.openSync(paths.lockFile, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now }) + "\n");
    } finally {
      fs.closeSync(fd);
    }
  };
  const release = () => {
    if (!owns(readHolder())) return;
    try {
      fs.unlinkSync(paths.lockFile);
    } catch {}
  };
  const claim = () => {
    create();
    const holder = readHolder();
    if (!owns(holder)) return { ok: false, code: 3, holder };
    return { ok: true, release };
  };
  try {
    return claim();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const holder = readHolder();
  const stale = !holder || !holder.pid || !isAlive(holder.pid) || now - Number(holder.at || 0) > staleMs;
  if (!stale) return { ok: false, code: 3, holder };
  try {
    fs.unlinkSync(paths.lockFile);
  } catch {}
  try {
    return claim();
  } catch {
    return { ok: false, code: 3, holder: readHolder() };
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
  if ((res.status !== 0 || res.error) && /429|too many requests|rate.?limit/i.test(text)) {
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
  const deps = { startTunnel, stopTunnel, ...(options.deps || {}) };
  const accountFile = options.accountFile || paths.accountFile;
  if (!fs.existsSync(accountFile)) return { ok: false, reason: "account missing" };
  const text = fs.readFileSync(accountFile, "utf8");
  if (!/private_key\s*=/.test(text) || !/access_token\s*=/.test(text)) {
    return { ok: false, reason: "account missing private_key or access_token" };
  }
  const port = Number(options.port || 51889);
  fs.mkdirSync(paths.candidateDir, { recursive: true, mode: 0o700 });
  const configFile = path.join(paths.candidateDir, "validate.conf");
  const profileFile = path.join(paths.candidateDir, "profile.conf");
  const tempPaths = { ...paths, pidFile: path.join(paths.candidateDir, "validate.pid") };
  const stop = () => deps.stopTunnel({ ...options, paths: tempPaths, port, pid: 0 });
  try {
    stop();
    const generated = generateProfile({ ...options, paths, accountFile, profileFile });
    fs.writeFileSync(configFile, buildTunnelConfig(generated.profileText, { port }), { mode: 0o600 });
    deps.startTunnel(configFile, {
      ...options,
      paths: tempPaths,
      port,
      proxyUrl: `socks5://127.0.0.1:${port}`,
    });
    stop();
    return { ok: true, profileText: generated.profileText };
  } catch (error) {
    try { stop(); } catch {}
    return { ok: false, reason: error.message };
  } finally {
    try { fs.unlinkSync(configFile); } catch {}
    try { fs.unlinkSync(profileFile); } catch {}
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
  let child;
  try {
    child = (options.spawn || childProcess.spawn)(binaries.wireproxy, ["--config", configFile], {
      detached: true,
      stdio: ["ignore", outFd, outFd],
      cwd: paths.warpDir,
    });
  } catch (error) {
    fs.closeSync(outFd);
    throw error;
  }
  let spawnError = null;
  if (child && typeof child.on === "function") {
    child.on("error", (error) => {
      spawnError = error;
    });
  }
  if (!child || !child.pid) {
    fs.closeSync(outFd);
    throw new Error(`failed to spawn wireproxy${spawnError ? `: ${spawnError.message}` : ""}`);
  }
  fs.closeSync(outFd);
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
  if (!isAlive(pid)) {
    if (readPid(paths) === pid) {
      try { fs.unlinkSync(paths.pidFile); } catch {}
    }
    return { stopped: false, already: true };
  }
  const cmdline = (options.readCmdline || readCmdline)(pid);
  if (!cmdline || !cmdline.includes(paths.warpDir)) {
    log(paths, `refusing to stop unverified pid ${pid}`);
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
    (options.sleep || sleepSync)(100);
    if (isAlive(pid)) {
      log(paths, `tunnel still alive after SIGKILL (pid ${pid})`);
      return { stopped: false, alive: true };
    }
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

// A WARP reconnect can land the tunnel on a different egress block than the one
// recorded before the failure. Resampling after a rollback keeps the state file
// honest, so the next rotation compares against the block actually in use.
function recordRotationFailure(paths, deps, options, proxyUrl, rollback, detail) {
  const patch = {
    lastResult: "failed",
    lastError: detail.error,
    attempts: detail.attempts,
  };
  if (rollback && rollback.restored) {
    try {
      const live = deps.sampleBlock(proxyUrl, { ...options, count: 1, sleep: deps.sleep });
      if (live && live.block) {
        patch.lastIp = live.ip;
        patch.lastBlock = live.block;
      }
    } catch {}
  }
  try {
    saveState(paths, patch);
  } catch {}
  return patch;
}

function registerWithRetry(deps, paths, attempt, options) {
  const waits = [30000, 60000, 120000];
  const accountFile = path.join(paths.candidateDir, ACCOUNT_NAME);
  for (let index = 0; index <= waits.length; index += 1) {
    // wgcf refuses to register when the target config already exists, and a
    // failed attempt can leave a partial file behind. Always start clean.
    try { fs.unlinkSync(accountFile); } catch {}
    try {
      return deps.register({
        ...options,
        paths,
        accountFile,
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
  const rawAttempts = options.attempts;
  const requestedAttempts =
    rawAttempts === undefined || rawAttempts === null || rawAttempts === "" ? NaN : Number(rawAttempts);
  const maxAttempts = Number.isFinite(requestedAttempts)
    ? Math.min(MAX_ATTEMPTS, Math.max(1, Math.trunc(requestedAttempts)))
    : DEFAULT_ATTEMPTS;
  const budgetMs = Number(options.budgetMs || TOTAL_BUDGET_MS);
  const startedAt = Date.now();
  ensureDirs(paths);
  const lock = acquireLock(paths);
  if (!lock.ok) return { ok: false, code: 3, reason: "locked", holder: lock.holder };
  let before = null;
  let attemptsDone = 0;
  let lastError = "";
  let snapshotTaken = false;
  try {
    const state = loadState(paths);
    before = deps.sampleBlock(proxyUrl, { ...options, sleep: deps.sleep });
    const stateBlock = normalizeBlock(state.lastBlock);
    // Prefer the block the live tunnel reports: a restored rollback can sit on a
    // different block than the one recorded before the failure. Fall back to the
    // state file only when the tunnel cannot be read.
    const baselineBlock = stateBlock ? normalizeBlock(before.block) || stateBlock : "";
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
    snapshotTaken = true;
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
          recordRotationFailure(paths, deps, options, proxyUrl, rollback, {
            attempts: attempt,
            error: error.message,
          });
          log(paths, `rotate aborted: ${error.message}`);
          return { ok: false, code: 1, reason: "rate-limit", before, attempts: attempt, stable: false, error: error.message, rollback };
        }
        lastError = error.message;
        log(paths, `attempt ${attempt}: register failed: ${error.message}`);
        if (attempt < maxAttempts) deps.sleep(backoff(attempt));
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
        if (attempt < maxAttempts) deps.sleep(backoff(attempt));
        continue;
      }
      deps.stopTunnel({ ...options, paths });
      try {
        deps.startTunnel(path.join(paths.candidateDir, TUNNEL_NAME), { ...options, paths, port, proxyUrl });
      } catch (error) {
        lastError = error.message;
        log(paths, `attempt ${attempt}: tunnel failed: ${error.message}`);
        deps.stopTunnel({ ...options, paths });
        if (attempt < maxAttempts) deps.sleep(backoff(attempt));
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
        try { deps.record({ ip: after.ip, status: 200 }); } catch (error) { log(paths, `record failed: ${error.message}`); }
        if (options.reason === "free-limit" && before.ip) {
          try { deps.record({ ip: before.ip, status: 429, note: "free-limit" }); } catch (error) { log(paths, `record failed: ${error.message}`); }
        }
        if (!options.noRestart) {
          try { deps.restartService(); } catch (error) { log(paths, `service restart failed: ${error.message}`); }
        }
        try { archiveAttempt(paths, attempt); } catch (error) { log(paths, `archive failed: ${error.message}`); }
        log(paths, `rotated ${baselineBlock} -> ${after.block} in ${attempt} attempt(s)`);
        return { ok: true, code: 0, result: "changed", before, after, attempts: attempt, stable: after.stable };
      }
      lastError = after.block ? `block unchanged: ${after.block}` : "candidate tunnel unreadable";
      deps.stopTunnel({ ...options, paths });
      try { archiveAttempt(paths, attempt); } catch (error) { log(paths, `archive failed: ${error.message}`); }
      log(paths, `attempt ${attempt}: ${lastError}`);
      if (attempt < maxAttempts) deps.sleep(backoff(attempt));
    }
    const rollback = restore(paths, deps, options);
    recordRotationFailure(paths, deps, options, proxyUrl, rollback, {
      attempts: attemptsDone,
      error: lastError || "attempts exhausted",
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
  } catch (error) {
    let rollback = { restored: false, reason: "not attempted" };
    // Only restore when this run actually took a snapshot. An error before the
    // snapshot (for example a sampler throw) happened while the old tunnel was
    // still untouched; restoring a stale rollback dir from an earlier run would
    // overwrite the config that is currently serving traffic.
    if (snapshotTaken) {
      try {
        deps.stopTunnel({ ...options, paths });
      } catch {}
      try {
        rollback = restore(paths, deps, options);
      } catch (restoreError) {
        rollback = { restored: false, reason: restoreError.message };
      }
    }
    recordRotationFailure(paths, deps, options, proxyUrl, rollback, {
      attempts: attemptsDone,
      error: error.message,
    });
    log(paths, `rotate failed: ${error.message}`);
    return {
      ok: false,
      code: 1,
      reason: "error",
      before,
      attempts: attemptsDone,
      stable: false,
      error: error.message,
      rollback,
    };
  } finally {
    lock.release();
  }
}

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
    if (res.error) {
      return { listening: false, pids: [], pid: 0, source: "unavailable", error: res.error };
    }
    if (res.status !== 0) {
      return { listening: false, pids: [], pid: 0, source: "unavailable", error: `ss exit ${res.status}` };
    }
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
    return { ok: true, code: 0, result: "already-up", health: first, port, proxyUrl };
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
  let lastError = first.error || "tunnel unhealthy";
  for (let index = 0; index < 3; index += 1) {
    deps.stopTunnel({ ...options, paths, port });
    try {
      deps.startTunnel(paths.tunnelFile, { ...options, paths, port, proxyUrl });
      const health = deps.tunnelHealth({ ...options, paths, port, proxyUrl });
      if (health.ok) {
        saveState(paths, { lastIp: health.ip, lastBlock: health.block });
        return { ok: true, code: 0, result: "started", health, port, proxyUrl };
      }
      lastError = health.error || "tunnel unhealthy";
    } catch (error) {
      lastError = error.message;
    }
    if (index < 2) deps.sleep(1000);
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
  if (owner.source === "unavailable") {
    add("port", false, `port probe unavailable: ${owner.error || "ss failed"}`, "warn");
  } else {
    const portOk = !owner.listening || (pid > 0 && owner.pid === pid);
    add(
      "port",
      portOk,
      owner.listening
        ? `${port} listening (pid ${owner.pid || "unknown"})`
        : `${port} free`,
    );
  }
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
    const argv0 = cmd.split(/\s+/)[0] || "";
    if (path.basename(argv0) !== "wireproxy") continue;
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
    if (!entry.isFile()) continue;
    fs.copyFileSync(from, to);
    fs.chmodSync(to, 0o600);
    count += 1;
  }
  return count;
}

function migrateFailure(paths, deps, merged, state, fields = {}) {
  if (!fields.skipStop) {
    try {
      deps.stopTunnel({ ...merged, paths, port: state.port });
    } catch {}
  }
  let rollback = { restored: false, error: "not attempted" };
  if (!fields.skipRestore) {
    try {
      const outcome = restore(paths, deps, merged) || {};
      rollback = {
        restored: Boolean(outcome.restored),
        error: redact(outcome.error || outcome.reason || ""),
      };
    } catch (error) {
      rollback = { restored: false, error: redact(error.message) };
    }
  }
  let legacyRestored = false;
  if (state.legacyDisabled) {
    try {
      const res = deps.run("sudo", ["-n", "systemctl", "enable", "--now", "warp-rotator"], {
        timeoutMs: 60000,
      });
      legacyRestored = !res.error && res.status === 0;
    } catch {}
  }
  const result = {
    ok: false,
    code: fields.code || 1,
    reason: fields.reason || "migrate-failed",
    error: fields.error ? redact(fields.error).trim() : "",
    manual: fields.manual || "sudo systemctl enable --now warp-rotator",
    rollback,
    legacyRestored,
  };
  if (state.backupCreated) result.backupDir = state.backupDir;
  return result;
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
  let backupDir = path.join(paths.warpDir, `backup-${stamp}`);
  for (let suffix = 2; fs.existsSync(backupDir); suffix += 1) {
    backupDir = path.join(paths.warpDir, `backup-${stamp}-${suffix}`);
  }
  const probeErrors = [];
  const unitRes = deps.run("systemctl", ["list-unit-files", "warp-rotator.service", "--no-pager"], {
    timeoutMs: 5000,
  });
  if (unitRes.error) probeErrors.push(redact(unitRes.error).trim());
  else if (unitRes.status !== 0 && String(unitRes.stderr || "").trim()) {
    probeErrors.push(redact(unitRes.stderr).trim());
  }
  const unitExists = /warp-rotator\.service/.test(String(unitRes.stdout || ""));
  let active = false;
  let enabled = false;
  if (unitExists) {
    const activeRes = deps.run("systemctl", ["is-active", "warp-rotator"], { timeoutMs: 5000 });
    if (activeRes.error) probeErrors.push(redact(activeRes.error).trim());
    active = String(activeRes.stdout || "").trim() === "active";
    const enabledRes = deps.run("systemctl", ["is-enabled", "warp-rotator"], { timeoutMs: 5000 });
    if (enabledRes.error) probeErrors.push(redact(enabledRes.error).trim());
    const enabledState = String(enabledRes.stdout || "").trim();
    enabled = enabledState === "enabled" || enabledState === "enabled-runtime";
  }
  const legacyPids = legacyWireproxyPids({ paths, run: deps.run });
  const owner = deps.portOwner(port, { run: deps.run });
  const enginePid = readPid(paths);
  const portOk =
    !owner.listening ||
    (enginePid > 0 && owner.pid === enginePid) ||
    legacyPids.some((item) => item.pid === owner.pid);
  const plan = {
    unitExists,
    active,
    enabled,
    unitError: probeErrors.join("; "),
    legacyPids: legacyPids.map((item) => item.pid),
    port,
    owner,
    portOk,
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
  const merged = { ...options, paths, run: deps.run, deps };
  const state = { port, backupDir, backupCreated: false, legacyDisabled: false };
  const legacySources = [
    path.join(paths.legacyDir, "configs"),
    path.join(paths.legacyDir, "accounts"),
  ];
  let copied = 0;
  if (legacySources.some((dir) => fs.existsSync(dir))) {
    copied += copyDirWithModes(legacySources[0], path.join(backupDir, "configs"));
    copied += copyDirWithModes(legacySources[1], path.join(backupDir, "accounts"));
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(backupDir, 0o700);
    state.backupCreated = true;
  }
  if (copied === 0 && !unitExists && legacyPids.length === 0) {
    if (state.backupCreated) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch {}
    }
    return { ok: false, code: 2, reason: "nothing-to-migrate", manual: "warp on" };
  }

  try {
    snapshot(paths);

    if (unitExists && (active || enabled)) {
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
          ...(state.backupCreated ? { backupDir } : {}),
        };
      }
      state.legacyDisabled = true;
      const verify = deps.run("systemctl", ["is-active", "warp-rotator"], { timeoutMs: 5000 });
      const verifyState = String(verify.stdout || "").trim();
      if (verify.error || verifyState === "active" || verifyState === "") {
        return migrateFailure(paths, deps, merged, state, {
          code: 2,
          reason: "service-still-active",
          error: verify.error || `is-active reported "${verifyState || "empty"}"`,
          manual: "sudo systemctl disable --now warp-rotator && retry warp migrate",
          skipRestore: true,
          skipStop: true,
        });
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
    if (legacyPids.length) {
      const killDeadline = Date.now() + 2000;
      while (Date.now() < killDeadline && legacyPids.some((item) => isAlive(item.pid))) {
        deps.sleep(200);
      }
      const survivors = legacyPids.filter((item) => isAlive(item.pid));
      if (survivors.length) {
        return migrateFailure(paths, deps, merged, state, {
          reason: "legacy-pids-alive",
          error: "legacy wireproxy pids survived SIGKILL",
          manual: `kill -9 ${survivors.map((item) => item.pid).join(" ")}`,
        });
      }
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

    let profileText;
    const validated = validateAccount({ ...merged, port: port + 1 });
    if (validated.ok) {
      profileText = validated.profileText;
    } else {
      register({ ...merged });
      profileText = generateProfile({ ...merged }).profileText;
    }

    const tunnelText = buildTunnelConfig(profileText, { port });
    const stopped = deps.stopTunnel({ ...merged, paths, port }) || {};
    const stalePid = readPid(paths);
    if (stopped.foreign || stopped.alive || (stalePid > 0 && isAlive(stalePid))) {
      return migrateFailure(paths, deps, merged, state, {
        reason: "tunnel-stop-refused",
        error: stopped.foreign
          ? "refusing to stop a wireproxy pid outside the engine dir"
          : "engine tunnel is still alive after stop",
        manual:
          stalePid || stopped.pid
            ? `kill -9 ${stalePid || stopped.pid} then retry warp migrate`
            : "find the wireproxy pid (pgrep -af wireproxy), stop it, then retry warp migrate",
        skipRestore: true,
        skipStop: true,
      });
    }
    fs.writeFileSync(paths.tunnelFile, tunnelText, { mode: 0o600 });
    fs.chmodSync(paths.tunnelFile, 0o600);
    deps.startTunnel(paths.tunnelFile, { ...merged, paths, port });
    const health = deps.tunnelHealth({ ...merged, paths, port });
    if (!health.ok) {
      return migrateFailure(paths, deps, merged, state, {
        error: health.error || "tunnel unhealthy",
      });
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
      ...(state.backupCreated ? { backupDir } : {}),
      copied,
      health,
      tunnelFile: paths.tunnelFile,
      port,
    };
  } catch (error) {
    return migrateFailure(paths, deps, merged, state, { error: error.message });
  }
}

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
  register,
  generateProfile,
  validateAccount,
  startTunnel,
  stopTunnel,
  tunnelHealth,
  readPid,
  writePid,
  readCmdline,
  resolveBackend,
  portOwner,
  ensure,
  collectStatus,
  collectDoctor,
  rotateUntilNewBlock,
  legacyWireproxyPids,
  copyDirWithModes,
  migrate,
  blockKey,
  sleepSync,
  isAlive,
  redact,
  log,
};

