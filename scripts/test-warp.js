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

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
