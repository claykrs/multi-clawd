// One Claude: `claude` starts Claude Code on whichever account has the most
// usage left, and when that session hits its usage limit, ends it and carries
// the same conversation on in the same terminal on an account that still has
// usage (or waits for the first reset when none has).
//
// It also finds the real Claude Code binary, for everything in multi-clawd
// that runs Claude Code: once the `claude` command is this launcher, running
// `claude` from PATH would start the launcher again.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chatOwner, claimChat, configDir, copyChat, latestChat, moveChat, projectKey } from "./chats.js";
import { accounts } from "./crew.js";
import { resetTime } from "./agent.js";
import { appHome, binDir, home, isWindows, samePlace } from "./paths.js";
import { accountNamed, allowedModel, planAccounts, qualifies, readPlan, usageFile, used } from "./plan.js";
import * as registry from "./registry.js";
import { c, hex } from "./ui.js";

// ---- the real Claude Code ----

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

// one of multi-clawd's own commands (they all say so in a comment)
function isShim(file) {
  try {
    if (fs.statSync(file).size > 4096) return false;
    return fs.readFileSync(file, "utf8").includes("multi-clawd");
  } catch {
    return false;
  }
}

// The real `claude`, looked up on PATH each time (so a Claude Code update that
// moves it is followed), skipping multi-clawd's commands folder and any of its
// commands. MULTI_CLAWD_CLAUDE overrides it with a command line (tests use it).
//   { line: what to run through a shell, file: the program or null, shell: needs a shell }
export function realClaude() {
  if (process.env.MULTI_CLAWD_CLAUDE) return { line: process.env.MULTI_CLAWD_CLAUDE, file: null, shell: true };
  const same = (a, b) => (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b);
  const own = path.resolve(binDir());
  const names = isWindows ? ["claude.exe", "claude.cmd", "claude.bat"] : ["claude"];
  const dirs = (process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), ".local", "bin")); // where Claude Code's own installer puts it
  for (const dir of dirs) {
    if (same(path.resolve(dir), own)) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      if (isFile(file) && !isShim(file)) {
        const shell = /\.(cmd|bat)$/i.test(file);
        return { line: `"${file}"`, file, shell };
      }
    }
  }
  throw new Error("Couldn't find Claude Code. Install it: https://code.claude.com/docs/en/setup");
}

// a command line for the real claude plus simple arguments, to run through a shell
export const claudeLine = (args = []) => [realClaude().line, ...args].join(" ");

const quoteArg = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

// Starts the real claude with these arguments, exactly as given.
export function spawnClaude(args, options) {
  const real = realClaude();
  if (!real.shell) return spawn(real.file, args, options);
  return spawn([real.line, ...args.map(quoteArg)].join(" "), { ...options, shell: true });
}

// ---- accounts and their usage ----

// What you call each account: profiles.json's "labels" ({"main": "john"}), else its own name.
export const labelOf = (name) => registry.load().labels?.[name] || name;

export { accountNamed };

const STALE_MS = 10 * 60 * 1000;

function readUsage(name) {
  try {
    const file = usageFile(name);
    return { usage: JSON.parse(fs.readFileSync(file, "utf8")), age: Date.now() - fs.statSync(file).mtimeMs };
  } catch {
    return { usage: null, age: Infinity };
  }
}

function writeUsage(name, usage) {
  try {
    fs.mkdirSync(path.dirname(usageFile(name)), { recursive: true });
    fs.writeFileSync(usageFile(name), JSON.stringify(usage));
  } catch {}
}

// Fresh figures from Anthropic's usage endpoint, the way Claude Code's /usage
// (and the hub) asks: with the account's saved sign-in. The token goes in this
// one request and nowhere else. null when there's no usable sign-in or no answer.
async function fetchUsage(name) {
  if (process.env.MULTI_CLAWD_NO_USAGE_FETCH) return null;
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(configDir(name), ".credentials.json"), "utf8")).claudeAiOauth || {};
    if (!creds.accessToken || (creds.expiresAt || 0) < Date.now() + 60 * 1000) return null;
    const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: { Authorization: `Bearer ${creds.accessToken}`, "anthropic-beta": "oauth-2025-04-20", "User-Agent": "multi-clawd" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const api = await response.json();
    const out = {};
    for (const key of ["five_hour", "seven_day"]) {
      const w = api[key];
      if (!w || typeof w.utilization !== "number") continue;
      const reset = w.resets_at ? Date.parse(w.resets_at) / 1000 : null;
      out[key] = { used_percentage: w.utilization, resets_at: Number.isFinite(reset) ? reset : null };
    }
    if (!Object.keys(out).length) return null;
    writeUsage(name, out);
    return out;
  } catch {
    return null;
  }
}

