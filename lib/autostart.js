"use strict";

// Pure renderers for the platform autostart mechanisms. The CLI owns the
// side effects (crontab, launchctl, schtasks); this module only builds the
// strings so every platform can be unit-tested on any host.

const path = require("node:path");

const KINDS = new Set(["warp", "watch"]);

function assertKind(kind) {
  const value = String(kind || "").toLowerCase();
  if (!KINDS.has(value)) throw new Error(`unknown autostart kind: ${kind}`);
  return value;
}

function label(kind) {
  return assertKind(kind) === "warp"
    ? "com.opencode-unlimited.warp"
    : "com.opencode-unlimited.watch";
}

function taskName(kind) {
  return assertKind(kind) === "warp"
    ? "OpenCode-Unlimited-Warp"
    : "OpenCode-Unlimited-Watch";
}

function cronMarker(kind) {
  return assertKind(kind) === "warp"
    ? " warp ensure"
    : "# opencode-unlimited watch start";
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function cronLine(kind, options = {}) {
  const value = assertKind(kind);
  const node = options.node || process.execPath;
  const cli = options.cli;
  if (!cli) throw new Error("cli path is required");
  const command = value === "warp"
    ? `${shellQuote(node)} ${shellQuote(cli)} warp ensure`
    : `${shellQuote(node)} ${shellQuote(cli)} watch start`;
  return `@reboot ${command} >/dev/null 2>&1${value === "watch" ? ` ${cronMarker("watch")}` : ""}`;
}

function launchAgentPath(kind, options = {}) {
  const home = options.home;
  if (!home) throw new Error("home path is required");
  return path.join(home, "Library", "LaunchAgents", `${label(kind)}.plist`);
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function launchAgentPlist(kind, options = {}) {
  const value = assertKind(kind);
  const node = options.node;
  const cli = options.cli;
  const watcher = options.watcher;
  const logDir = options.logDir;
  if (!node || !cli || !logDir) throw new Error("node, cli and logDir are required");
  if (value === "watch" && !watcher) throw new Error("watcher path is required");

  const args = value === "warp" ? [node, cli, "warp", "ensure"] : [node, watcher];
  const log = value === "warp"
    ? path.join(logDir, "unlimited-warp-autostart.log")
    : path.join(logDir, "unlimited-watch.log");
  const keepAlive = value === "warp"
    ? "  <key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>\n"
    : "  <key>KeepAlive</key>\n  <true/>\n";

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(label(value))}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((item) => `    <string>${xmlEscape(item)}</string>`),
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    keepAlive.trimEnd(),
    "  <key>ProcessType</key>",
    "  <string>Background</string>",
    "  <key>ThrottleInterval</key>",
    "  <integer>10</integer>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(log)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(log)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function scheduledTaskXml(kind, options = {}) {
  const value = assertKind(kind);
  const node = options.node;
  const cli = options.cli;
  const watcher = options.watcher;
  if (!node || !cli) throw new Error("node and cli are required");
  if (value === "watch" && !watcher) throw new Error("watcher path is required");
  const userId = options.userId ? `<UserId>${xmlEscape(options.userId)}</UserId>` : "";
  const args = value === "warp"
    ? `"${cli}" warp ensure`
    : `"${watcher}"`;
  const description = value === "warp"
    ? "Reconnect the OpenCode-Unlimited WARP tunnel at logon."
    : "Start the OpenCode-Unlimited free-limit watcher at logon.";
  const limit = value === "warp" ? "PT1H" : "PT0S";
  const network = value === "warp" ? "true" : "false";

  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <Description>${xmlEscape(description)}</Description>`,
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    userId ? `      ${userId}` : "",
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    userId ? `      ${userId}` : "",
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    `    <RunOnlyIfNetworkAvailable>${network}</RunOnlyIfNetworkAvailable>`,
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <RunOnlyIfIdle>false</RunOnlyIfIdle>",
    "    <WakeToRun>false</WakeToRun>",
    `    <ExecutionTimeLimit>${limit}</ExecutionTimeLimit>`,
    "    <Priority>7</Priority>",
    "    <RestartOnFailure>",
    "      <Interval>PT1M</Interval>",
    "      <Count>3</Count>",
    "    </RestartOnFailure>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>${xmlEscape(node)}</Command>`,
    `      <Arguments>${xmlEscape(args)}</Arguments>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].filter((line) => line !== "").join("\n");
}

function encodeScheduledTaskXml(text) {
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(String(text), "utf16le"),
  ]);
}

module.exports = {
  label,
  taskName,
  cronMarker,
  shellQuote,
  cronLine,
  launchAgentPath,
  launchAgentPlist,
  scheduledTaskXml,
  encodeScheduledTaskXml,
  xmlEscape,
};
