// The crew: one account leads, the others work as agents on the same project.
//
// A task is one piece of work for one agent, in its own git worktree and branch
// (crew/<id>), so agents never edit the same files. Each task is supervised by
// a small detached process (`multi-clawd _agent <dir>`, see agent.js) that runs
// Claude Code headless, records what it does, hands the task to another account
// when one runs out of usage, and commits whatever is left when it finishes.
// Tasks live in the repo's .git folder, so they outlive the lead's session.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeDir, mainCode } from "./paths.js";
import { codeAccount } from "./profiles.js";
import * as registry from "./registry.js";
import { readShared, writeAtomic } from "./files.js";
import { git, repoAt, tryGit } from "./repo.js";
import { allowedModel, cachedUsage, qualifies, readPlan } from "./plan.js";

export const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "multi-clawd.js");

const crewDir = (repo) => path.join(repo.common, "multi-clawd", "crew");
const taskDir = (repo, id) => path.join(crewDir(repo), id);
const taskFile = (dir) => path.join(dir, "task.json");

export function readTask(dir) {
  return JSON.parse(readShared(taskFile(dir)));
}

export function writeTask(task) {
  task.updatedAt = new Date().toISOString();
  writeAtomic(taskFile(task.dir), JSON.stringify(task, null, 2));
}

