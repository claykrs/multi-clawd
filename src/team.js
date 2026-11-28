// Several accounts on one project.
//
// Two Claude Code sessions in the same folder edit the same files and trip over
// each other. So each account works in its own git worktree (a second checkout
// of the repo on its own branch), and multi-clawd keeps track of who is where:
//
//   sessions  every `multi-clawd run` records itself in the repo's .git folder,
//             so a second account opening the same folder gets a warning
//   team      gives each account a worktree and opens it in its own terminal
//   status    what each account has done so far
//   merge     brings an account's branch back into yours
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMac, isWindows } from "./paths.js";

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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

// ---- worktrees ----

export const branchFor = (profile) => `clawd/${profile}`;

export function worktrees(repo) {
  const out = git(repo.main, "worktree", "list", "--porcelain");
  return out
    .split(/\n\n+/)
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      const get = (key) => lines.find((l) => l.startsWith(`${key} `))?.slice(key.length + 1) ?? null;
      const branch = get("branch")?.replace(/^refs\/heads\//, "") ?? null;
      return { dir: path.resolve(get("worktree")), branch };
    });
}

export function worktreeFor(repo, profile) {
  return worktrees(repo).find((w) => w.branch === branchFor(profile)) ?? null;
}

// The account's own checkout: ../<repo>.<profile>, on branch clawd/<profile>,
// started from the branch you're on. Reuses it if it's already there.
export function ensureWorktree(repo, profile) {
  const existing = worktreeFor(repo, profile);
  if (existing) return { ...existing, created: false };
  const dir = path.join(path.dirname(repo.main), `${repo.name}.${profile}`);
  if (fs.existsSync(dir)) throw new Error(`${dir} already exists and isn't ${profile}'s worktree. Move it aside first.`);
  const branch = branchFor(profile);
  const base = git(repo.main, "rev-parse", "--abbrev-ref", "HEAD");
  if (tryGit(repo.main, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) {
    git(repo.main, "worktree", "add", dir, branch);
  } else {
    git(repo.main, "worktree", "add", "-b", branch, dir, base);
  }
  return { dir: path.resolve(dir), branch, created: true, base };
}

// What each account's branch has that yours doesn't, and what's uncommitted.
export function teamStatus(repo) {
  const current = git(repo.top, "rev-parse", "--abbrev-ref", "HEAD");
  const live = sessions(repo);
  return worktrees(repo)
    .filter((w) => w.branch?.startsWith("clawd/"))
    .map((w) => {
      const profile = w.branch.slice("clawd/".length);
      const ahead = Number(tryGit(repo.main, "rev-list", "--count", `${current}..${w.branch}`) ?? 0);
      const behind = Number(tryGit(repo.main, "rev-list", "--count", `${w.branch}..${current}`) ?? 0);
      const dirty = (tryGit(w.dir, "status", "--porcelain") ?? "").split("\n").filter(Boolean).length;
      const last = tryGit(repo.main, "log", "-1", "--format=%s", w.branch);
      const working = live.some((s) => norm(s.dir) === norm(w.dir));
      return { profile, dir: w.dir, branch: w.branch, ahead, behind, dirty, last, working };
    });
}

// Merge an account's branch into the branch checked out where you are.
// Stops (and undoes the attempt) on conflicts, listing the files.
export function mergeFrom(repo, profile, { remove = false } = {}) {
  const tree = worktreeFor(repo, profile);
  const branch = branchFor(profile);
  if (!tree && !tryGit(repo.main, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) {
    throw new Error(`${profile} has no branch here. Start one with: multi-clawd team ${profile}`);
  }
  if (norm(repo.top) === norm(tree?.dir ?? "")) throw new Error(`Run merge from your own checkout, not from ${profile}'s.`);
  if (tree && tryGit(tree.dir, "status", "--porcelain")) {
    throw new Error(`${profile} has uncommitted changes in ${tree.dir}. Ask it to commit (or commit them yourself) first.`);
  }
  if (tryGit(repo.top, "status", "--porcelain", "--untracked-files=no")) {
    throw new Error("You have uncommitted changes here. Commit or stash them before merging.");
  }
  if (tree && sessions(repo).some((s) => norm(s.dir) === norm(tree.dir)) && remove) {
    throw new Error(`${profile} is still working in ${tree.dir}. Close it before removing its worktree.`);
  }
  const ahead = Number(git(repo.top, "rev-list", "--count", `HEAD..${branch}`));
  if (ahead === 0) return { merged: false, reason: "nothing new", removed: remove && removeTree(repo, profile, tree) };
  // your own git identity when you have one; a stand-in only when you don't
  const identity = tryGit(repo.top, "config", "user.email")
    ? []
    : ["-c", "user.name=multi-clawd", "-c", "user.email=multi-clawd@localhost"];
  try {
    execFileSync(
      "git",
      [...identity, "merge", "--no-ff", "--no-edit", "-m", `Merge ${profile}'s work (${branch})`, branch],
      { cwd: repo.top, stdio: "pipe" },
    );
  } catch (error) {
    const conflicts = (tryGit(repo.top, "diff", "--name-only", "--diff-filter=U") ?? "").split("\n").filter(Boolean);
    tryGit(repo.top, "merge", "--abort");
    if (conflicts.length) return { merged: false, conflicts };
    throw new Error(`git merge failed: ${String(error.stderr || error.message).trim()}`);
  }
  return { merged: true, commits: ahead, removed: remove && removeTree(repo, profile, tree) };
}

function removeTree(repo, profile, tree) {
  if (tree) git(repo.main, "worktree", "remove", tree.dir);
  tryGit(repo.main, "branch", "-d", branchFor(profile));
  return true;
}

// ---- terminals ----

// Opens `command` in a new terminal tab or window titled `title`, in `dir`.
// Returns false when it can't, so the caller prints the command instead.
export function openTerminal(title, dir, command) {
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
    return execFileSync("where", [exe], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}
