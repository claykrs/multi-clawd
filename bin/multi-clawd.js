#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import * as chat from "../src/chat.js";
import { doctor } from "../src/doctor.js";
import { appHome, binDir, codeDir, desktopDir, findDesktop, isMac, isWindows, samePlace } from "../src/paths.js";
import * as profiles from "../src/profiles.js";
import * as registry from "../src/registry.js";
import { addToPath, removeFromPath, removeShims, shimNames, writeOneShims } from "../src/shims.js";
import * as one from "../src/one.js";
import { c, hex, pick, table } from "../src/ui.js";
import * as repos from "../src/repo.js";
const { sameDir } = repos;
import * as crew from "../src/crew.js";
import { readPlan } from "../src/plan.js";
import { moveChat } from "../src/chats.js";
import { parseLine, runAgent } from "../src/agent.js";
import { LEAD_PROMPT, serve } from "../src/mcp.js";
import { migrateFromClaudeAlts } from "../src/migrate.js";
import { removeShortcut } from "../src/windows.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version;

const HELP = `${c.bold("multi-clawd")} ${c.dim(`v${version}`)} · several Claude accounts side by side, and a crew of agents

${c.bold("Accounts")}
  multi-clawd                  pick an account and open Claude Code or Claude Desktop
  multi-clawd add ${c.cyan("<name>")}       new profile: its own sign-in for Claude Code and Claude Desktop
      --code-only              only Claude Code
      --desktop-only           only Claude Desktop
      --fresh                  don't bring your settings, skills, plugins and MCP servers
  multi-clawd login ${c.cyan("<name>")}     sign a profile in to Claude Code (add offers this right away)
  multi-clawd list             every account and who it's signed in as
  multi-clawd open ${c.cyan("<name>")}      start Claude Desktop as that profile
  multi-clawd run ${c.cyan("<name>")} ...   start Claude Code as that profile (same as claude-<name>)
  multi-clawd claude ...       start Claude Code on the account with the most usage left
  multi-clawd one on|off       make ${c.cyan("claude")} do that, and move a session to another account at its limit
  multi-clawd label ${c.cyan("<account> <name>")}  call an account by another name, with a claude-<name> command
  multi-clawd move ${c.cyan("<name>")}      continue this folder's latest chat on another account
  /switch ${c.cyan("<name>")}               inside Claude Code: this chat goes on as that account, in the same window
      --from ${c.cyan("<name>")}             the account the chat is on now (default: main)

${c.bold("A crew of agents")} ${c.dim("(inside a git repo)")}
  In any Claude Code chat, run ${c.cyan("/multi-clawd")} or say "use my team": that chat leads.
  multi-clawd goal ${c.cyan('"..."')}       no chat: a lead works on the goal until it's done (--as <name>)
  multi-clawd crew             every task handed out, how it's going, and the lead's handoff note
  multi-clawd watch ${c.cyan("<id>")}       follow one agent's work live
  multi-clawd clean            remove finished agents' worktrees and branches (--all: every one)

${c.bold("Upkeep")}
  multi-clawd doctor [--fix]   find and repair broken shortcuts, commands and account mix-ups
  multi-clawd remove ${c.cyan("<name>")}    delete a profile and its data (--keep-data to keep it)
  multi-clawd uninstall        remove every command, shortcut and /multi-clawd (--delete-data too)

Each profile also gets terminal commands: ${c.cyan("claude-<name>")} and ${c.cyan("claude-<name>-desktop")}.
${c.dim(`Data: ${appHome()}`)}`;

