#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import * as chat from "../src/chat.js";
import { doctor } from "../src/doctor.js";
import { appHome, binDir, codeDir, desktopDir, findDesktop, isMac, isWindows } from "../src/paths.js";
import * as profiles from "../src/profiles.js";
import * as registry from "../src/registry.js";
import { removeFromPath, removeShims, shimNames } from "../src/shims.js";
import { c, hex, pick, table } from "../src/ui.js";
import * as team from "../src/team.js";
import * as crew from "../src/crew.js";
import { parseLine, runAgent } from "../src/agent.js";
import { LEAD_PROMPT, serve } from "../src/mcp.js";
import { migrateFromClaudeAlts } from "../src/migrate.js";
import { removeShortcut } from "../src/windows.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version;

const HELP = `${c.bold("multi-clawd")} ${c.dim(`v${version}`)} · one Claude leads, the rest work as its crew

${c.bold("Usage")}
  multi-clawd                  pick an account and open Claude Code or Claude Desktop
  multi-clawd add ${c.cyan("<name>")}       new profile (Claude Code, plus Claude Desktop if installed)
      --code-only              only Claude Code
      --desktop-only           only Claude Desktop
      --fresh                  don't copy your settings, skills, plugins and MCP servers
  multi-clawd list             profiles and which account each is signed in as
  multi-clawd open ${c.cyan("<name>")}      start Claude Desktop as that profile
  multi-clawd run ${c.cyan("<name>")} ...   start Claude Code as that profile (same as claude-<name>)
  multi-clawd sync ${c.cyan("<name>")}      copy your current settings, skills, plugins and MCP servers again

${c.bold("Several accounts, one project")} ${c.dim("(run inside a git repo)")}
  multi-clawd team [names]     give each account its own worktree and open it in a new terminal
      --no-open                just make the worktrees and print how to open them
  multi-clawd status           what each account has done: new commits, uncommitted files
  multi-clawd merge ${c.cyan("<name>")}     bring an account's work into your branch (--remove to clean up after)

${c.bold("One account leads, the others are its agents")} ${c.dim("(run inside a git repo)")}
  multi-clawd lead             chat with a lead that hands tasks to your other accounts
      --as ${c.cyan("<name>")}               which account leads (default: your normal Claude)
      --goal ${c.cyan('"..."')}             no chat: the lead works on the goal until it's done
  multi-clawd crew             every task the lead has handed out, and how it's going
  multi-clawd watch ${c.cyan("<id>")}       follow one agent's work live
  ${c.dim('or, in any Claude Code chat: /multi-clawd, or just say "use my team"')}

  multi-clawd doctor [--fix]   find and repair broken shortcuts, commands, /multi-clawd and account mix-ups
  multi-clawd remove ${c.cyan("<name>")}    delete a profile and its data (--keep-data to keep it)
  multi-clawd uninstall        remove every command and shortcut (--delete-data too)

Each profile also gets terminal commands: ${c.cyan("claude-<name>")} and ${c.cyan("claude-<name>-desktop")}.
${c.dim(`Data: ${appHome()}`)}`;

