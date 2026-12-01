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

module.exports = {
  DEFAULT_TUNNEL_PORT,
  defaultPaths,
  ensureDirs,
  resolveBinaries,
  parseProfile,
  splitAddressFamilies,
  buildTunnelConfig,
};