async function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const positional = rest.filter((a) => !a.startsWith("--"));
  if (command === "badge") return badge();
  if (command !== "mcp" && command !== "_agent") {
    const moved = migrateFromClaudeAlts();
    if (moved) ok(`Moved your profiles from ${moved.old} to ${moved.now} and rebuilt their commands and shortcuts.
`);
  }
  // (`claude -p` output stays clean)
  const quiet = command === "claude" && !process.stdout.isTTY;
  if (!["mcp", "_agent", "uninstall", "doctor", "badge"].includes(command) && !quiet && !process.env.MULTI_CLAWD_NO_CHAT_SETUP) setUpChats();
  switch (command) {
    case undefined:
      return process.stdin.isTTY && process.stdout.isTTY ? picker() : console.log(HELP);
    case "add":
      return add(positional[0], flags);
    case "login":
      return login(positional[0]);
    case "list":
    case "ls":
      return list();
    case "open":
      return open(positional[0]);
    case "run":
      return run(rest[0], rest.slice(1));
    case "claude":
      return startClaude(null, rest);
    case "one":
      return oneSwitch(positional[0]);
    case "label":
      return label(positional[0], positional[1]);
    case "goal":
      return goal(rest);
    case "move":
      return move(rest, flags);
    case "switch":
      return switchTo(rest);
    case "clean":
      return clean(flags);
    case "lead":
      throw new Error(`The lead now lives in your chats: run /multi-clawd in any Claude Code chat. For unattended work: multi-clawd goal "..."`);
    case "crew":
      return crewList();
    case "watch":
      return watch(positional[0]);
    case "mcp":
      return serve();
    case "_agent":
      return runAgent(positional[0]);
    case "doctor":
      return runDoctor(flags.has("--fix"));
    case "remove":
    case "rm":
      return remove(positional[0], flags);
    case "uninstall":
      return uninstall(flags);
    case "--version":
    case "-v":
      return console.log(version);
    case "help":
    case "--help":
    case "-h":
      return console.log(HELP);
    default:
      throw new Error(`Unknown command "${command}". See: multi-clawd help`);
  }
}

const ok = (text) => console.log(`${c.green("✓")} ${text}`);
const accountColor = (name) => registry.load().profiles[name]?.color || "#d97757";
// 75000 -> "1m 15s"
function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// keep /multi-clawd and the crew tools current in every Claude Code setup
function setUpChats() {
  const fresh = [];
  for (const setup of chat.setups()) {
    const missing = chat.problems(setup);
    if (!missing.length) continue;
    try {
      chat.install(setup);
      if (missing.some((m) => !m.includes("out of date"))) fresh.push(setup.lead);
    } catch (error) {
      console.log(`${c.yellow("!")} Couldn't set up /multi-clawd for ${setup.lead}: ${error.message}`);
    }
  }
  if (fresh.length) {
    ok(`Set up ${c.cyan("/multi-clawd")} in Claude Code (${fresh.join(", ")}). In a new chat, run it or say "use my team".
`);
  }
}

// your normal Claude plus every profile, for the picker
function accounts() {
  const app = findDesktop();
  const main = { name: "main", main: true, color: "#d97757", code: true, desktop: Boolean(app) };
  main.account = profiles.mainAccount();
  const rest = profiles.list().map((p) => ({ ...p, account: p.code ? p.account.email || null : null }));
  return [main, ...rest];
}

async function picker() {
  const items = accounts();
  if (items.length === 1) {
    console.log(`No profiles yet. Make one with: ${c.cyan("multi-clawd add <name>")}\n`);
    return console.log(HELP);
  }
  const choice = await pick(items);
  if (choice.cancelled) return;
  const { item, app } = choice;
  if (app === "desktop") return open(item.main ? null : item.name);
  return run(item.main ? null : item.name, []);
}

async function add(name, flags) {
  const result = profiles.add(name, {
    code: !flags.has("--desktop-only"),
    desktop: !flags.has("--code-only"),
    copySetup: !flags.has("--fresh"),
  });
  const { profile } = result;
  ok(`Created profile ${hex(profile.color)(c.bold(name))}.`);
  if (profile.copied.length) console.log(c.dim(`  Brought over from your normal setup: ${profile.copied.join(", ")}.`));
  for (const note of result.notes) console.log(`${c.yellow("!")} ${note}`);
  if (result.pathChanged) console.log(`${c.yellow("!")} Added ${binDir()} to your PATH. Open a new terminal to use the commands.`);

  // sign in straight away: the one step only you can do
  const interactive = process.stdin.isTTY && process.stdout.isTTY && !flags.has("--no-login");
  if (profile.code && interactive && (await yes(`\nSign ${name} in to Claude Code now? It opens your browser.`))) {
    await login(name);
  } else if (profile.code) {
    console.log(`\nSign in when you're ready: ${c.cyan(`multi-clawd login ${name}`)}`);
  }
  if (profile.desktop) {
    const where = result.shortcut ? ` or Start menu › Claude ${name.toUpperCase()}` : "";
    console.log(`Claude Desktop as ${name}: ${c.cyan(`claude-${name}-desktop`)}${where} ${c.dim("(sign in there once)")}`);
  }
}