async function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const positional = rest.filter((a) => !a.startsWith("--"));
  if (command !== "mcp" && command !== "_agent") {
    const moved = migrateFromClaudeAlts();
    if (moved) ok(`Moved your profiles from ${moved.old} to ${moved.now} and rebuilt their commands and shortcuts.
`);
  }
  if (!["mcp", "_agent", "uninstall", "doctor"].includes(command) && !process.env.MULTI_CLAWD_NO_CHAT_SETUP) setUpChats();
  switch (command) {
    case undefined:
      return process.stdin.isTTY && process.stdout.isTTY ? picker() : console.log(HELP);
    case "add":
      return add(positional[0], flags);
    case "list":
    case "ls":
      return list();
    case "open":
      return open(positional[0]);
    case "run":
      return run(rest[0], rest.slice(1));
    case "sync":
      return sync(positional[0]);
    case "team":
      return teamUp(positional, flags);
    case "status":
      return status();
    case "merge":
      return merge(positional[0], flags);
    case "lead":
      return lead(rest);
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
    ok(`Set up ${c.cyan("/multi-clawd")} in Claude Code (${fresh.join(", ")}). In any chat, run it or say "use my team" and that chat leads the crew. Start a new chat to pick it up.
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

function add(name, flags) {
  const result = profiles.add(name, {
    code: !flags.has("--desktop-only"),
    desktop: !flags.has("--code-only"),
    copySetup: !flags.has("--fresh"),
  });
  const { profile } = result;
  ok(`Created profile ${hex(profile.color)(c.bold(name))}.`);
  if (profile.copied.length) console.log(c.dim(`  Copied from your normal setup: ${profile.copied.join(", ")}.`));
  console.log("");
  const rows = [];
  if (profile.code) rows.push(["Claude Code", c.cyan(`claude-${name}`), c.dim("then /login once")]);
  if (profile.desktop) {
    const where = result.shortcut ? ` or Start menu › Claude ${name.toUpperCase()}` : "";
    rows.push(["Claude Desktop", c.cyan(`claude-${name}-desktop`) + where, c.dim("sign in once")]);
  }
  console.log(
    table(rows)
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n"),
  );
  for (const note of result.notes) console.log(`\n${c.yellow("!")} ${note}`);
  if (result.pathChanged) {
    console.log(`\n${c.yellow("!")} Added ${binDir()} to your PATH. Open a new terminal to use the commands.`);
  }
}

function list() {
  const all = profiles.list();
  if (all.length === 0) return console.log(`No profiles yet. Make one with: ${c.cyan("multi-clawd add <name>")}`);
  const rows = [[c.dim("profile"), c.dim("Claude Code"), c.dim("Claude Desktop"), c.dim("commands")]];
  const main = profiles.mainAccount();
  rows.push([`${hex("#d97757")("●")} main`, main || c.dim("not signed in"), findDesktop() ? "your normal app" : c.dim("—"), c.dim("claude")]);
  for (const p of all) {
    const code = !p.code ? c.dim("—") : p.account.signedIn ? p.account.email || "signed in" : c.yellow("not signed in");
    const desktop = !p.desktop ? c.dim("—") : p.desktopUsed ? "set up" : c.yellow("not opened yet");
    rows.push([`${hex(p.color)("●")} ${p.name}`, code, desktop, c.dim(shimNames(p.name, p).join(", "))]);
  }
  console.log(table(rows));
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
  const args = name ? [`--user-data-dir=${desktopDir(name)}`] : [];
  const child = isMac
    ? spawn("open", ["-n", "-a", app.exe, ...(args.length ? ["--args", ...args] : [])], { detached: true, stdio: "ignore" })
    : spawn(app.exe, args, { detached: true, stdio: "ignore" });
  child.unref();
  ok(`Opened Claude Desktop${name ? ` as ${c.bold(name)}` : ""}.`);
}

// name null or "main" = your normal Claude Code
async function run(name, args) {
  if (name === "main") name = null;
  const env = { ...process.env };
  if (name) {
    const profile = needProfile(name);
    if (!profile.code) throw new Error(`Profile "${name}" has no Claude Code part.`);
    env.CLAUDE_CONFIG_DIR = codeDir(name);
  } else {
    delete env.CLAUDE_CONFIG_DIR;
  }

  // two accounts in one folder edit the same files: notice, and offer a worktree
  let cwd = process.cwd();
  let forget = null;
  const repo = team.repoAt(cwd);
  if (repo) {
    const who = name || "main";
    const others = team.othersHere(repo, repo.top, who);
    if (others.length) {
      const names = [...new Set(others.map((s) => s.profile))].join(" and ");
      console.log(`${c.yellow("!")} ${c.bold(names)} ${others.length > 1 ? "are" : "is"} already working in this folder.`);
      console.log(c.dim("  Two accounts here would edit the same files and undo each other's work."));
      const choice = await ask(
        `  ${c.cyan("w")} work in ${who}'s own worktree (recommended)   ${c.cyan("s")} share this folder anyway   ${c.cyan("c")} cancel`,
        "w",
      );
      if (choice === "c") return;
      if (choice === "w") {
        const tree = team.ensureWorktree(repo, who);
        const sub = path.relative(repo.top, cwd);
        cwd = path.join(tree.dir, sub && !sub.startsWith("..") ? sub : "");
        if (!fs.existsSync(cwd)) cwd = tree.dir;
        ok(`${tree.created ? "Made" : "Using"} ${c.bold(who)}'s worktree ${c.cyan(tree.dir)} on branch ${c.cyan(tree.branch)}.`);
        console.log(c.dim(`  Bring the work back later with: multi-clawd merge ${who}\n`));
      }
    }
    const here = team.repoAt(cwd);
    forget = team.recordSession(here, who, here.top);
  }

  // on Windows `claude` may be claude.cmd, which needs a shell
  const quote = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  const child = isWindows
    ? spawn(["claude", ...args.map(quote)].join(" "), { cwd, env, stdio: "inherit", shell: true })
    : spawn("claude", args, { cwd, env, stdio: "inherit" });
  // Ctrl+C belongs to Claude Code; this process just waits for it
  process.on("SIGINT", () => {});
  child.on("exit", (code) => {
    forget?.();
    process.exit(code ?? 1);
  });
  child.on("error", (error) => {
    forget?.();
    console.error(`Couldn't start claude: ${error.message}. Is Claude Code installed?`);
    process.exit(1);
  });
  return new Promise(() => {});
}

