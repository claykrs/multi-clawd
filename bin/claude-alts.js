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
import { removeShortcut } from "../src/windows.js";

const HELP = `claude-alts: several Claude accounts side by side

  claude-alts add <name>       new profile (Claude Code, plus Claude Desktop if installed)
      --code-only              only Claude Code
      --desktop-only           only Claude Desktop
      --fresh                  don't copy your settings, skills, plugins and MCP servers
  claude-alts list             profiles and which account each is signed in as
  claude-alts open <name>      start Claude Desktop as that profile
  claude-alts run <name> ...   start Claude Code as that profile (same as claude-<name>)
  claude-alts doctor [--fix]   find and repair broken shortcuts, commands and mix-ups
  claude-alts remove <name>    delete a profile and its data (--keep-data to keep it)
  claude-alts uninstall        remove every command and shortcut (--delete-data too)

Each profile also gets terminal commands: claude-<name> and claude-<name>-desktop.
Data: ${altsHome()}`;

const here = path.dirname(fileURLToPath(import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version;

async function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const positional = rest.filter((a) => !a.startsWith("--"));
  switch (command) {
    case "add":
      return add(positional[0], flags);
    case "list":
    case "ls":
      return list();
    case "open":
      return open(positional[0]);
    case "run":
      return run(rest[0], rest.slice(1));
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
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return console.log(HELP);
    default:
      throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }
}

function add(name, flags) {
  const result = profiles.add(name, {
    code: !flags.has("--desktop-only"),
    desktop: !flags.has("--code-only"),
    copySetup: !flags.has("--fresh"),
  });
  const { profile } = result;
  console.log(`Created profile "${name}".`);
  if (profile.copied.length) console.log(`Copied from your normal setup: ${profile.copied.join(", ")}.`);
  console.log("");
  if (profile.code) console.log(`  Claude Code:     claude-${name}            (then /login once)`);
  if (profile.desktop) {
    const where = result.shortcut ? ` or Start menu > "Claude ${name.toUpperCase()}"` : "";
    console.log(`  Claude Desktop:  claude-${name}-desktop${where}    (sign in once)`);
  }
  for (const note of result.notes) console.log(`\n${note}`);
  if (result.pathChanged) {
    console.log(`\nAdded ${binDir()} to your PATH. Open a new terminal to use the commands.`);
  }
}

function list() {
  const all = profiles.list();
  if (all.length === 0) return console.log("No profiles yet. Make one with: claude-alts add <name>");
  const main = profiles.mainAccount();
  if (main) console.log(`main      ${main} (your normal claude)\n`);
  for (const p of all) {
    const parts = [];
    if (p.code) parts.push(p.account.signedIn ? `code: ${p.account.email || "signed in"}` : "code: not signed in");
    if (p.desktop) parts.push(p.desktopUsed ? "desktop: set up" : "desktop: not opened yet");
    console.log(`${p.name.padEnd(9)} ${parts.join("   ")}`);
    console.log(`${"".padEnd(9)} ${shimNames(p.name, p).join(", ")}`);
  }
}

function needProfile(name) {
  if (!name) throw new Error("Which profile? See: claude-alts list");
  const profile = registry.load().profiles[name];
  if (!profile) throw new Error(`No profile "${name}". See: claude-alts list`);
  return profile;
}

function open(name) {
  const profile = needProfile(name);
  if (!profile.desktop) throw new Error(`Profile "${name}" has no Claude Desktop part.`);
  const app = findDesktop();
  if (!app) throw new Error("Claude Desktop isn't installed.");
  const dataArg = `--user-data-dir=${desktopDir(name)}`;
  const child = isMac
    ? spawn("open", ["-n", "-a", app.exe, "--args", dataArg], { detached: true, stdio: "ignore" })
    : spawn(app.exe, [dataArg], { detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
  console.log(`Started Claude Desktop as "${name}".`);
}

function run(name, args) {
  const profile = needProfile(name);
  if (!profile.code) throw new Error(`Profile "${name}" has no Claude Code part.`);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: codeDir(name) };
  // on Windows `claude` may be claude.cmd, which needs a shell
  const quote = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
  const child = isWindows
    ? spawn(["claude", ...args.map(quote)].join(" "), { env, stdio: "inherit", shell: true })
    : spawn("claude", args, { env, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
  child.on("error", (error) => {
    console.error(`Couldn't start claude: ${error.message}. Is Claude Code installed?`);
    process.exit(1);
  });
  return new Promise(() => {});
}

function runDoctor(fix) {
  const { problems, fixed, desktop } = doctor({ fix });
  console.log(`Claude Desktop: ${desktop ? `${desktop.kind} (${desktop.exe})` : "not installed"}`);
  if (problems.length === 0) return console.log("Everything looks right.");
  for (const p of problems) {
    const mark = fixed.includes(p) ? "fixed" : p.fixable ? "fixable" : "check";
    console.log(`  [${mark}] ${p.profile ? `${p.profile}: ` : ""}${p.message}`);
  }
  const left = problems.filter((p) => p.fixable && !fixed.includes(p)).length;
  if (left) console.log(`\nRun claude-alts doctor --fix to repair ${left === 1 ? "it" : `those ${left}`}.`);
  if (problems.some((p) => !fixed.includes(p))) process.exitCode = 1;
}

async function confirm(question, flags) {
  if (flags.has("--yes") || flags.has("-y")) return true;
  if (!process.stdin.isTTY) throw new Error("Add --yes to confirm.");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function remove(name, flags) {
  needProfile(name);
  const keepData = flags.has("--keep-data");
  const what = keepData ? "its commands and shortcut (data is kept)" : "its sign-ins, chats and settings";
  if (!(await confirm(`Remove profile "${name}" and ${what}?`, flags))) return console.log("Nothing removed.");
  profiles.remove(name, { keepData });
  console.log(`Removed "${name}".`);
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
  console.log(`Done. Then: npm uninstall -g claude-alts`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