// Signs a profile's Claude Code in, in the browser, then checks it's really a
// different account: a browser already signed in to your main account would
// quietly sign the profile in as that one too.
async function login(name) {
  if (!name) throw new Error("Which profile? For example: multi-clawd login work");
  const profile = needProfile(name);
  if (!profile.code) throw new Error(`Profile "${name}" has no Claude Code part.`);
  const main = profiles.mainAccount();
  console.log(c.dim(`  Sign in with the account ${name} should use${main ? `, not ${main}` : ""}. If your browser is already`));
  console.log(c.dim("  signed in to Claude as that one, sign out there first or open the link in a private window.\n"));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: codeDir(name) };
  const code = await new Promise((resolve) => {
    const child = spawn(one.claudeLine(["auth", "login"]), { env, stdio: "inherit", shell: true });
    child.on("exit", (c) => resolve(c ?? 1));
    child.on("error", () => resolve(1));
  });
  const { email } = profiles.codeAccount(codeDir(name));
  if (code !== 0 || !email) {
    console.log(`${c.yellow("!")} ${name} isn't signed in. Try again with: ${c.cyan(`multi-clawd login ${name}`)}`);
    process.exitCode = 1;
    return;
  }
  const same = [["main", main], ...profiles.list().filter((p) => p.name !== name).map((p) => [p.name, p.account?.email])].find(
    ([, other]) => other && other.toLowerCase() === email.toLowerCase(),
  );
  if (same) {
    console.log(`${c.red("✗")} ${name} is signed in as ${email}, the same account as ${c.bold(same[0])}.`);
    console.log(c.dim(`  Sign out of Claude in your browser, then run: multi-clawd login ${name}`));
    process.exitCode = 1;
    return;
  }
  ok(`${hex(profile.color)(c.bold(name))} is signed in as ${email}. The crew can use it now.`);
}

