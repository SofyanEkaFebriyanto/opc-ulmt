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
  assert.match(out, /^DNS = 1\.1\.1\.1, 1\.0\.0\.1$/m);
  assert.match(out, /^MTU = 1280$/m);
  assert.match(out, /^AllowedIPs = 0\.0\.0\.0\/0, ::\/0$/m);
});

test("buildTunnelConfig: split Address lines are merged", () => {
  const text = profileText(`Address = ${V4}\nAddress = ${V6}`)
    .replace(/^DNS = .*$/m, "DNS = 9.9.9.9")
    .replace(/^MTU = .*$/m, "MTU = 1420");
  const out = engine.buildTunnelConfig(text, {});
  const addressLines = out.split("\n").filter((line) => line.startsWith("Address ="));
  assert.equal(addressLines.length, 1);
  assert.equal(addressLines[0], `Address = ${V4}, ${V6}`);
  assert.match(out, /^DNS = 9\.9\.9\.9$/m);
  assert.match(out, /^MTU = 1420$/m);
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

test("resolveBinaries: valid override, invalid fallthrough, local over legacy", () => {
  const tmp = tempPaths();
  try {
    const local = path.join(tmp.paths.binDir, "wgcf");
    fs.writeFileSync(local, "");
    const legacyDir = path.join(tmp.paths.legacyDir, "bin");
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "wgcf"), "");
    const legacy = path.join(legacyDir, "wireproxy");
    fs.writeFileSync(legacy, "");
    const override = path.join(tmp.root, "wgcf-custom");
    fs.writeFileSync(override, "");

    const good = engine.resolveBinaries({
      env: { OPENCODE_UNLIMITED_WGCF: path.relative(process.cwd(), override) },
      paths: tmp.paths,
    });
    assert.equal(good.wgcf, override);
    assert.equal(good.wireproxy, legacy);

    const bad = engine.resolveBinaries({
      env: { OPENCODE_UNLIMITED_WGCF: path.join(tmp.root, "missing") },
      paths: tmp.paths,
    });
    assert.equal(bad.wgcf, local);
  } finally {
    tmp.cleanup();
  }
});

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

test("log: redacts secrets, mode 600, appends", () => {
  const tmp = tempPaths();
  try {
    const redacted = engine.redact(
      "private_key = abc\naccess_token: def\nPrivateKey = ghi\nAuthorization: Bearer xyz",
    );
    assert.doesNotMatch(redacted, /abc|def|ghi|xyz/);
    assert.match(redacted, /private_key/);
    assert.match(redacted, /access_token/);
    assert.match(redacted, /PrivateKey/);

    engine.log(tmp.paths, "private_key = abc", { now: 0 });
    const first = fs.readFileSync(tmp.paths.logFile, "utf8");
    assert.match(first, /private_key=<redacted>/);
    assert.doesNotMatch(first, /abc/);
    assert.equal(fs.statSync(tmp.paths.logFile).mode & 0o777, 0o600);

    engine.log(tmp.paths, "second line", { now: 1 });
    const both = fs.readFileSync(tmp.paths.logFile, "utf8");
    const lines = both.trimEnd().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(lines[0], first.trimEnd());
    assert.match(lines[1], /second line/);
  } finally {
    tmp.cleanup();
  }
});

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

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
