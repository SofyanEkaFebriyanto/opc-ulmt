// Background watcher for opencode-unlimited (Level 3 "set & forget").
//
// It tails the newest opencode log for free-limit error lines. The moment a
// "free usage limit reached" style line appears, it:
//   1. rotates the WARP egress IP (a new IP refills the free bucket),
//   2. clears the stuck free-limit row in the current session's db, and
//   3. restarts the opencode background service so the next "continue" in the
//      already-limited session re-enters cleanly instead of re-reading the old failure.
//
// The watcher is intentionally self-contained: it shells out to the main CLI
// (opencode-unlimited) for the IP rotation and to node for the db clear, so
// there is a single source of truth for those steps.

const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { spawn, spawnSync } = require("node:child_process")

const userHome = os.homedir()
const configDir = process.env.XDG_CONFIG_HOME
  ? path.join(process.env.XDG_CONFIG_HOME, "opencode")
  : path.join(userHome, ".config", "opencode")

function resolveDataDir() {
  if (process.env.XDG_DATA_HOME) {
    const p = path.join(process.env.XDG_DATA_HOME, "opencode")
    if (fs.existsSync(p)) return p
  }
  const localShare = path.join(userHome, ".local", "share", "opencode")
  if (fs.existsSync(localShare)) return localShare
  const appSupport = path.join(userHome, "Library", "Application Support", "opencode")
  if (fs.existsSync(appSupport)) return appSupport
  return localShare
}

const dataDir = resolveDataDir()
const logDir = path.join(dataDir, "log")
const stateDir = configDir

// Where the watcher keeps its own bookkeeping.
const STATE_FILE = path.join(stateDir, "unlimited-watch.json")
const PID_FILE = path.join(stateDir, "unlimited-watch.pid")
const WATCH_LOG = path.join(stateDir, "unlimited-watch.log")

// Poll the newest log every N ms.
const POLL_MS = 3000
// After a rotation, hold off this long before allowing another rotation, so a
// burst of limit lines does not disconnect/reconnect WARP in a tight loop.
const COOLDOWN_MS = 30000
// Limit lines to watch for (mirror of lib/log-watch.js ROTATE_PATTERNS).
const LIMIT_PATTERNS = [
  /free usage limit/i,
  /usage limit reached/i,
  /out of usage/i,
  /insufficient credits/i,
  /payment required/i,
  /quota exceeded/i,
  /free messages? (left|remaining|used)/i,
]

function mainCli() {
  // The watcher runs from the repo; fall back to the user's config copy.
  const here = path.join(__dirname, "..", "bin", "opencode-unlimited")
  if (fs.existsSync(here)) return here
  return "opencode-unlimited"
}

function logLine(text) {
  const stamped = `${new Date().toISOString()} ${text}\n`
  try {
    fs.appendFileSync(WATCH_LOG, stamped, "utf8")
  } catch {
    process.stdout.write(stamped)
  }
}

function latestLog() {
  if (!fs.existsSync(logDir)) return ""
  const files = fs
    .readdirSync(logDir)
    .filter((n) => /\.log$/i.test(n))
    .map((n) => path.join(logDir, n))
  if (!files.length) return ""
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  return files[0]
}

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

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n", "utf8")
}

// Read the tail of a log file starting at `offset`. Returns the new offset and
// the text read since the last call.
function readNew(file, offset) {
  const size = fs.statSync(file).size
  let start = offset
  if (start > size) start = 0 // file rotated or truncated
  // Cap the read window to avoid a one-shot huge replay.
  const MAX_WINDOW = 1024 * 1024
  if (size - start > MAX_WINDOW) start = size - MAX_WINDOW
  if (size === start) return { offset: start, text: "" }
  const length = size - start
  const buffer = Buffer.allocUnsafe(length)
  const fd = fs.openSync(file, "r")
  let read = 0
  try {
    read = fs.readSync(fd, buffer, 0, length, start)
  } finally {
    fs.closeSync(fd)
  }
  const chunk = buffer.subarray(0, read)
  // Only consume complete lines.
  const end = chunk.lastIndexOf(0x0a)
  const consumed = end < 0 ? 0 : end + 1
  return {
    offset: start + consumed,
    text: chunk.subarray(0, consumed).toString("utf8"),
  }
}

function hasLimitLine(text) {
  for (const line of text.split("\n")) {
    if (!line) continue
    if (LIMIT_PATTERNS.some((p) => p.test(line))) return line
  }
  return null
}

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

function resolveOpenCode() {
  const r = spawnSync("which", ["opencode"], { encoding: "utf8" })
  const out = (r.stdout || "").trim()
  return out || ""
}

function tick() {
  const state = loadState()
  const file = latestLog()
  if (!file) {
    // No log yet; wait and retry.
    saveState(state)
    return
  }
  // Fresh tracking when the active log file changes.
  if (state.file && state.file !== file) state.offset = 0
  state.file = file

  const { offset, text } = readNew(file, state.offset)
  if (offset !== state.offset) {
    state.offset = offset
    saveState(state)
  }

  const limitLine = hasLimitLine(text)
  if (!limitLine) return

  const now = Date.now()
  if (now < state.cooldownUntil) {
    logLine("rotation cooldown active, ignoring: " + limitLine.slice(0, 120))
    saveState(state)
    return
  }
  if (now - state.lastActionAt < COOLDOWN_MS) {
    // Too soon since the last rotation; skip to avoid a connect/disconnect storm.
    logLine(`limit line within cooldown, ignoring: ${limitLine.slice(0, 120)}`)
    return
  }
  runRotation(state)
}

function main() {
  // Write our pid so `watch status` / `watch stop` can manage us.
  fs.mkdirSync(stateDir, { recursive: true })
  fs.writeFileSync(PID_FILE, String(process.pid) + "\n")
  logLine(`watcher started (pid ${process.pid}, poll ${POLL_MS}ms)`)

  runEnsure()

  const timer = setInterval(() => {
    try {
      tick()
    } catch (e) {
      logLine("tick error: " + e.message)
    }
  }, POLL_MS)

  const stop = (sig) => {
    logLine(`watcher stopping (${sig})`)
    clearInterval(timer)
    try {
      fs.unlinkSync(PID_FILE)
    } catch {}
    process.exit(0)
  }
  process.on("SIGINT", () => stop("SIGINT"))
  process.on("SIGTERM", () => stop("SIGTERM"))
}

if (require.main === module) main()

module.exports = { main, tick, latestLog, LIMIT_PATTERNS, parseRotation, runRotation, FAIL_COOLDOWN_MS }