async function yes(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} ${c.dim("[Y/n]")} `)).trim();
  rl.close();
  return !answer || /^y(es)?$/i.test(answer);
}

function list() {
  const all = profiles.list();
  const rows = [[c.dim("account"), c.dim("Claude Code"), c.dim("Claude Desktop"), c.dim("commands")]];
  const main = profiles.mainAccount();
  rows.push([`${hex("#d97757")("●")} main`, main || c.dim("not signed in"), findDesktop() ? "your normal app" : c.dim("—"), c.dim("claude")]);
  for (const p of all) {
    const code = !p.code ? c.dim("—") : p.account.signedIn ? p.account.email || "signed in" : c.yellow("not signed in");
    const desktop = !p.desktop ? c.dim("—") : p.desktopUsed ? "set up" : c.yellow("not opened yet");
    rows.push([`${hex(p.color)("●")} ${p.name}`, code, desktop, c.dim(shimNames(p.name, p).join(", "))]);
  }
  console.log(table(rows));
  if (all.length === 0) console.log(`\nAdd another account with: ${c.cyan("multi-clawd add <name>")}`);
}

// Claude Code's status line: which account this is and, in a project with a
// crew, how its tasks stand. Claude Code sends the session's details on stdin.
function badge() {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const name = dir ? Object.keys(registry.load().profiles).find((n) => sameDir(codeDir(n), dir)) || path.basename(dir) : "main";
  let cwd = process.cwd();
  let usage = "", model = "";
  try {
    const session = JSON.parse(fs.readFileSync(0, "utf8"));
    cwd = session.workspace?.current_dir || session.cwd || cwd;
    // The hub (localhost:31337) shows these as usage percentages.
    const pct = (n) => (n == null ? null : (n >= 90 ? c.red : n >= 70 ? c.yellow : c.green)(`${Math.round(n)}%`));
    const u = [session.rate_limits?.five_hour?.used_percentage, session.rate_limits?.seven_day?.used_percentage].map(pct);
    if (u[0]) usage = u[1] ? `${u[0]}/${u[1]}` : u[0];
    model = session.model?.display_name || "";
    if (session.rate_limits) {
      const cache = path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Local"), "multi-clawd", "cache");
      fs.mkdirSync(cache, { recursive: true });
      fs.writeFileSync(path.join(cache, `usage-${name}.json`), JSON.stringify(session.rate_limits));
    }
  } catch {}
  const parts = [`${hex(accountColor(name))("●")} ${c.bold(one.labelOf(name))}${usage && " " + usage}`];
  if (model) parts.push(c.dim(model));
  const repo = repos.repoAt(cwd);
  if (repo) {
    const tasks = crew.listTasks(repo);
    const running = tasks.filter((t) => t.status === "running").length;
    const review = tasks.filter((t) => t.status === "done").length;
    const crewText = [running && `${running} running`, review && `${review} to review`].filter(Boolean).join(", ");
    if (crewText) parts.push(`${c.cyan("crew")} ${crewText}`);
  }
  process.stdout.write(parts.join(c.dim(" · ")));
}

function needProfile(name) {
  if (!name) throw new Error("Which profile? See: multi-clawd list");
  const profile = registry.load().profiles[name];
  if (!profile) throw new Error(`No profile "${name}". See: multi-clawd list`);
  return profile;
}

// name null = your normal Claude Desktop
function open(name) {
  if (name) {
    const profile = needProfile(name);
    if (!profile.desktop) throw new Error(`Profile "${name}" has no Claude Desktop part.`);
  }
  const app = findDesktop();
  if (!app) throw new Error("Claude Desktop isn't installed.");
  if (name) profiles.syncDesktop(name);
  const args = name ? [`--user-data-dir=${desktopDir(name)}`] : [];
  const child = isMac
    ? spawn("open", ["-n", "-a", app.exe, ...(args.length ? ["--args", ...args] : [])], { detached: true, stdio: "ignore" })
    : spawn(app.exe, args, { detached: true, stdio: "ignore" });
  child.unref();
  ok(`Opened Claude Desktop${name ? ` as ${c.bold(name)}` : ""}.`);
}

// name null or "main" = your normal Claude Code; an account's label works too
function run(name, args) {
  const account = name ? one.accountNamed(name) : "main";
  if (!account) needProfile(name);
  if (account !== "main" && !needProfile(account).code) throw new Error(`Profile "${account}" has no Claude Code part.`);
  return startClaude(account, args);
}

// Claude Code in this terminal through one Claude (see one.js): on `forced`,
// or (null) on the account with the most usage left
async function startClaude(forced, args) {
  // two accounts in one folder edit the same files: say so
  const repo = repos.repoAt(process.cwd());
  let forget = null;
  const before = (account) => {
    if (repo && !forget) {
      const others = repos.othersHere(repo, repo.top, account);
      if (others.length) {
        const names = [...new Set(others.map((s) => s.profile))].join(" and ");
        console.log(`${c.yellow("!")} ${c.bold(names)} ${others.length > 1 ? "are" : "is"} already working in this folder.`);
        console.log(c.dim("  Two sessions here edit the same files. To work in parallel, run /multi-clawd in one of them and let it hand out tasks.\n"));
      }
      forget = repos.recordSession(repo, account, repo.top);
    }
    profiles.autoSync(account === "main" ? null : account);
  };
  const code = await one.launch({ forced, args, before });
  forget?.();
  process.exit(code);
}

// multi-clawd one on|off: whether `claude` is one Claude
function oneSwitch(state) {
  if (state !== "on" && state !== "off") throw new Error("multi-clawd one on, or multi-clawd one off");
  const reg = registry.load();
  reg.one = state === "on";
  registry.save(reg);
  writeOneShims();
  if (state === "off") return ok(`${c.cyan("claude")} is plain Claude Code again.`);
  const moved = addToPath({ first: true });
  ok(`${c.cyan("claude")} now starts on the account with the most usage left (real Claude Code: ${one.realClaude().file || one.realClaude().line}).`);
  if (moved) console.log(`${c.yellow("!")} Put ${binDir()} first in your PATH. Open a new terminal to use it.`);
}

// multi-clawd label <account> <name>: call main "john", with a claude-john command
function label(account, name) {
  if (!account || !name) throw new Error("For example: multi-clawd label main john");
  const reg = registry.load();
  if (account !== "main" && !needProfile(account).code) throw new Error(`Profile "${account}" has no Claude Code part.`);
  if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(name)) throw new Error(`"${name}" isn't a valid name. Use lowercase letters, digits and dashes.`);
  const taken = Object.entries(reg.labels || {}).find(([a, l]) => l === name && a !== account);
  if (taken || (name !== account && (reg.profiles[name] || name === "main"))) throw new Error(`"${name}" is already an account's name.`);
  reg.labels = { ...reg.labels, [account]: name };
  registry.save(reg);
  writeOneShims();
  ok(`${account} is ${c.bold(name)}: ${c.cyan(`claude-${name}`)} starts Claude Code as it.`);
}