// Each account's usage, from the cache the hub and the status line keep,
// fetched fresh when it's older than about 10 minutes.
export async function usageOf(names) {
  return Object.fromEntries(
    await Promise.all(
      names.map(async (name) => {
        const { usage, age } = readUsage(name);
        return [name, age > STALE_MS ? (await fetchUsage(name)) || usage : usage];
      }),
    ),
  );
}

// When an account at its limit gets usage back (epoch ms; Infinity if unknown), or 0 if it isn't at its limit.
export function limitedUntil(usage, now = Date.now()) {
  let until = 0;
  for (const key of ["five_hour", "seven_day"]) {
    const w = usage?.[key];
    if ((used(w, now) ?? 0) >= 100) until = Math.max(until, w.resets_at ? w.resets_at * 1000 : Infinity);
  }
  return until;
}

// The account with the most usage left: the lowest 5-hour %, skipping accounts
// at their limit, then the lowest weekly %. If all are at their limit: the one
// whose limit lifts first. Accounts with no figures come after ones with.
export function pickAccount(names, usage, now = Date.now()) {
  const free = names.filter((n) => !limitedUntil(usage[n], now));
  if (!free.length) return [...names].sort((a, b) => limitedUntil(usage[a], now) - limitedUntil(usage[b], now))[0];
  const score = (n) => [used(usage[n]?.five_hour, now) ?? 101, used(usage[n]?.seven_day, now) ?? 101];
  return [...free].sort((a, b) => {
    const [x, y] = [score(a), score(b)];
    return x[0] - y[0] || x[1] - y[1];
  })[0];
}

// With a usage plan, your chats go to an account under its 5-hour stop: the first
// of those the plan lists under "you", else the one with the most usage left.
// Over the stop everywhere: as without a plan. Chats may use the reserve.
export function pickChatAccount(names, usage, plan = readPlan(), now = Date.now()) {
  if (!plan) return pickAccount(names, usage, now);
  const under = names.filter((n) => qualifies(n, usage[n], plan, { now }));
  if (!under.length) return pickAccount(names, usage, now);
  // an account with no figures comes after ones with, even if the plan lists it
  return planAccounts(plan.you).find((n) => under.includes(n) && usage[n]) || pickAccount(under, usage, now);
}

// ---- the launcher ----

// Claude Code commands that aren't a session: they run once, on the account you name (default: main).
const NOT_A_SESSION = new Set(["mcp", "plugin", "plugins", "auth", "config", "doctor", "update", "upgrade", "install", "setup-token", "migrate-installer", "agents"]);
const isSession = (args) => !(NOT_A_SESSION.has(args[0]) || args.some((a) => ["-v", "-V", "--version", "-h", "--help"].includes(a)));
const isPrint = (args) => args.includes("-p") || args.includes("--print");

// Flags that still apply when the conversation continues on another account.
const KEEP = new Set(["--dangerously-skip-permissions", "--verbose", "--ide", "--chrome", "--no-chrome"]);
const KEEP_WITH_VALUE = new Set(["--model", "--permission-mode", "--settings", "--agent", "--fallback-model", "--append-system-prompt", "--system-prompt", "--mcp-config", "--add-dir", "--allowedTools", "--disallowedTools"]);
function keptFlags(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const [flag] = args[i].split("=");
    if (KEEP.has(args[i])) out.push(args[i]);
    else if (KEEP_WITH_VALUE.has(flag)) {
      if (args[i].includes("=")) out.push(args[i]);
      else if (i + 1 < args.length) out.push(args[i], args[++i]);
    }
  }
  return out;
}

// "9:50pm", or "Thu 9:50pm" when it's not within a day
export function clock(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return "unknown";
  const d = new Date(ms);
  const time = `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}${d.getHours() < 12 ? "am" : "pm"}`;
  return ms - now > 20 * 3600 * 1000 ? `${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}` : time;
}