export function listTasks(repo) {
  const root = crewDir(repo);
  if (!fs.existsSync(root)) return [];
  const tasks = [];
  for (const id of fs.readdirSync(root)) {
    try {
      let task = readTask(taskDir(repo, id));
      // a supervisor that died without saying so (PC restarted, killed).
      // Read again once it's gone: it may have finished and written its
      // result between the first read and the check.
      if (task.status === "running" && task.agentPid && !alive(task.agentPid)) {
        task = readTask(taskDir(repo, id));
        if (task.status === "running") {
          task.status = "interrupted";
          writeTask(task);
        }
      }
      tasks.push(task);
    } catch {}
  }
  return tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function getTask(repo, id) {
  const dir = taskDir(repo, id);
  if (!fs.existsSync(taskFile(dir))) {
    const known = listTasks(repo).map((t) => t.id);
    throw new Error(`No task ${id}. Known: ${known.join(", ") || "none"}`);
  }
  return listTasks(repo).find((t) => t.id === id);
}

// ---- agent types ----

// The agent types an agent can run as: yours (~/.claude/agents) and the
// project's (.claude/agents), like the ones Claude Code's own Agent tool uses.
export function agentTypes(repo) {
  const names = new Set();
  for (const dir of [path.join(mainCode().dir, "agents"), path.join(repo.top, ".claude", "agents")]) {
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    } catch {}
    for (const file of files) {
      const text = fs.readFileSync(path.join(dir, file), "utf8");
      names.add(text.match(/^---[\s\S]*?^name:\s*["']?([^"'\r\n]+)/m)?.[1]?.trim() || file.slice(0, -3));
    }
  }
  return [...names].sort();
}

// ---- the lead's handoff note ----
// A short running summary the lead keeps (goal, decisions, what's next), so a
// new lead (another chat, or another account after a usage limit) picks up
// where the last one stopped. The previous note is kept as handoff.prev.md.

const handoffFile = (repo) => path.join(repo.common, "multi-clawd", "handoff.md");

export function readHandoff(repo) {
  try {
    const text = readShared(handoffFile(repo));
    const [, by, at, body] = text.match(/^<!-- by (.*?) at (.*?) -->\n([\s\S]*)$/) || [null, null, null, text];
    return { by, at, note: body.trim() };
  } catch {
    return null;
  }
}

export function writeHandoff(repo, note, by) {
  const file = handoffFile(repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, file.replace(/\.md$/, ".prev.md"));
  writeAtomic(file, `<!-- by ${by} at ${new Date().toISOString()} -->\n${note.trim()}\n`);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// ---- accounts ----

// Everyone who can take a task: your main Claude Code and every signed-in
// Code profile. Tests and odd setups can override sign-in with the env var.
export function accounts({ isSignedIn } = {}) {
  const signed =
    isSignedIn ||
    ((name) =>
      process.env.MULTI_CLAWD_ASSUME_SIGNED_IN === "1" ||
      (name === "main" ? true : codeAccount(codeDir(name)).signedIn));
  const names = ["main", ...Object.entries(registry.load().profiles).filter(([, p]) => p.code).map(([n]) => n)];
  return names.filter((name) => signed(name));
}

// Who should take the next task: the requested account, or whoever is least
// busy, preferring agents over the lead, and skipping accounts at their limit.
// With a usage plan, accounts outside it for background work count as at their limit.
export function pickAccount(repo, { requested, lead, isSignedIn } = {}) {
  const all = accounts({ isSignedIn });
  if (requested) {
    if (!all.includes(requested)) throw new Error(`${requested} isn't a signed-in account. Available: ${all.join(", ")}`);
    return requested;
  }
  const limited = limitedAccounts(repo);
  const plan = readPlan();
  const free = all.filter((a) => !limited.has(a) && (!plan || qualifies(a, cachedUsage(a), plan, { background: true })));
  if (free.length === 0) throw new Error(`Every account is at its usage limit${plan ? " or held back by the usage plan" : ""} (${all.join(", ")}).`);
  // other accounts first, so the lead's own usage lasts; then the least busy
  const running = listTasks(repo).filter((t) => t.status === "running");
  const load = (a) => (a === lead ? 1000 : 0) + running.filter((t) => t.account === a).length;
  return [...free].sort((a, b) => load(a) - load(b))[0];
}

// Accounts a task hit the limit on in the last few hours.
export function limitedAccounts(repo) {
  const cutoff = Date.now() - 5 * 60 * 60 * 1000;
  // each account's newest hit across all tasks decides: an older hit without a stated
  // reset must not outlive a newer one that says when the limit lifts
  const newest = new Map();
  for (const task of listTasks(repo)) {
    for (const hit of task.limits || []) {
      const prev = newest.get(hit.account);
      if (!prev || Date.parse(hit.at) > Date.parse(prev.at)) newest.set(hit.account, hit);
    }
  }
  const limited = new Set();
  for (const [account, hit] of newest) {
    // a known reset time beats the 5-hour guess
    const until = Date.parse(hit.resetsAt) || Date.parse(hit.at) + 5 * 60 * 60 * 1000;
    if (Date.parse(hit.at) > cutoff && until > Date.now()) limited.add(account);
  }
  return limited;
}

// ---- tasks ----

const SAFE = /^[\w.:@/-]+$/;

// Files git ignores but agents need (.env, local config) don't come with a new
// worktree. Like Claude Code's own worktrees, copy the ignored files that the
// project's .worktreeinclude lists (gitignore-style patterns).
export function copyIncluded(repo, tree) {
  let patterns;
  try {
    patterns = fs.readFileSync(path.join(repo.top, ".worktreeinclude"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
  const toRegex = (p) => {
    const anchored = p.startsWith("/");
    const body = p.replace(/^\//, "").replace(/\/$/, "/**");
    const re = body
      .split("")
      .map((ch, i, all) => {
        if (ch === "*" && all[i + 1] === "*") return "\u0000";
        if (ch === "*" && all[i - 1] === "*") return "";
        if (ch === "*") return "[^/]*";
        if (ch === "?") return "[^/]";
        return ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      })
      .join("")
      .replace(/\u0000\//g, "(?:.*/)?")
      .replace(/\u0000/g, ".*");
    return new RegExp(`${anchored || body.includes("/") ? "^" : "(^|/)"}${re}$`);
  };
  const tests = patterns.map(toRegex);
  const ignored = (tryGit(repo.top, "ls-files", "--others", "--ignored", "--exclude-standard") || "").split(/\r?\n/).filter(Boolean);
  const copied = [];
  for (const file of ignored) {
    if (!tests.some((t) => t.test(file))) continue;
    const to = path.join(tree, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(repo.top, file), to);
    copied.push(file);
  }
  return copied;
}

export function createTask(repo, { prompt, title, account, lead, base, isSignedIn, agentType, model }) {
  if (!prompt?.trim()) throw new Error("The task needs a prompt.");
  if (agentType && !SAFE.test(agentType)) throw new Error(`"${agentType}" isn't an agent type name.`);
  const plan = readPlan();
  model = model || (agentType ? undefined : plan?.models?.crew); // agent types keep their own model
  if (model && !SAFE.test(model)) throw new Error(`"${model}" isn't a model name.`);
  if (model && !allowedModel(model, plan)) throw new Error(`The usage plan rules out ${model} (models.never).`);
  const id = `${Date.now().toString(36).slice(-5)}${crypto.randomBytes(2).toString("hex")}`;
  const chosen = pickAccount(repo, { requested: account, lead, isSignedIn });
  const branch = `crew/${id}`;
  const from = base || git(repo.top, "rev-parse", "--abbrev-ref", "HEAD");
  const tree = path.join(path.dirname(repo.main), `${repo.name}.crew-${id}`);
  git(repo.main, "worktree", "add", "-b", branch, tree, from);
  copyIncluded(repo, tree);
  const dir = taskDir(repo, id);
  fs.mkdirSync(dir, { recursive: true });
  const task = {
    id,
    title: title || prompt.split("\n")[0].slice(0, 80),
    prompt,
    agentType: agentType || null,
    model: model || null,
    account: chosen,
    status: "queued",
    branch,
    base: from,
    baseCommit: git(repo.main, "rev-parse", from),
    worktree: path.resolve(tree),
    dir,
    repoMain: repo.main,
    sessionId: null,
    result: null,
    error: null,
    turns: [],
    limits: [],
    notes: [],
    createdAt: new Date().toISOString(),
  };
  writeTask(task);
  return task;
}

// Start (or continue) a task: the supervisor runs detached from whoever asked.
export function launch(task, message) {
  if (message) fs.writeFileSync(path.join(task.dir, "next-message.txt"), message);
  task.status = "running";
  task.result = null;
  task.error = null;
  writeTask(task);
  const child = spawn(process.execPath, [CLI, "_agent", task.dir], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  task.agentPid = child.pid;
  writeTask(task);
  return task;
}

export function reply(repo, id, message) {
  const task = getTask(repo, id);
  if (task.status === "running") throw new Error(`Task ${id} is still running; wait for it first.`);
  if (task.status === "merged" || task.status === "discarded") throw new Error(`Task ${id} is ${task.status}.`);
  return launch(task, message);
}

export function stop(repo, id) {
  const task = getTask(repo, id);
  fs.writeFileSync(path.join(task.dir, "stop"), "");
  for (const pid of [task.claudePid, task.agentPid]) {
    if (!pid || !alive(pid)) continue;
    try {
      // sync: the caller may remove the worktree next, and Windows won't while a process still has it open
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid);
      } catch {}
    }
  }
  task.status = "stopped";
  writeTask(task);
  return task;
}

// Resolves when the tasks (or any one, with `any`) stop running.
export async function wait(repo, ids, { any = false, timeoutMs = 10 * 60 * 1000, pollMs = 1500 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const tasks = ids.map((id) => getTask(repo, id));
    const done = tasks.filter((t) => t.status !== "running" && t.status !== "queued");
    if (any ? done.length > 0 : done.length === tasks.length) return { timedOut: false, tasks };
    if (Date.now() >= end) return { timedOut: true, tasks };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export function diff(repo, id) {
  const task = getTask(repo, id);
  const range = `${task.baseCommit}..${task.branch}`;
  return {
    commits: tryGit(repo.main, "log", "--oneline", range) || "(no commits)",
    stat: tryGit(repo.main, "diff", "--stat", range) || "",
    patch: tryGit(repo.main, "diff", range) || "",
    uncommitted: tryGit(task.worktree, "status", "--porcelain") || "",
  };
}

// Merge a task's branch into the branch checked out where the lead works.
export function merge(repo, id) {
  const task = getTask(repo, id);
  if (task.status === "running") throw new Error(`Task ${id} is still running.`);
  if (task.status === "merged") return { ok: true, already: true };
  commitLeftovers(task.worktree, `crew: ${task.title}`);
  if (tryGit(repo.top, "status", "--porcelain", "--untracked-files=no")) {
    return { ok: false, reason: "The lead's checkout has uncommitted changes. Commit or stash them, then merge again." };
  }
  const identity = tryGit(repo.top, "config", "user.email") ? [] : ["-c", "user.name=multi-clawd", "-c", "user.email=multi-clawd@localhost"];
  try {
    git(repo.top, ...identity, "merge", "--no-ff", "--no-edit", "-m", `Merge crew task ${id} (${task.account}): ${task.title}`, task.branch);
  } catch (error) {
    const conflicts = (tryGit(repo.top, "diff", "--name-only", "--diff-filter=U") || "").split("\n").filter(Boolean);
    tryGit(repo.top, "merge", "--abort");
    return { ok: false, conflicts, reason: conflicts.length ? "conflicts" : String(error.stderr || error.message).trim() };
  }
  removeWorktree(repo, task);
  task.status = "merged";
  writeTask(task);
  return { ok: true };
}

export function discard(repo, id) {
  const task = getTask(repo, id);
  if (task.status === "running") stop(repo, id);
  removeWorktree(repo, task);
  task.status = "discarded";
  writeTask(task);
  return task;
}

function removeWorktree(repo, task) {
  tryGit(repo.main, "worktree", "remove", "--force", task.worktree);
  tryGit(repo.main, "branch", "-D", task.branch);
}

// Whether a branch's work is already in the lead's checkout: merged (fast-forward
// or merge commit), rebased/cherry-picked (every patch is there), or squashed
// (merging it again would change nothing). Judged against the main checkout's
// HEAD, not the current folder's, which may itself be an agent's worktree.
export function isMerged(repo, branch) {
  const head = tryGit(repo.main, "rev-parse", "HEAD");
  if (!head) return false;
  if (tryGit(repo.main, "merge-base", "--is-ancestor", branch, head) !== null) return true;
  const cherry = tryGit(repo.main, "cherry", head, branch);
  if (cherry !== null && !/^\+/m.test(cherry)) return true;
  const tree = tryGit(repo.main, "merge-tree", "--write-tree", head, branch);
  return tree !== null && tree === tryGit(repo.main, "rev-parse", `${head}^{tree}`);
}

// Tidy up after the crew: worktrees, branches and records of tasks that are
// merged or thrown away, merged leftovers from older versions, and git's own
// stale worktree entries. Unmerged work is kept unless `all`. Running tasks
// are never touched.
export function clean(repo, { all = false } = {}) {
  const out = { worktrees: 0, branches: 0, records: 0, kept: [] };
  const merged = (branch) => isMerged(repo, branch);
  for (const task of listTasks(repo)) {
    if (task.status === "running" || task.status === "queued") continue;
    // a task merged by hand (git merge, a squash) still says done or stopped: trust git
    const finished = task.status === "merged" || task.status === "discarded" || merged(task.branch);
    if (!finished && !all) {
      if (fs.existsSync(task.worktree)) out.kept.push(task);
      continue;
    }
    if (fs.existsSync(task.worktree)) out.worktrees++;
    if (tryGit(repo.main, "rev-parse", "--verify", "--quiet", task.branch) !== null) out.branches++;
    removeWorktree(repo, task);
    fs.rmSync(task.dir, { recursive: true, force: true });
    out.records++;
  }
  // worktrees from older versions (clawd/<account>) and crew branches with no task
  const known = new Set(listTasks(repo).map((t) => t.branch));
  const lines = (tryGit(repo.main, "worktree", "list", "--porcelain") || "").split(/\r?\n/);
  let dir = null;
  for (const line of lines) {
    if (line.startsWith("worktree ")) dir = line.slice(9);
    const branch = line.startsWith("branch refs/heads/") ? line.slice(18) : null;
    if (branch && (branch.startsWith("clawd/") || (branch.startsWith("crew/") && !known.has(branch))) && (all || merged(branch))) {
      if (tryGit(repo.main, "worktree", "remove", "--force", dir) !== null) out.worktrees++;
    }
  }
  tryGit(repo.main, "worktree", "prune");
  for (const branch of (tryGit(repo.main, "for-each-ref", "--format=%(refname:short)", "refs/heads/clawd/", "refs/heads/crew/") || "").split(/\r?\n/).filter(Boolean)) {
    if (known.has(branch) || !(all || merged(branch))) continue;
    if (tryGit(repo.main, "branch", "-D", branch) !== null) out.branches++;
  }
  return out;
}

export function commitLeftovers(dir, message) {
  if (!fs.existsSync(dir) || !tryGit(dir, "status", "--porcelain")) return false;
  git(dir, "add", "-A");
  const identity = tryGit(dir, "config", "user.email") ? [] : ["-c", "user.name=multi-clawd", "-c", "user.email=multi-clawd@localhost"];
  git(dir, ...identity, "commit", "-q", "-m", message);
  return true;
}

export const logFile = (task) => path.join(task.dir, "output.log");

export function logTail(task, chars = 4000) {
  try {
    const text = fs.readFileSync(logFile(task), "utf8");
    return text.slice(-chars);
  } catch {
    return "";
  }
}

export { repoAt };