function needRepo() {
  const repo = repos.repoAt(process.cwd());
  if (!repo) throw new Error("This isn't a git repository. Run it inside the project you want to share.");
  return repo;
}

// ---- lead and agents ----

const GOAL_RULES = `

Work on this until it's completely done, without asking the user anything: nobody will answer. Use your crew for parts that can run in parallel, review and test everything, merge what's good, and finish with a short report of what was done and anything left over.`;

async function goal(rest) {
  if (rest.some((a) => a === "--help" || a === "-h")) {
    return console.log(`multi-clawd goal "..." [--as <name>]\n  A lead works on the goal in this repo until it's done, with no chat. --as picks the leading account (default: main; with a usage plan, an account the plan lets background work use).`);
  }
  let as = null;
  let text = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--as") {
      if (!rest[i + 1]) throw new Error("Which profile? For example: multi-clawd goal \"...\" --as work");
      as = one.accountNamed(rest[++i]) || rest[i];
    }
    else if (rest[i].startsWith("-")) throw new Error(`Unknown option "${rest[i]}". See: multi-clawd goal --help`);
    else if (text === null) text = rest[i];
    else throw new Error(`Put the goal in quotes: multi-clawd goal "add a shop with tests"`);
  }
  if (!text) throw new Error(`What should the crew do? For example: multi-clawd goal "add a shop with tests"`);
  const repo = needRepo();
  // the lead is background work too: with a usage plan, an account within it
  as ||= readPlan() ? crew.pickAccount(repo, {}) : "main";
  const env = { ...process.env };
  if (as === "main") delete env.CLAUDE_CONFIG_DIR;
  else {
    const profile = needProfile(as);
    if (!profile.code) throw new Error(`Profile "${as}" has no Claude Code part.`);
    env.CLAUDE_CONFIG_DIR = codeDir(as);
  }
  const agents = crew.accounts();
  console.log(`${hex(accountColor(as))("●")} ${c.bold(as)} leads ${c.bold(repo.name)} ${c.dim(`· agents run on: ${agents.join(", ")}`)}`);
  if (agents.length === 1) console.log(c.dim("  Agents share this account's usage. Add another account with: multi-clawd add <name>"));
  console.log("");

  // the crew tools are this account's "crew" MCP server, set up at startup
  const dir = path.join(repo.common, "multi-clawd");
  fs.mkdirSync(dir, { recursive: true });
  const promptFile = path.join(dir, "lead-prompt.md");
  fs.writeFileSync(promptFile, LEAD_PROMPT);
  const q = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  const args = ["--append-system-prompt-file", promptFile, "--allowedTools", "mcp__crew", "-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"];
  const child = spawn(one.claudeLine(args.map(q)), { cwd: repo.top, env, stdio: ["pipe", "pipe", "inherit"], shell: true });
  child.stdin.end(text + GOAL_RULES);
  let buffer = "";
  let final = null;
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const event = parseLine(buffer.slice(0, i).trim());
      buffer = buffer.slice(i + 1);
      if (event.tool) console.log(c.dim(`  → ${event.tool}`));
      if (event.text) console.log(event.text);
      if (event.final !== undefined) final = event;
    }
  });
  return new Promise((resolve) =>
    child.on("close", (code) => {
      if (final?.error) console.log(`\n${c.red("✗")} ${final.error}`);
      else ok("The lead finished.");
      process.exitCode = code ?? 1;
      resolve();
    }),
  );
}