// One-key answer; `fallback` when there's no terminal to ask in.
async function ask(question, fallback) {
  if (!process.stdin.isTTY) return fallback === "w" ? "s" : fallback; // never move a script's work silently
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question}\n  ${c.dim(`[${fallback}]`)} `)).trim().toLowerCase();
  rl.close();
  return answer[0] || fallback;
}

function needRepo() {
  const repo = team.repoAt(process.cwd());
  if (!repo) throw new Error("This isn't a git repository. Run it inside the project you want to share.");
  return repo;
}

// multi-clawd team [names...]: a worktree per account, each opened in its own terminal
function teamUp(names, flags) {
  const repo = needRepo();
  const all = profiles.list().filter((p) => p.code);
  if (names.length === 0) names = all.map((p) => p.name);
  if (names.length === 0) throw new Error("No Claude Code profiles yet. Make one with: multi-clawd add <name>");
  for (const name of names) if (name !== "main") needProfile(name);

  console.log(`${c.bold(repo.name)} ${c.dim(`· ${names.length} account${names.length > 1 ? "s" : ""}, one worktree each`)}\n`);
  const rows = [];
  for (const name of names) {
    const tree = team.ensureWorktree(repo, name);
    const command = `"${process.execPath}" "${fileURLToPath(import.meta.url)}" run ${name}`;
    const opened = !flags.has("--no-open") && team.openTerminal(`Claude ${name.toUpperCase()} · ${repo.name}`, tree.dir, command);
    rows.push([
      `${hex(registry.load().profiles[name]?.color || "#d97757")("●")} ${name}`,
      c.cyan(tree.dir),
      c.dim(tree.branch),
      opened ? c.green("opened") : c.dim(`cd "${tree.dir}" && claude-${name === "main" ? "alts run main" : name}`),
    ]);
  }
  console.log(table(rows));
  console.log(`\n${c.dim("Each account has its own copy of the project, so they can't overwrite each other.")}`);
  console.log(c.dim(`Check progress: multi-clawd status    Bring work back: multi-clawd merge <name>`));
}

function status() {
  const repo = needRepo();
  const rows = team.teamStatus(repo);
  const here = team.sessions(repo).filter((s) => team.sameDir(s.dir, repo.main));
  if (here.length) console.log(`${c.dim("In your checkout:")} ${here.map((s) => c.bold(s.profile)).join(", ")}\n`);
  if (rows.length === 0) return console.log(`No account worktrees in ${repo.name}. Start some with: ${c.cyan("multi-clawd team")}`);
  const color = (name) => registry.load().profiles[name]?.color || "#d97757";
  console.log(
    table([
      [c.dim("account"), c.dim("state"), c.dim("new commits"), c.dim("uncommitted"), c.dim("last commit")],
      ...rows.map((r) => [
        `${hex(color(r.profile))("●")} ${r.profile}`,
        r.working ? c.green("working") : c.dim("idle"),
        r.ahead ? c.bold(String(r.ahead)) + (r.behind ? c.dim(` (${r.behind} behind)`) : "") : c.dim("0"),
        r.dirty ? c.yellow(`${r.dirty} file${r.dirty > 1 ? "s" : ""}`) : c.dim("none"),
        r.last ? c.dim(r.last.slice(0, 50)) : "",
      ]),
    ]),
  );
}

// ---- lead and agents ----

const GOAL_RULES = `

Work on this until it's completely done, without asking the user anything: nobody will answer. Use your crew for parts that can run in parallel, review and test everything, merge what's good, and finish with a short report of what was done and anything left over.`;

async function lead(rest) {
  const repo = needRepo();
  let as = "main";
  let goal = null;
  const extra = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--as") as = rest[++i];
    else if (rest[i] === "--goal") goal = rest[++i];
    else extra.push(rest[i]);
  }
  const env = { ...process.env };
  if (as === "main") delete env.CLAUDE_CONFIG_DIR;
  else {
    const profile = needProfile(as);
    if (!profile.code) throw new Error(`Profile "${as}" has no Claude Code part.`);
    env.CLAUDE_CONFIG_DIR = codeDir(as);
  }
  const agents = crew.accounts();
  const others = agents.filter((a) => a !== as);
  if (others.length === 0) {
    console.log(c.dim(`Agents run on ${as} too, sharing its usage. Add another account with: multi-clawd add <name>
