#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const engine = require("../lib/warp-engine");
const watcher = require("../lib/watcher");
const autostart = require("../lib/autostart");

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
    assert.equal(fs.existsSync(fixture.tmp.paths.lockFile), false);
    assert.equal(fixture.calls.record.length, 1);
    assert.equal(fixture.calls.record[0].status, 200);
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

test("rotateUntilNewBlock: clears a stale candidate account before registering", () => {
  const fixture = rotateFixture(["10.0.0.1/32", "10.0.0.2/32"], {
    baseline: "10.0.0.1/32",
  });
  const accountFile = path.join(fixture.tmp.paths.candidateDir, "wgcf-account.toml");
  fs.mkdirSync(fixture.tmp.paths.candidateDir, { recursive: true });
  fs.writeFileSync(accountFile, "stale\n");
  const seen = [];
  const inner = fixture.deps.register;
  fixture.deps.register = (options) => {
    seen.push(fs.existsSync(options.accountFile));
    return inner(options);
  };
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 2,
      deps: fixture.deps,
    });
    assert.equal(result.ok, true);
    assert.equal(result.result, "changed");
    assert.deepEqual(seen, [false]);
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: the live block wins over a stale state baseline", () => {
  const fixture = rotateFixture(["10.0.0.9/32", "10.0.0.9/32"], {
    baseline: "10.0.0.1/32",
  });
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 1,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "exhausted");
    assert.equal(result.before.block, "10.0.0.9/32");
    assert.equal(engine.loadState(fixture.tmp.paths).lastResult, "failed");
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: a rollback records the block the restored tunnel serves", () => {
  const fixture = rotateFixture(
    ["10.0.0.1/32", "10.0.0.1/32", "10.0.0.3/32"],
    { baseline: "10.0.0.1/32" },
  );
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 1,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.rollback.restored, true);
    const state = engine.loadState(fixture.tmp.paths);
    assert.equal(state.lastBlock, "10.0.0.3/32");
    assert.equal(state.lastIp, "10.0.0.3");
    assert.equal(state.lastResult, "failed");
  } finally {
    fixture.tmp.cleanup();
  }
});