function crewList() {
  const repo = needRepo();
  const tasks = crew.listTasks(repo);
  if (tasks.length === 0 && !crew.readHandoff(repo)) return console.log(`No crew tasks in ${repo.name} yet. Run ${c.cyan("/multi-clawd")} in a Claude Code chat to start one`);
  const color = accountColor;
  const state = (s) => (s === "running" ? c.green(s) : s === "to review" ? c.cyan(s) : s === "merged" ? c.dim(s) : s === "failed" ? c.red(s) : c.yellow(s));
  console.log(
    table([
      [c.dim("task"), c.dim("agent"), c.dim("state"), c.dim("time"), c.dim("what")],
      ...tasks.map((t) => {
        const kind = [t.agentType, t.model].filter(Boolean).join(" · ");
        const end = t.status === "running" ? Date.now() : Date.parse(t.finishedAt || t.turns.at(-1)?.at || t.updatedAt);
        return [t.id, `${hex(color(t.account))("●")} ${t.account}`, state(t.status === "done" ? "to review" : t.status), c.dim(duration(end - Date.parse(t.createdAt))), t.title.slice(0, 60) + (kind ? c.dim(`  ${kind}`) : "") + (t.notes.length ? c.dim(` (${t.notes.at(-1)})`) : "")];
      }),
    ]),
  );
  const handoff = crew.readHandoff(repo);
  if (handoff) {
    const first = handoff.note.split("\n").find((l) => l.trim()) || "";
    console.log(`\n${c.dim(`Handoff note from ${handoff.by || "the lead"}:`)} ${first.length > 72 ? `${first.slice(0, 71)}…` : first}`);
  }
}

async function watch(id) {
  if (!id) throw new Error("Which task? See: multi-clawd crew");
  const repo = needRepo();
  let task = crew.getTask(repo, id);
  console.log(`${c.bold(task.title)} ${c.dim(`· ${task.id} · ${task.account} · ${task.worktree}`)}\n`);
  let offset = 0;
  let partial = "";
  for (;;) {
    try {
      const fd = fs.openSync(crew.logFile(task), "r");
      const size = fs.fstatSync(fd).size;
      if (size > offset) {
        const buf = Buffer.alloc(size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        offset = size;
        partial += buf.toString("utf8");
        const lines = partial.split("\n");
        partial = lines.pop();
        for (const line of lines) {
          if (line.startsWith("=== ")) console.log(c.dim(line));
          else {
            const event = parseLine(line.trim());
            if (event.tool) console.log(c.dim(`  → ${event.tool}`));
            if (event.text && line.trim().startsWith("{")) console.log(event.text);
          }
        }
      }
      fs.closeSync(fd);
    } catch {}
    task = crew.getTask(repo, id);
    if (task.status !== "running" && task.status !== "queued") break;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`\n${task.status === "done" ? c.green("✓") : c.yellow("!")} ${task.id} is ${task.status}.${task.error ? ` ${task.error}` : ""}`);
}

// multi-clawd move <to> [--from <account>] [--id <session>]: continue this
// folder's latest chat on another account
function move(rest, flags) {
  let to = null;
  let from = "main";
  let id = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--from") from = rest[++i];
    else if (rest[i] === "--id") id = rest[++i];
    else if (!rest[i].startsWith("--")) to = rest[i];
  }
  if (!to) throw new Error("Which account should continue the chat? For example: multi-clawd move work");
  for (const name of [to, from]) {
    if (name !== "main" && !needProfile(name).code) throw new Error(`Profile "${name}" has no Claude Code part.`);
  }
  const session = moveChat({ from, to, dir: process.cwd(), id, fork: true });
  ok(`Copied ${from}'s chat to ${c.bold(to)} as ${c.dim(session)}. It stays on ${from} too.`);
  if (flags.has("--no-open")) return console.log(`Continue it with: ${c.cyan(`${to === "main" ? "claude" : `claude-${to}`} --resume ${session}`)}`);
  return run(to, ["--resume", session]);
}