const countdown = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}h ` : ""}${String(m).padStart(h ? 2 : 1, "0")}m ${String(s % 60).padStart(2, "0")}s`;
};

const badge = (name) => hex(registry.load().profiles[name]?.color || "#d97757")(c.bold(labelOf(name)));
const say = (text) => process.stderr.write(`${text}\n`);

// The usage-limit line Claude Code writes into a session's transcript, as
// { sessionId, resetsAt (epoch ms or null) }, or null for any other line.
// Lines written before `since` are history: a chat moved or copied into the
// folder brings its old limit lines along.
export function limitLine(line, since = 0) {
  if (!line.includes("usage_limit_reached") && !/hit your [^"]*limit/i.test(line)) return null;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (entry.type !== "assistant" || entry.isSidechain) return null;
  if (Date.parse(entry.timestamp) < since) return null;
  const text = (entry.message?.content || []).map((part) => part.text || "").join(" ");
  if (entry.apiError !== "usage_limit_reached" && !/hit your .*limit/i.test(text)) return null;
  const stated = entry.apiErrorParams?.rate_limit_info?.resetsAt;
  return { sessionId: entry.sessionId || null, resetsAt: stated ? stated * 1000 : resetTime(text) };
}

// Watches the transcripts in a project folder for a usage-limit line written
// after it started. Calls onLimit once with { sessionId, resetsAt }. Other
// sessions share the folder: ownSession() says which one is ours, when known.
function watchTranscripts(folder, ownSession, onLimit) {
  const since = Date.now();
  const sizes = new Map();
  const list = () => {
    try {
      return fs.readdirSync(folder).filter((f) => f.endsWith(".jsonl"));
    } catch {
      return [];
    }
  };
  for (const file of list()) sizes.set(file, fs.statSync(path.join(folder, file)).size);
  const timer = setInterval(() => {
    for (const file of list()) {
      const full = path.join(folder, file);
      let size;
      try {
        size = fs.statSync(full).size;
      } catch {
        continue;
      }
      const from = sizes.get(file) ?? 0;
      if (size <= from) continue;
      const buf = Buffer.alloc(size - from);
      const fd = fs.openSync(full, "r");
      fs.readSync(fd, buf, 0, buf.length, from);
      fs.closeSync(fd);
      const text = buf.toString("utf8");
      const end = text.lastIndexOf("\n") + 1; // a line still being written waits for the next look
      sizes.set(file, from + Buffer.byteLength(text.slice(0, end)));
      for (const line of text.slice(0, end).split("\n")) {
        const hit = limitLine(line, since);
        if (!hit) continue;
        const sessionId = hit.sessionId || file.slice(0, -6);
        const own = ownSession();
        if (own && own !== sessionId) continue;
        clearInterval(timer);
        return onLimit({ ...hit, sessionId });
      }
    }
  }, Number(process.env.MULTI_CLAWD_WATCH_MS) || 1000);
  return () => clearInterval(timer);
}

// end Claude Code and everything it started (its MCP servers, shells)
function stop(child) {
  if (isWindows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else child.kill("SIGTERM");
}

// The session a running Claude Code is on, from the file it keeps per process.
function sessionOf(account, pid) {
  try {
    return JSON.parse(fs.readFileSync(path.join(configDir(account), "sessions", `${pid}.json`), "utf8")).sessionId;
  } catch {
    return null;
  }
}

// An account's own settings on top of the shared ones (its theme, say): the
// account-settings.json in its config folder, passed with --settings.
export function accountSettings(account) {
  const file = path.join(configDir(account), "account-settings.json");
  return isFile(file) ? ["--settings", file] : [];
}

// /switch <account>: a session started here asks its launcher, through the file
// named in its environment, to carry on as another account.
const switchFile = () => path.join(appHome(), "switch", `${process.pid}.json`);
export function requestSwitch(to) {
  const file = process.env.MULTI_CLAWD_SWITCH;
  if (!file) throw new Error("This Claude Code wasn't started with claude or claude-<name>, so it can't switch accounts.");
  fs.writeFileSync(file, JSON.stringify({ to }));
}

// Runs Claude Code once as `account`. Resolves { code } when it exits on its
// own, { limit } after ending it because the session hit its usage limit, or
// { switched } after ending it because the session asked for another account.
function runOnce(account, args, { watch, cwd }) {
  return new Promise((resolve) => {
    const asks = switchFile();
    fs.mkdirSync(path.dirname(asks), { recursive: true });
    fs.rmSync(asks, { force: true });
    const env = { ...process.env, MULTI_CLAWD_ONE: account, MULTI_CLAWD_SWITCH: asks };
    if (account === "main") delete env.CLAUDE_CONFIG_DIR;
    else env.CLAUDE_CONFIG_DIR = configDir(account);
    let child;
    try {
      // the terminal itself, untouched: Claude Code's screen, colors, resizing and Ctrl+C work as without multi-clawd
      child = spawnClaude([...accountSettings(account), ...args], { cwd, env, stdio: "inherit", windowsHide: !process.stdout.isTTY });
    } catch (error) {
      say(`${c.red("✗")} ${error.message}`);
      return resolve({ code: 1 });
    }
    let switched = null;
    const asked = setInterval(() => {
      let to;
      try {
        to = JSON.parse(fs.readFileSync(asks, "utf8")).to;
      } catch {
        return;
      }
      fs.rmSync(asks, { force: true });
      if (!to || switched) return;
      switched = { to, sessionId: sessionOf(account, child.pid) };
      stop(child);
    }, Number(process.env.MULTI_CLAWD_WATCH_MS) || 400);
    let limit = null;
    const unwatch = watch
      ? watchTranscripts(path.join(configDir(account), "projects", projectKey(cwd)), () => sessionOf(account, child.pid), (hit) => {
          limit = hit;
          stop(child);
        })
      : () => {};
    child.on("error", (error) => {
      unwatch();
      clearInterval(asked);
      say(`${c.red("✗")} Couldn't start Claude Code: ${error.message}`);
      resolve({ code: 1 });
    });
    child.on("exit", (code, signal) => {
      unwatch();
      clearInterval(asked);
      fs.rmSync(asks, { force: true });
      resolve(switched ? { switched } : limit ? { limit } : { code: code ?? (signal ? 1 : 0) });
    });
  });
}

// put the terminal back the way a shell expects it after Claude Code was ended mid-screen
const resetTerminal = () => process.stdout.isTTY && process.stdout.write("\x1b[0m\x1b[?25h\x1b[?2004l\x1b[?1004l\x1b[?1000l\x1b[?1006l\r\n");

async function waitUntil(until, line) {
  const tty = process.stderr.isTTY;
  if (!tty) say(`${line} · waiting until ${clock(until)}`);
  while (Date.now() < until) {
    if (tty) process.stderr.write(`\r\x1b[K${line} · ${countdown(until - Date.now())}`);
    await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(0, until - Date.now()))));
  }
  if (tty) process.stderr.write("\r\x1b[K");
}

