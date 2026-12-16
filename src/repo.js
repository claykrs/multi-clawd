// The git repo you're in, who else is working in it, and opening terminals.
//
// Every `multi-clawd run` records itself in the repo's .git folder, so a
// second account opening the same folder gets a warning: two sessions there
// would edit the same files and undo each other's work.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMac, isWindows } from "./paths.js";

export function git(cwd, ...args) {
  // windowsHide: a crew supervisor has no console, so git would get a new, visible one
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
}

export function tryGit(cwd, ...args) {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
}

// one spelling per folder: Windows can name the same one with an 8.3 short
// path (C:\Users\RUNNER~1) or its long name, and in any letter case
function norm(dir) {
  let full = path.resolve(dir);
  try {
    full = fs.realpathSync.native(full);
  } catch {}
  return full.replace(/[\\/]+$/, "").toLowerCase();
}

export const sameDir = (a, b) => norm(a) === norm(b);

// The repo the folder belongs to, or null outside git.
export function repoAt(cwd) {
  const top = tryGit(cwd, "rev-parse", "--show-toplevel");
  if (!top) return null;
  const common = path.resolve(top, git(cwd, "rev-parse", "--git-common-dir"));
  // the main worktree is the folder that holds the shared .git
  const main = path.basename(common) === ".git" ? path.dirname(common) : top;
  return { top: path.resolve(top), common, main: path.resolve(main), name: path.basename(main) };
}

// ---- sessions ----

const sessionsDir = (repo) => path.join(repo.common, "multi-clawd", "sessions");

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// Claude Code sessions multi-clawd started in this repo that are still running.
export function sessions(repo) {
  const dir = sessionsDir(repo);
  if (!fs.existsSync(dir)) return [];
  const live = [];
  for (const file of fs.readdirSync(dir)) {
    const full = path.join(dir, file);
    try {
      const session = JSON.parse(fs.readFileSync(full, "utf8"));
      if (alive(session.pid)) live.push(session);
      else fs.rmSync(full, { force: true }); // left behind by a crash
    } catch {
      fs.rmSync(full, { force: true });
    }
  }
  return live;
}

// Who else is working in this exact folder.
export function othersHere(repo, dir, profile) {
  return sessions(repo).filter((s) => norm(s.dir) === norm(dir) && s.profile !== profile);
}

export function recordSession(repo, profile, dir, pid = process.pid) {
  fs.mkdirSync(sessionsDir(repo), { recursive: true });
  const file = path.join(sessionsDir(repo), `${pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ profile, dir: path.resolve(dir), pid, startedAt: new Date().toISOString() }));
  return () => fs.rmSync(file, { force: true });
}

// ---- terminals ----

// Opens `command` in a new terminal tab or window titled `title`, in `dir`.
// Returns false when it can't, so the caller prints the command instead.
export function openTerminal(title, dir, command) {
  if (process.env.MULTI_CLAWD_NO_TERMINAL === "1") return false;
  try {
    if (isWindows) {
      // the command goes in a small .cmd file: quotes inside spawn arguments
      // reach cmd.exe escaped as \" and break it
      const launcher = path.join(os.tmpdir(), `multi-clawd-${title.replace(/[^\w.-]+/g, "-")}.cmd`);
      fs.writeFileSync(launcher, `@echo off\r\ntitle ${title.replace(/[&|<>^%]/g, "")}\r\ncd /d "${dir}"\r\n${command}\r\n`);
      const wt = tryWhere("wt.exe");
      const child = wt
        ? spawn(wt, ["-w", "0", "new-tab", "--title", title, "-d", dir, "cmd", "/k", launcher], { detached: true, stdio: "ignore" })
        : spawn("cmd.exe", ["/c", "start", '""', "cmd", "/k", `"${launcher}"`], {
            detached: true,
            stdio: "ignore",
            windowsVerbatimArguments: true,
          });
      child.unref();
      return true;
    }
    if (isMac) {
      const script = `tell application "Terminal" to do script "cd ${dir.replace(/"/g, '\\"')} && ${command.replace(/"/g, '\\"')}"`;
      spawn("osascript", ["-e", script], { detached: true, stdio: "ignore" }).unref();
      return true;
    }
  } catch {}
  return false;
}

function tryWhere(exe) {
  try {
    return execFileSync("where", [exe], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}