// /switch <name> inside a Claude Code session: it ends and goes on, same chat, as that account
function switchTo(rest) {
  const account = rest[0] && one.accountNamed(rest[0]);
  if (!account) throw new Error("Switch to which account? For example: /switch john");
  if (process.env.MULTI_CLAWD_SWITCH) {
    one.requestSwitch(account);
    return ok(`Switching to ${c.bold(one.labelOf(account))}: this chat goes on there in a moment.`);
  }
  // not started by claude / claude-<name> (the Claude app, an old launcher): nobody can restart this
  // window, so hand the other account a copy of this folder's latest chat and say how to open it
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const from = dir ? crew.accounts().find((n) => samePlace(codeDir(n), dir)) || "main" : "main";
  if (from === account) throw new Error(`This chat is already on ${one.labelOf(account)}.`);
  const id = moveChat({ from, to: account, dir: process.cwd(), fork: true });
  ok(`Copied this chat to ${c.bold(one.labelOf(account))}. This window can't restart itself, so continue it with:`);
  console.log(`  ${c.cyan(`claude-${one.labelOf(account)} --resume ${id}`)}`);
}

async function clean(flags) {
  const repo = needRepo();
  const all = flags.has("--all");
  if (all && !(await confirm("Remove every agent's worktree and branch, including work that was never merged?", flags))) return console.log("Nothing removed.");
  const out = crew.clean(repo, { all });
  const n = (k, one, many) => `${out[k]} ${out[k] === 1 ? one : many}`;
  ok(`Removed ${n("worktrees", "worktree", "worktrees")}, ${n("branches", "branch", "branches")} and ${n("records", "task record", "task records")}.`);
  if (out.kept.length) {
    console.log(c.dim(`  Kept ${out.kept.length} with work that isn't merged: ${out.kept.map((t) => `${t.id} (${t.status})`).join(", ")}.`));
    console.log(c.dim(`  Have the lead merge or discard them, or remove everything with: multi-clawd clean --all`));
  }
}

function runDoctor(fix) {
  const { problems, fixed, desktop } = doctor({ fix });
  console.log(c.dim(`Claude Desktop: ${desktop ? `${desktop.kind} (${desktop.exe})` : "not installed"}`));
  if (problems.length === 0) return ok("Everything looks right.");
  for (const p of problems) {
    const mark = fixed.includes(p) ? c.green("fixed  ") : p.fixable ? c.yellow("fixable") : c.cyan("check  ");
    console.log(`  ${mark} ${p.profile ? `${c.bold(p.profile)}: ` : ""}${p.message}`);
  }
  const left = problems.filter((p) => p.fixable && !fixed.includes(p)).length;
  if (left) console.log(`\nRun ${c.cyan("multi-clawd doctor --fix")} to repair ${left === 1 ? "it" : `those ${left}`}.`);
  if (problems.some((p) => !fixed.includes(p))) process.exitCode = 1;
}

async function confirm(question, flags) {
  if (flags.has("--yes") || flags.has("-y")) return true;
  if (!process.stdin.isTTY) throw new Error("Add --yes to confirm.");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} ${c.dim("[y/N]")} `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function remove(name, flags) {
  needProfile(name);
  const keepData = flags.has("--keep-data");
  const what = keepData ? "its commands and shortcut (data is kept)" : "its sign-ins, chats and settings";
  if (!(await confirm(`Remove profile "${name}" and ${what}?`, flags))) return console.log("Nothing removed.");
  profiles.remove(name, { keepData });
  ok(`Removed ${c.bold(name)}.`);
}

async function uninstall(flags) {
  const deleteData = flags.has("--delete-data");
  const what = deleteData ? "every profile's data, commands and shortcuts" : "every command and shortcut (profile data is kept)";
  if (!(await confirm(`Remove ${what}?`, flags))) return console.log("Nothing removed.");
  for (const name of Object.keys(registry.load().profiles)) {
    removeShims(name);
    if (isWindows) removeShortcut(name);
  }
  for (const setup of chat.setups()) chat.uninstall(setup);
  removeFromPath();
  fs.rmSync(binDir(), { recursive: true, force: true });
  if (deleteData) fs.rmSync(appHome(), { recursive: true, force: true });
  ok(`Done. Then: ${c.cyan("npm uninstall -g multi-clawd")}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`${c.red("✗")} ${error.message}`);
  process.exit(1);
});