// `claude ...`: forced = the account to start on (null: the one with the most usage left).
// before(account) runs before each start (to sync a profile's setup).
// A terminal opened by a command inside a Claude Code session (a new Windows Terminal tab, say) inherits
// that session's tool environment: CLAUDECODE, its config folder, NO_COLOR=1, GIT_EDITOR=true. Typed there,
// `claude` would think it runs inside a session (no account switching) and draw without colors. A real
// terminal on both ends means a person typed it, so drop what leaked.
export function dropLeakedSession(env, tty) {
  if (!tty || !env.CLAUDECODE) return env;
  const out = { ...env };
  for (const key of Object.keys(out)) {
    if (key === "CLAUDECODE" || key.startsWith("CLAUDE_CODE_") || key.startsWith("MULTI_CLAWD_ONE") || key === "MULTI_CLAWD_SWITCH" ||
      ["CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CONFIG_DIR", "NO_COLOR"].includes(key)) delete out[key];
  }
  if (out.GIT_EDITOR === "true") delete out.GIT_EDITOR;
  return out;
}

// Claude Code never keeps trust for the home folder, so every start there, and every restart after a
// limit or /switch, would stop at its "trust this folder" screen. A session started there runs in this
// stand-in instead (MULTI_CLAWD_HOME_STANDIN, else C:\clay): null when `dir` isn't home or there is none.
export function homeStandIn(dir) {
  if (!samePlace(dir, home())) return null;
  const standIn = process.env.MULTI_CLAWD_HOME_STANDIN || (isWindows ? "C:\\clay" : null);
  return standIn && isDir(standIn) && !samePlace(standIn, dir) ? standIn : null;
}
const isDir = (dir) => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