test("rotateUntilNewBlock: an error before the snapshot leaves the live tunnel alone", () => {
  const fixture = rotateFixture(["10.0.0.1/32"], { baseline: "10.0.0.1/32" });
  fixture.deps.sampleBlock = () => {
    throw new Error("sampler blew up");
  };
  try {
    const result = engine.rotateUntilNewBlock({
      paths: fixture.tmp.paths,
      attempts: 2,
      deps: fixture.deps,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "error");
    assert.equal(result.rollback.restored, false);
    assert.equal(fixture.calls.stop, 0);
    assert.equal(fixture.calls.start.length, 0);
    assert.equal(fixture.calls.register, 0);
    assert.equal(engine.loadState(fixture.tmp.paths).lastResult, "failed");
    assert.match(fs.readFileSync(fixture.tmp.paths.accountFile, "utf8"), /old/);
    assert.equal(fs.existsSync(fixture.tmp.paths.lockFile), false);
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
    assert.equal(fs.existsSync(fixture.tmp.paths.lockFile), false);
    assert.ok(fixture.calls.stop > 0);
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
    assert.equal(result.code, 0);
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
        stopTunnel: () => calls.push("stop"),
        sleep: () => {},
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.code, 0);
    assert.equal(result.result, "started");
    assert.deepEqual(calls, ["stop", tmp.paths.tunnelFile]);

    const exhausted = [];
    let sleeps = 0;
    const failed = engine.ensure({
      paths: tmp.paths,
      deps: {
        tunnelHealth: () => ({ ok: false, error: "down" }),
        startTunnel: () => exhausted.push("start"),
        stopTunnel: () => exhausted.push("stop"),
        sleep: () => {
          sleeps += 1;
        },
      },
    });
    assert.deepEqual(exhausted, ["stop", "start", "stop", "start", "stop", "start"]);
    assert.equal(sleeps, 2);
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 1);
    assert.equal(failed.reason, "unhealthy");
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

test("portOwner: distinguishes free, owned, and unavailable probes", () => {
  if (process.platform !== "linux") return;
  const tmp = tempPaths();
  try {
    const free = engine.portOwner(51888, {
      run: () => ({
        status: 0,
        stdout: "State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\n",
        stderr: "",
        error: "",
      }),
    });
    assert.equal(free.listening, false);
    assert.equal(free.source, "ss");

    const owned = engine.portOwner(51888, {
      run: () => ({
        status: 0,
        stdout:
          'LISTEN 0 4096 127.0.0.1:51888 0.0.0.0:* users:(("wireproxy",pid=4242,fd=3))\n',
        stderr: "",
        error: "",
      }),
    });
    assert.equal(owned.listening, true);
    assert.equal(owned.pid, 4242);

    const unavailable = engine.portOwner(51888, {
      run: () => ({ status: null, stdout: "", stderr: "", error: "spawnSync ss ENOENT" }),
    });
    assert.equal(unavailable.listening, false);
    assert.equal(unavailable.source, "unavailable");

    engine.saveState(tmp.paths, { backend: "wgcf" });
    const report = engine.collectDoctor({
      paths: tmp.paths,
      binaries: { wgcf: "/x/wgcf", wireproxy: "/x/wireproxy", warpCli: "" },
      deps: {
        run: () => ({ status: 1, stdout: "", stderr: "", error: "" }),
        portOwner: () => ({
          listening: false,
          pids: [],
          pid: 0,
          source: "unavailable",
          error: "ss missing",
        }),
      },
    });
    assert.equal(report.ok, true);
    const portCheck = report.checks.find((check) => check.name === "port");
    assert.equal(portCheck.severity, "warn");
    assert.match(portCheck.detail, /unavailable/);
  } finally {
    tmp.cleanup();
  }
});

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
    assert.equal(result.plan.portOk, true);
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
    fs.symlinkSync(path.join(source, "nested", "file.txt"), path.join(source, "link.txt"));
    const count = engine.copyDirWithModes(source, target);
    assert.equal(count, 1);
    assert.equal(fs.existsSync(path.join(target, "link.txt")), false);
    assert.equal(fs.statSync(target).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(target, "nested", "file.txt")).mode & 0o777, 0o600);
  } finally {
    tmp.cleanup();
  }
});

function migrateSystemRun(options = {}) {
  const calls = { disable: 0, enable: 0, sudo: 0 };
  let active = Boolean(options.active);
  let enabled = Boolean(options.enabled);
  const run = (cmd, args) => {
    const listArgs = args || [];
    if (cmd === "systemctl" && listArgs[0] === "list-unit-files") {
      return options.unitExists === false
        ? { status: 1, stdout: "", stderr: "", error: "" }
        : { status: 0, stdout: "warp-rotator.service enabled\n", stderr: "", error: "" };
    }
    if (cmd === "systemctl" && listArgs[0] === "is-active") {
      return {
        status: 0,
        stdout: (active ? "active" : "inactive") + "\n",
        stderr: "",
        error: "",
      };
    }
    if (cmd === "systemctl" && listArgs[0] === "is-enabled") {
      return {
        status: 0,
        stdout: (enabled ? "enabled" : "disabled") + "\n",
        stderr: "",
        error: "",
      };
    }
    if (cmd === "pgrep") {
      return options.pgrep || { status: 1, stdout: "", stderr: "", error: "" };
    }
    if (cmd === "sudo") {
      calls.sudo += 1;
      const res = options.sudo || { status: 0, stdout: "", stderr: "", error: "" };
      if (listArgs.includes("disable")) {
        calls.disable += 1;
        if (res.status === 0) {
          active = false;
          enabled = false;
        }
      }
      if (listArgs.includes("enable")) {
        calls.enable += 1;
        if (res.status === 0) {
          active = true;
          enabled = true;
        }
      }
      return res;
    }
    if (cmd === "/fake/wgcf") {
      if (listArgs[0] === "register") {
        const at = listArgs.indexOf("--config");
        fs.writeFileSync(listArgs[at + 1], "private_key = x\naccess_token = y\n");
      }
      if (listArgs[0] === "generate") {
        const at = listArgs.indexOf("--profile");
        fs.writeFileSync(listArgs[at + 1], profileText());
      }
      return { status: 0, stdout: "", stderr: "", error: "" };
    }
    return { status: 0, stdout: "", stderr: "", error: "" };
  };
  return { calls, run };
}