`));
  }

  // the crew tools come from this same program, as an MCP server for the lead
  const dir = path.join(repo.common, "multi-clawd");
  fs.mkdirSync(dir, { recursive: true });
  const mcpFile = path.join(dir, "lead-mcp.json");
  const serverEnv = { MULTI_CLAWD_LEAD: as };
  for (const key of Object.keys(process.env)) if (key.startsWith("MULTI_CLAWD_") && key !== "MULTI_CLAWD_LEAD") serverEnv[key] = process.env[key];
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { crew: { type: "stdio", command: process.execPath, args: [crew.CLI, "mcp"], env: serverEnv } } }, null, 2));
  const promptFile = path.join(dir, "lead-prompt.md");
  fs.writeFileSync(promptFile, LEAD_PROMPT);

  const q = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  const args = ["--mcp-config", mcpFile, "--append-system-prompt-file", promptFile, "--allowedTools", "mcp__crew"];
  const claude = process.env.MULTI_CLAWD_CLAUDE || "claude";
  console.log(`${hex("#d97757")("●")} ${c.bold(as)} leads ${c.bold(repo.name)} ${c.dim(`· agents run on: ${agents.join(", ")}`)}\n`);

  if (!goal) {
    const child = spawn([claude, ...[...args, ...extra].map(q)].join(" "), { cwd: repo.top, env, stdio: "inherit", shell: true });
    process.on("SIGINT", () => {});
    child.on("exit", (code) => process.exit(code ?? 1));
    return new Promise(() => {});
  }

  // unattended: print what the lead does as it goes
  args.push("-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions");
  const child = spawn([claude, ...args.map(q)].join(" "), { cwd: repo.top, env, stdio: ["pipe", "pipe", "inherit"], shell: true });
  child.stdin.end(goal + GOAL_RULES);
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
  if (tasks.length === 0 && !crew.readHandoff(repo)) return console.log(`No crew tasks in ${repo.name} yet. Start a lead with: ${c.cyan("multi-clawd lead")}`);
  const color = (name) => registry.load().profiles[name]?.color || "#d97757";
  const state = (s) => (s === "running" ? c.green(s) : s === "done" ? c.cyan(s) : s === "merged" ? c.dim(s) : s === "failed" ? c.red(s) : c.yellow(s));
  console.log(
    table([
      [c.dim("task"), c.dim("agent"), c.dim("state"), c.dim("what")],
      ...tasks.map((t) => [t.id, `${hex(color(t.account))("●")} ${t.account}`, state(t.status), t.title.slice(0, 60) + (t.notes.length ? c.dim(` (${t.notes.at(-1)})`) : "")]),
    ]),
  );
  const handoff = crew.readHandoff(repo);
  if (handoff) console.log(`\n${c.dim(`Handoff note from ${handoff.by || "the lead"}:`)} ${handoff.note.split("\n").find((l) => l.trim()) || ""}`);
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

function merge(name, flags) {
  if (!name) throw new Error("Whose work? For example: multi-clawd merge alt");
  const repo = needRepo();
  const result = team.mergeFrom(repo, name, { remove: flags.has("--remove") });
  if (result.conflicts) {
    console.log(`${c.red("✗")} ${c.bold(name)}'s work conflicts with yours in:`);
    for (const file of result.conflicts) console.log(`    ${file}`);
    console.log(c.dim(`\n  Nothing was changed. Merge by hand with: git merge ${team.branchFor(name)}`));
    process.exitCode = 1;
    return;
  }
  if (result.merged) ok(`Merged ${result.commits} commit${result.commits > 1 ? "s" : ""} from ${c.bold(name)}.`);
  else console.log(`Nothing new from ${c.bold(name)} to merge.`);
  if (result.removed) ok(`Removed ${name}'s worktree and branch.`);
}

function sync(name) {
  needProfile(name);
  const copied = profiles.sync(name);
  if (copied.length === 0) return console.log("Nothing to copy: your normal setup has no settings yet.");
  ok(`Copied into ${c.bold(name)}: ${copied.join(", ")}. Its sign-ins were kept.`);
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