// The chat `args` resume (--resume <id>, or -c: the newest one in either folder) copied from folder
// `from` to `to` on every account that has it, same id; returns the args, -c turned into --resume <that
// id> and relative paths given to flags made full (they meant `from`).
const PATH_FLAGS = new Set(["--add-dir", "--mcp-config", "--settings"]);
function bringChat(args, names, from, to) {
  args = args.map((a, i) => (PATH_FLAGS.has(args[i - 1]) && !path.isAbsolute(a) && fs.existsSync(path.resolve(from, a)) ? path.resolve(from, a) : a));
  const cont = args.findIndex((a) => a === "-c" || a === "--continue");
  if (cont >= 0) {
    const newest = names.flatMap((n) => [latestChat(n, from), latestChat(n, to)]).filter(Boolean).sort((a, b) => b.mtime - a.mtime)[0];
    args = newest ? args.flatMap((a, i) => (i === cont ? ["--resume", newest.id] : [a])) : args.filter((_, i) => i !== cont);
  }
  const at = args.findIndex((a) => a === "--resume" || a === "-r");
  const id = at >= 0 && args[at + 1] && !args[at + 1].startsWith("-") ? args[at + 1] : null;
  for (const account of id ? names : []) {
    try {
      copyChat({ account, from, to, id });
    } catch {}
  }
  return args;
}