test("migrate: late tunnel failure rolls back and re-enables the legacy unit", () => {
  const tmp = tempPaths();
  fs.mkdirSync(path.join(tmp.paths.legacyDir, "configs"), { recursive: true });
  fs.writeFileSync(path.join(tmp.paths.legacyDir, "configs", "old.conf"), "secret\n");
  fs.writeFileSync(tmp.paths.accountFile, "private_key = x\naccess_token = y\n", { mode: 0o600 });
  const fake = migrateSystemRun({ active: true, enabled: true });
  const calls = { start: 0, stop: 0 };
  try {
    const result = engine.migrate({
      paths: tmp.paths,
      platform: "linux",
      binaries: { wgcf: "/fake/wgcf", wireproxy: "/fake/wireproxy", warpCli: "" },
      deps: {
        run: fake.run,
        portOwner: () => ({ listening: false, pid: 0 }),
        startTunnel: () => {
          calls.start += 1;
          if (calls.start > 1) throw new Error("boom");
        },
        stopTunnel: () => {
          calls.stop += 1;
          return { stopped: true };
        },
        tunnelHealth: () => ({ ok: true, ip: "1.2.3.4", block: "1.2.3.0/24" }),
        sleep: () => {},
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.equal(result.reason, "migrate-failed");
    assert.match(result.error, /boom/);
    assert.match(result.manual, /systemctl enable --now warp-rotator/);
    assert.equal(fake.calls.disable, 1);
    assert.equal(fake.calls.enable, 1);
    assert.equal(result.legacyRestored, true);
    assert.equal(result.rollback.restored, false);
    assert.equal(calls.start, 2);
    assert.equal(fs.existsSync(result.backupDir), true);
    assert.equal(fs.existsSync(path.join(result.backupDir, "configs", "old.conf")), true);
  } finally {
    tmp.cleanup();
  }
});

test("migrate: a port owned by a legacy pid passes preflight", () => {
  const tmp = tempPaths();
  const legacyBin = path.join(tmp.paths.legacyDir, "bin", "wireproxy");
  const fake = migrateSystemRun({
    active: false,
    enabled: false,
    pgrep: {
      status: 0,
      stdout: `4242 ${legacyBin} --config ${path.join(tmp.paths.legacyDir, "wireproxy.conf")}\n`,
      stderr: "",
      error: "",
    },
  });
  try {
    const result = engine.migrate({
      paths: tmp.paths,
      platform: "linux",
      dryRun: true,
      deps: {
        run: fake.run,
        portOwner: () => ({ listening: true, pid: 4242 }),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.plan.portOk, true);
    assert.deepEqual(result.plan.legacyPids, [4242]);
  } finally {
    tmp.cleanup();
  }
});

test("migrate: disables a legacy unit that is enabled but inactive", () => {
  const tmp = tempPaths();
  const fake = migrateSystemRun({ active: false, enabled: true });
  try {
    const result = engine.migrate({
      paths: tmp.paths,
      platform: "linux",
      binaries: { wgcf: "", wireproxy: "", warpCli: "" },
      deps: {
        run: fake.run,
        portOwner: () => ({ listening: false, pid: 0 }),
        startTunnel: () => {},
        stopTunnel: () => ({ stopped: false }),
        tunnelHealth: () => ({ ok: false, error: "n/a" }),
        sleep: () => {},
      },
    });
    assert.equal(fake.calls.disable, 1);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "migrate-failed");
    assert.equal(fake.calls.enable, 1);
  } finally {
    tmp.cleanup();
  }
});

test("migrate: a refused tunnel stop aborts before starting another tunnel", () => {
  const tmp = tempPaths();
  fs.writeFileSync(tmp.paths.accountFile, "private_key = x\naccess_token = y\n", { mode: 0o600 });
  const fake = migrateSystemRun({ active: false, enabled: false });
  const calls = { start: 0 };
  try {
    const result = engine.migrate({
      paths: tmp.paths,
      platform: "linux",
      binaries: { wgcf: "/fake/wgcf", wireproxy: "/fake/wireproxy", warpCli: "" },
      deps: {
        run: fake.run,
        portOwner: () => ({ listening: false, pid: 0 }),
        startTunnel: () => {
          calls.start += 1;
        },
        stopTunnel: () => ({ stopped: false, foreign: true }),
        tunnelHealth: () => ({ ok: true, ip: "1.2.3.4", block: "1.2.3.0/24" }),
        sleep: () => {},
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "tunnel-stop-refused");
    assert.equal(calls.start, 1);
    assert.ok(result.manual);
  } finally {
    tmp.cleanup();
  }
});

test("legacyWireproxyPids: matches only real legacy wireproxy executables", () => {
  const tmp = tempPaths();
  const legacyBin = path.join(tmp.paths.legacyDir, "bin", "wireproxy");
  const engineBin = path.join(tmp.paths.warpDir, "bin", "wireproxy");
  const lines = [
    `1111 ${legacyBin} --config ${path.join(tmp.paths.legacyDir, "wireproxy.conf")}`,
    `2222 ${engineBin} --config ${path.join(tmp.paths.warpDir, "wireproxy.conf")}`,
    `3333 nano ${path.join(tmp.paths.legacyDir, "wireproxy.conf")}`,
    `4444 tail -f ${path.join(tmp.paths.legacyDir, "wireproxy.log")}`,
  ].join("\n");
  try {
    const pids = engine.legacyWireproxyPids({
      paths: tmp.paths,
      run: () => ({ status: 0, stdout: lines + "\n", stderr: "", error: "" }),
    });
    assert.deepEqual(pids.map((item) => item.pid), [1111]);
  } finally {
    tmp.cleanup();
  }
});

test("migrate: dry-run is pure and leaves no backup behind", () => {
  const tmp = tempPaths();
  const legacyBin = path.join(tmp.paths.legacyDir, "bin", "wireproxy");
  const fake = migrateSystemRun({
    active: false,
    enabled: false,
    pgrep: {
      status: 0,
      stdout: `7777 ${legacyBin} --config ${path.join(tmp.paths.legacyDir, "wireproxy.conf")}\n`,
      stderr: "",
      error: "",
    },
  });
  try {
    const before = fs.readdirSync(tmp.paths.warpDir).sort();
    const result = engine.migrate({
      paths: tmp.paths,
      platform: "linux",
      dryRun: true,
      deps: {
        run: fake.run,
        portOwner: () => ({ listening: true, pid: 7777 }),
      },
    });
    const after = fs.readdirSync(tmp.paths.warpDir).sort();
    assert.equal(result.ok, true);
    assert.equal(result.plan.portOk, true);
    assert.deepEqual(result.plan.legacyPids, [7777]);
    assert.equal(after.some((name) => name.startsWith("backup-")), false);
    assert.deepEqual(after, before);
    assert.equal(fake.calls.sudo, 0);
  } finally {
    tmp.cleanup();
  }
});

test("watcher: parseRotation reads the last JSON line", () => {
  assert.deepEqual(watcher.parseRotation('noise\n{"ok":true,"attempts":2}\n'), {
    ok: true,
    attempts: 2,
  });
  assert.equal(watcher.parseRotation("no json"), null);
});

test("autostart: linux cron lines use absolute paths and stable markers", () => {
  const warp = autostart.cronLine("warp", { node: "/opt/node/bin/node", cli: "/opt/app/bin/opencode-unlimited" });
  assert.match(warp, /^@reboot '\/opt\/node\/bin\/node' '\/opt\/app\/bin\/opencode-unlimited' warp ensure/);
  assert.ok(warp.includes(" warp ensure"));

  const watch = autostart.cronLine("watch", { node: "/opt/node/bin/node", cli: "/opt/app/bin/opencode-unlimited" });
  assert.match(watch, /^@reboot '\/opt\/node\/bin\/node' '\/opt\/app\/bin\/opencode-unlimited' watch start/);
  assert.ok(watch.endsWith(autostart.cronMarker("watch")));
});

test("autostart: shell quoting survives apostrophes", () => {
  assert.equal(autostart.shellQuote("/tmp/it's here"), "'/tmp/it'\\''s here'");
});

test("autostart: macOS warp agent is a launchd plist with retry-on-failure", () => {
  const plist = autostart.launchAgentPlist("warp", {
    node: "/opt/node/bin/node",
    cli: "/opt/app/bin/opencode-unlimited",
    logDir: "/Users/me/.config/opencode",
  });
  assert.match(plist, /<string>com\.opencode-unlimited\.warp<\/string>/);
  assert.match(plist, /<key>ProgramArguments<\/key>/);
  assert.match(plist, /<string>\/opt\/node\/bin\/node<\/string>/);
  assert.match(plist, /<string>warp<\/string>\n    <string>ensure<\/string>/);
  assert.match(plist, /<key>KeepAlive<\/key>\n  <dict>\n    <key>SuccessfulExit<\/key>\n    <false\/>\n  <\/dict>/);
  assert.match(plist, /unlimited-warp-autostart\.log/);
});

test("autostart: macOS watcher agent runs the watcher directly and stays alive", () => {
  const plist = autostart.launchAgentPlist("watch", {
    node: "/opt/node/bin/node",
    cli: "/opt/app/bin/opencode-unlimited",
    watcher: "/opt/app/lib/watcher.js",
    logDir: "/Users/me/.config/opencode",
  });
  assert.match(plist, /<string>com\.opencode-unlimited\.watch<\/string>/);
  assert.match(plist, /<string>\/opt\/app\/lib\/watcher\.js<\/string>/);
  assert.match(plist, /<key>KeepAlive<\/key>\n  <true\/>/);
});

test("autostart: plist escapes XML metacharacters in paths", () => {
  const plist = autostart.launchAgentPlist("warp", {
    node: "/opt/a&b/node",
    cli: "/opt/c<d>/opencode-unlimited",
    logDir: "/tmp/log&dir",
  });
  assert.match(plist, /\/opt\/a&amp;b\/node/);
  assert.match(plist, /\/opt\/c&lt;d&gt;\/opencode-unlimited/);
  assert.match(plist, /\/tmp\/log&amp;dir/);
});

test("autostart: Windows warp task uses logon trigger and a finite limit", () => {
  const xml = autostart.scheduledTaskXml("warp", {
    node: "C:\\Program Files\\nodejs\\node.exe",
    cli: "C:\\Users\\me\\opc-ulmt\\bin\\opencode-unlimited",
    userId: "DOMAIN\\me",
  });
  assert.match(xml, /<LogonTrigger>/);
  assert.match(xml, /<UserId>DOMAIN\\me<\/UserId>/);
  assert.match(xml, /<Command>C:\\Program Files\\nodejs\\node\.exe<\/Command>/);
  assert.match(xml, /<Arguments>&quot;C:\\Users\\me\\opc-ulmt\\bin\\opencode-unlimited&quot; warp ensure<\/Arguments>/);
  assert.match(xml, /<ExecutionTimeLimit>PT1H<\/ExecutionTimeLimit>/);
  assert.match(xml, /<RunOnlyIfNetworkAvailable>true<\/RunOnlyIfNetworkAvailable>/);
});

test("autostart: Windows watcher task runs forever and restarts on failure", () => {
  const xml = autostart.scheduledTaskXml("watch", {
    node: "C:\\nodejs\\node.exe",
    cli: "C:\\app\\bin\\opencode-unlimited",
    watcher: "C:\\app\\lib\\watcher.js",
  });
  assert.match(xml, /<Command>C:\\nodejs\\node\.exe<\/Command>/);
  assert.match(xml, /<Arguments>&quot;C:\\app\\lib\\watcher\.js&quot;<\/Arguments>/);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
  assert.match(xml, /<RestartOnFailure>/);
});

test("autostart: scheduled task XML is encoded as UTF-16LE with BOM", () => {
  const xml = '<Task version="1.2"></Task>';
  const buf = autostart.encodeScheduledTaskXml(xml);
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xfe);
  assert.equal(buf.slice(2).toString("utf16le"), xml);
});

test("autostart: unknown kinds are rejected", () => {
  assert.throws(() => autostart.cronLine("nope", { cli: "/x" }), /unknown autostart kind/);
  assert.throws(() => autostart.launchAgentPlist("nope", {}), /unknown autostart kind/);
  assert.throws(() => autostart.scheduledTaskXml("nope", {}), /unknown autostart kind/);
});

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
