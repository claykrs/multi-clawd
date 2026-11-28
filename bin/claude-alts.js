#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { doctor } from "../src/doctor.js";
import { altsHome, binDir, codeDir, desktopDir, findDesktop, isMac, isWindows } from "../src/paths.js";
import * as profiles from "../src/profiles.js";
import * as registry from "../src/registry.js";
import { removeFromPath, removeShims, shimNames } from "../src/shims.js";
import { c, hex, pick, table } from "../src/ui.js";
import * as team from "../src/team.js";
import { removeShortcut } from "../src/windows.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version;

const HELP = `${c.bold("claude-alts")} ${c.dim(`v${version}`)} · several Claude accounts side by side

${c.bold("Usage")}
  claude-alts                  pick an account and open Claude Code or Claude Desktop
  claude-alts add ${c.cyan("<name>")}       new profile (Claude Code, plus Claude Desktop if installed)
      --code-only              only Claude Code
      --desktop-only           only Claude Desktop
      --fresh                  don't copy your settings, skills, plugins and MCP servers
  claude-alts list             profiles and which account each is signed in as
  claude-alts open ${c.cyan("<name>")}      start Claude Desktop as that profile
  claude-alts run ${c.cyan("<name>")} ...   start Claude Code as that profile (same as claude-<name>)
  claude-alts sync ${c.cyan("<name>")}      copy your current settings, skills, plugins and MCP servers again

${c.bold("Several accounts, one project")} ${c.dim("(run inside a git repo)")}
  claude-alts team [names]     give each account its own worktree and open it in a new terminal
      --no-open                just make the worktrees and print how to open them
  claude-alts status           what each account has done: new commits, uncommitted files
  claude-alts merge ${c.cyan("<name>")}     bring an account's work into your branch (--remove to clean up after)

  claude-alts doctor [--fix]   find and repair broken shortcuts, commands and account mix-ups
  claude-alts remove ${c.cyan("<name>")}    delete a profile and its data (--keep-data to keep it)
  claude-alts uninstall        remove every command and shortcut (--delete-data too)

Each profile also gets terminal commands: ${c.cyan("claude-<name>")} and ${c.cyan("claude-<name>-desktop")}.
${c.dim(`Data: ${altsHome()}`)}`;

async function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const positional = rest.filter((a) => !a.startsWith("--"));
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
      throw new Error(`Unknown command "${command}". See: claude-alts help`);
  }
}

const ok = (text) => console.log(`${c.green("✓")} ${text}`);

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
    console.log(`No profiles yet. Make one with: ${c.cyan("claude-alts add <name>")}\n`);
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
  if (all.length === 0) return console.log(`No profiles yet. Make one with: ${c.cyan("claude-alts add <name>")}`);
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
  if (!name) throw new Error("Which profile? See: claude-alts list");
  const profile = registry.load().profiles[name];
  if (!profile) throw new Error(`No profile "${name}". See: claude-alts list`);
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
        console.log(c.dim(`  Bring the work back later with: claude-alts merge ${who}\n`));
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

// claude-alts team [names...]: a worktree per account, each opened in its own terminal
function teamUp(names, flags) {
  const repo = needRepo();
  const all = profiles.list().filter((p) => p.code);
  if (names.length === 0) names = all.map((p) => p.name);
  if (names.length === 0) throw new Error("No Claude Code profiles yet. Make one with: claude-alts add <name>");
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
  console.log(c.dim(`Check progress: claude-alts status    Bring work back: claude-alts merge <name>`));
}

function status() {
  const repo = needRepo();
  const rows = team.teamStatus(repo);
  const here = team.sessions(repo).filter((s) => path.resolve(s.dir).toLowerCase() === repo.main.toLowerCase());
  if (here.length) console.log(`${c.dim("In your checkout:")} ${here.map((s) => c.bold(s.profile)).join(", ")}\n`);
  if (rows.length === 0) return console.log(`No account worktrees in ${repo.name}. Start some with: ${c.cyan("claude-alts team")}`);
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

function merge(name, flags) {
  if (!name) throw new Error("Whose work? For example: claude-alts merge alt");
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
  if (left) console.log(`\nRun ${c.cyan("claude-alts doctor --fix")} to repair ${left === 1 ? "it" : `those ${left}`}.`);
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
  removeFromPath();
  fs.rmSync(binDir(), { recursive: true, force: true });
  if (deleteData) fs.rmSync(altsHome(), { recursive: true, force: true });
  ok(`Done. Then: ${c.cyan("npm uninstall -g claude-alts")}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`${c.red("✗")} ${error.message}`);
  process.exit(1);
});