export async function launch({ forced = null, args = [], before = () => {} }) {
  let cwd = process.cwd();
  const names = accounts();
  const clean = dropLeakedSession(process.env, Boolean(process.stdin.isTTY && process.stdout.isTTY));
  if (clean !== process.env) {
    for (const key of Object.keys(process.env)) if (!(key in clean)) delete process.env[key];
  }
  // inside a Claude Code session (its shell, an agent): plain `claude` stays on
  // that session's account, as it did before; a config folder that's none of
  // the accounts' is left as it is
  if (!forced && (process.env.CLAUDECODE || process.env.MULTI_CLAWD_ONE || process.env.MULTI_CLAWD_AGENT)) {
    const dir = process.env.CLAUDE_CONFIG_DIR;
    forced = dir ? names.find((n) => samePlace(configDir(n), dir)) : "main";
    if (!forced) return passThrough(args, cwd, { ...process.env });
  }
  if (!isSession(args)) {
    const account = forced || "main";
    const env = { ...process.env };
    if (account === "main") delete env.CLAUDE_CONFIG_DIR;
    else env.CLAUDE_CONFIG_DIR = configDir(account);
    return passThrough(args, cwd, env);
  }
  // the plan's model for chats, unless you named one; never one the plan rules out
  const plan = readPlan();
  const model = args.find((a, i) => a.startsWith("--model=") || args[i - 1] === "--model");
  const asked = model?.startsWith("--model=") ? model.slice(8) : model;
  if (asked && !allowedModel(asked, plan)) {
    say(`${c.red("✗")} The usage plan rules out ${asked} (models.never).`);
    return 1;
  }
  const fb = args.find((a, i) => a.startsWith("--fallback-model=") || args[i - 1] === "--fallback-model");
  const fallback = fb?.startsWith("--fallback-model=") ? fb.slice(17) : fb;
  if (fallback && !allowedModel(fallback, plan)) {
    say(`${c.red("✗")} The usage plan rules out ${fallback} (models.never).`);
    return 1;
  }
  if (!asked && plan?.models?.chat && allowedModel(plan.models.chat, plan)) args = ["--model", plan.models.chat, ...args];
  const standIn = homeStandIn(cwd);
  if (standIn) {
    args = bringChat(args, names, cwd, standIn);
    cwd = standIn;
    say(c.dim(`continuing in ${standIn} (home folder can't stay trusted)`));
  }
  let account = forced;
  const at = args.findIndex((a) => a === "--resume" || a === "-r");
  const resumed = at >= 0 && args[at + 1] && !args[at + 1].startsWith("-") ? args[at + 1] : null;
  if (!account) {
    const usage = await usageOf(names);
    // a resumed chat stays on the account it is marked with while that one has usage left
    const owner = resumed && chatOwner({ dir: cwd, id: resumed, accounts: names });
    account = owner && !limitedUntil(usage[owner]) ? owner : pickChatAccount(names, usage, plan);
  }
  if (process.env.MULTI_CLAWD_VERBOSE) say(`${c.dim("claude on")} ${badge(account)}`);
  // moving needs the terminal: a -p run with a piped prompt can't be replayed
  const watch = Boolean(process.env.MULTI_CLAWD_ONE_WATCH) || (process.stdin.isTTY && process.stdout.isTTY && !isPrint(args));

  // Ctrl+C belongs to Claude Code; the launcher only stops for it while it waits
  let waiting = false;
  process.on("SIGINT", () => waiting && process.exit(130));
  let runArgs = args;
  if (resumed) {
    // resuming a chat another login holds would stop at Claude Code's "belongs to another account" screen
    let id = resumed;
    try {
      id = claimChat({ account, dir: cwd, id: resumed, accounts: names });
    } catch {}
    runArgs = args.map((a, i) => (i === at + 1 ? id : a));
  }
  const limitedAt = {}; // account -> when its limit lifts, as Claude Code said
  for (;;) {
    before(account);
    const result = await runOnce(account, runArgs, { watch, cwd });
    if (result.switched) {
      resetTerminal();
      const { to, sessionId } = result.switched;
      let resume = sessionId;
      if (to !== account && sessionId) {
        try {
          resume = moveChat({ from: account, to, dir: cwd, id: sessionId, fork: true });
        } catch {}
      }
      say(`${c.cyan("→")} ${badge(to)} ${c.dim(`(switched from ${labelOf(account)})`)}`);
      runArgs = resume ? [...keptFlags(args), "--resume", resume] : keptFlags(args);
      account = to;
      continue;
    }
    if (!result.limit) return result.code;
    resetTerminal();
    const { sessionId, resetsAt } = result.limit;
    const from = account;
    limitedAt[from] = resetsAt || Date.now() + 5 * 3600 * 1000;
    // remember it for the next `claude` too, until the hub has fresh figures
    const known = readUsage(from).usage || {};
    writeUsage(from, { ...known, five_hour: { ...(known.five_hour || {}), used_percentage: 100, resets_at: limitedAt[from] / 1000 } });

    const usage = await usageOf(names);
    const until = (n) => Math.max(limitedUntil(usage[n]), limitedAt[n] > Date.now() ? limitedAt[n] : 0);
    let next = names.filter((n) => n !== from && !until(n));
    if (next.length) {
      next = pickChatAccount(next, usage, plan);
      say(`${c.cyan("→")} ${badge(next)} ${c.dim(`(${labelOf(from)} at limit, resets ${clock(limitedAt[from])})`)}`);
    } else {
      // every account is out: wait for the first reset, then go on there
      const soonest = [...names].sort((a, b) => until(a) - until(b))[0];
      const lifts = until(soonest);
      const resets = names.map((n) => `${labelOf(n)} resets ${clock(until(n))}`).join(", ");
      waiting = true;
      await waitUntil(Number.isFinite(lifts) ? lifts + 5000 : Date.now() + 15 * 60 * 1000, `${c.yellow("All accounts at limit")} ${c.dim(`(${resets})`)}`);
      waiting = false;
      delete limitedAt[soonest];
      next = soonest;
      say(`${c.cyan("→")} ${badge(next)} ${c.dim("(usage is back)")}`);
    }
    let resume = sessionId;
    if (next !== from) {
      try {
        resume = moveChat({ from, to: next, dir: cwd, id: sessionId, fork: true });
      } catch {}
    }
    const message =
      next === from
        ? "Usage limit has reset. Carry on where you left off."
        : `Usage moved from ${labelOf(from)} to ${labelOf(next)} (${labelOf(from)} hit its usage limit). Carry on where you left off.`;
    runArgs = [...keptFlags(args), "--resume", resume, message];
    account = next;
  }
}

function passThrough(args, cwd, env) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnClaude(args, { cwd, env, stdio: "inherit", windowsHide: !process.stdout.isTTY });
    } catch (error) {
      say(`${c.red("✗")} ${error.message}`);
      return resolve(1);
    }
    process.on("SIGINT", () => {});
    child.on("error", (error) => {
      say(`${c.red("✗")} Couldn't start Claude Code: ${error.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}
