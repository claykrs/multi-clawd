// The supervisor for one crew task: `multi-clawd _agent <task dir>`.
//
// Runs Claude Code headless as the task's account, in the task's worktree,
// and records everything in the task folder. When the account hits its usage
// limit, it commits what's there and carries on with the next account that
// still has usage. When Claude Code finishes, it commits leftovers and marks
// the task done or failed, for the lead to review.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { codeDir } from "./paths.js";
import { moveChat } from "./chats.js";
import { finished, notify } from "./notify.js";
import { commitLeftovers, logFile, pickAccount, readHandoff, readTask, writeTask } from "./crew.js";
import { readPlan } from "./plan.js";
import { repoAt } from "./repo.js";
import { claudeLine } from "./one.js";

export const AGENT_RULES = `

---
You are an agent working under a lead agent, in your own git worktree on your own branch, so nobody else's edits can collide with yours.
- Do the task fully, then commit your work with a clear message.
- Before you finish, run the project's tests (or the checks your task names) and fix what fails. If there are no tests, check your work another way.
- Don't ask questions; nobody will answer. Make a reasonable call and say what you assumed.
- You can use your own subagents for parts of the task, like any Claude Code session.
- Other agents work at the same time. If you start a dev server or anything else that listens on a port, use a free port, and stop it before you finish.
- End with a short report: what you changed, exactly which tests or checks you ran and whether they passed, and anything left undone.`;

const LIMIT = /(usage|rate|weekly|5-hour|session) limit|limit (reached|exceeded)|out of (usage|extra usage|credits)|resets? (at|in) /i;
export const looksLikeLimit = (text) => LIMIT.test(text || "");

// When the limit lifts, from Claude Code's message: "resets 6:50am (...)", "resets 10pm",
// or the API form "limit reached|<epoch seconds>". Epoch ms, or null if it doesn't say.
export function resetTime(text, now = Date.now()) {
  const epoch = /limit reached\|(\d{10})\b/i.exec(text || "");
  if (epoch) return Number(epoch[1]) * 1000;
  const m = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(text || "");
  if (!m) return null;
  const t = new Date(now);
  t.setHours((Number(m[1]) % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0), Number(m[2] || 0), 0, 0);
  if (t.getTime() <= now) t.setDate(t.getDate() + 1);
  return t.getTime();
}

// When every account is at its limit: check again this often, for at most this long.
const LIMIT_WAIT_MS = Number(process.env.MULTI_CLAWD_LIMIT_WAIT_MS) || 15 * 60 * 1000;
const MAX_LIMIT_WAIT_MS = 12 * 60 * 60 * 1000;

// an account with usage left by the crew's records, or null
function freeAccount(repo) {
  try {
    return pickAccount(repo, {});
  } catch {
    return null;
  }
}

// true if the lead asked the task to stop while it slept
async function sleepUnlessStopped(dir, ms) {
  const stopFile = path.join(dir, "stop");
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (fs.existsSync(stopFile)) {
      fs.rmSync(stopFile, { force: true });
      return true;
    }
    await new Promise((r) => setTimeout(r, Math.min(1000, end - Date.now())));
  }
  return false;
}

// One line of Claude Code's stream-json output, as { sessionId?, text?, tool?, final?, error? }.
export function parseLine(line) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return { text: line };
  }
  if (event.type === "system" && event.subtype === "init") return { sessionId: event.session_id };
  if (event.type === "assistant") {
    const blocks = event.message?.content || [];
    const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
    const tool = blocks.find((b) => b.type === "tool_use");
    return { text: text || undefined, tool: tool ? describeTool(tool) : undefined };
  }
  if (event.type === "result") {
    return {
      sessionId: event.session_id,
      final: event.result ?? "",
      error: event.is_error ? event.result || event.subtype || "error" : undefined,
    };
  }
  return {};
}

function describeTool(tool) {
  const input = tool.input || {};
  const target = input.file_path || input.path || input.command || input.pattern || input.url || "";
  return `${tool.name}${target ? ` ${String(target).split("\n")[0].slice(0, 100)}` : ""}`;
}

function runClaude(task, account, prompt, resume) {
  return new Promise((resolve) => {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions", "--disallowedTools", "mcp__crew", "mcp__plugin_multi-clawd_crew"];
    if (resume) args.push("--resume", resume);
    if (task.agentType) args.push("--agent", task.agentType);
    if (task.model) args.push("--model", task.model);
    const env = { ...process.env, MULTI_CLAWD_AGENT: "1" };
    if (account === "main") delete env.CLAUDE_CONFIG_DIR;
    else env.CLAUDE_CONFIG_DIR = codeDir(account);
    // the real Claude Code, never the `claude` launcher; through a shell, as the command may carry its own arguments
    const child = spawn(claudeLine(args), {
      cwd: task.worktree,
      env,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    task.claudePid = child.pid;
    writeTask(task);
    child.stdin.end(prompt);
    const log = fs.createWriteStream(logFile(task), { flags: "a" });
    log.write(`\n=== ${new Date().toISOString()} ${account} ${resume ? "continues" : "starts"}\n`);
    const seen = { text: [], final: null, error: null, sessionId: null };
    let buffer = "";
    const take = (line) => {
      if (!line.trim()) return;
      const event = parseLine(line.trim());
      if (event.sessionId) seen.sessionId = event.sessionId;
      if (event.text) seen.text.push(event.text);
      if (event.final !== undefined) seen.final = event.final;
      if (event.error) seen.error = event.error;
    };
    child.stdout.on("data", (chunk) => {
      log.write(chunk);
      buffer += chunk.toString("utf8");
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        take(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
      }
    });
    child.stderr.on("data", (chunk) => {
      log.write(chunk);
      seen.text.push(chunk.toString("utf8"));
    });
    let finished = false;
    const finish = (code, spawnError) => {
      if (finished) return;
      finished = true;
      take(buffer);
      log.end(`\n=== exit ${spawnError ? `(${spawnError})` : code}\n`);
      resolve({ code, spawnError, ...seen });
    };
    child.on("error", (error) => finish(-1, error.message));
    child.on("close", (code) => finish(code));
  });
}

export async function runAgent(dir) {
  let task = readTask(dir);
  const repo = repoAt(task.repoMain);
  const nextFile = path.join(dir, "next-message.txt");
  let message = null;
  if (fs.existsSync(nextFile)) {
    message = fs.readFileSync(nextFile, "utf8");
    fs.rmSync(nextFile, { force: true });
  }
  // the lead's handoff note gives every agent the project's goal and decisions
  const note = readHandoff(repo)?.note;
  const context = note ? `\n\n---\nThe lead's notes on the project, for context (your task above comes first):\n${note}` : "";
  let prompt = message ? message + AGENT_RULES : task.prompt + AGENT_RULES + context;
  let resume = message ? task.sessionId : null;
  task.agentPid = process.pid;
  task.status = "running";
  writeTask(task);

  for (;;) {
    const turn = await runClaude(task, task.account, prompt, resume);
    task = { ...readTask(dir), claudePid: null };
    if (turn.sessionId) task.sessionId = turn.sessionId;
    if (fs.existsSync(path.join(dir, "stop"))) {
      fs.rmSync(path.join(dir, "stop"), { force: true });
      task.status = "stopped";
      writeTask(task);
      return;
    }
    const transcript = [turn.final, turn.error, turn.text.slice(-5).join("")].filter(Boolean).join("\n");
    if (looksLikeLimit(transcript)) {
      const resets = resetTime(transcript);
      task.limits.push({ account: task.account, at: new Date().toISOString(), ...(resets && { resetsAt: new Date(resets).toISOString() }) });
      writeTask(task);
      let next;
      let waitedNow = false;
      try {
        next = pickAccount(repo, {});
      } catch (error) {
        // every account is out: wait for a reset instead of giving up, then
        // retry the account whose limit lifts first
        if (!/usage limit/.test(error.message) || (task.waitedMs || 0) > MAX_LIMIT_WAIT_MS) {
          task.status = "failed";
          task.error = error.message;
          writeTask(task);
          return;
        }
        commitLeftovers(task.worktree, `crew: work in progress (${task.account} hit its usage limit)`);
        const last = (a) => task.limits.filter((l) => l.account === a).at(-1);
        const resetAt = (a) => Date.parse(last(a).resetsAt) || 0; // 0: the message didn't say
        const names = [...new Set(task.limits.map((l) => l.account))];
        // sleep in steps until some account's stated reset has passed (or, if it didn't say, one poll)
        do {
          const known = names.map(resetAt).filter((t) => t > Date.now());
          const sleep = Math.min(LIMIT_WAIT_MS, known.length ? Math.min(...known) + 60 * 1000 - Date.now() : LIMIT_WAIT_MS);
          task.waitingUntil = new Date(Date.now() + sleep).toISOString();
          task.waitedMs = (task.waitedMs || 0) + sleep;
          writeTask(task);
          if (await sleepUnlessStopped(dir, sleep)) {
            task = { ...readTask(dir), status: "stopped" };
            writeTask(task);
            return;
          }
          // with a usage plan, keep polling until the plan lets an account in
        } while (!freeAccount(repo) && (readPlan() || names.every((a) => resetAt(a) > Date.now())) && task.waitedMs <= MAX_LIMIT_WAIT_MS);
        task = { ...readTask(dir), waitingUntil: null };
        waitedNow = true;
        // an account that's free now (maybe one this task never tried), else the one whose limit lifted first
        next = freeAccount(repo) || (readPlan() ? null : names.sort((a, b) => resetAt(a) - resetAt(b))[0]);
        if (!next) {
          task.status = "failed";
          task.error = "Waited for the usage plan to free an account, and none did.";
          writeTask(task);
          return;
        }
      }
      commitLeftovers(task.worktree, `crew: work in progress (${task.account} hit its usage limit)`);
      if (waitedNow) task.notes.push(`every account hit its usage limit; waited, then continued on ${next}`);
      if (next === task.account) {
        writeTask(task);
        prompt = "Your usage limit has reset. Carry on with the task where you left off.";
        resume = task.sessionId;
        continue;
      }
      if (!waitedNow) task.notes.push(`${task.account} hit its usage limit; continued on ${next}`);
      task.account = next;
      writeTask(task);
      // carry the conversation over to the next account, the way `move` does,
      // so it continues where it stopped; if that fails, start fresh from the
      // commits already in the worktree
      const from = task.limits.at(-1).account;
      try {
        moveChat({ from, to: next, dir: task.worktree, id: task.sessionId });
        prompt = "Your previous account ran out of usage, and this conversation moved to another account. Carry on with the task where you left off.";
        resume = task.sessionId;
      } catch {
        prompt =
          `${task.prompt}${AGENT_RULES}${context}\n\nAnother agent started this task in this worktree and ran out of usage. ` +
          `Look at the existing commits and files, then finish the task.`;
        resume = null;
      }
      continue;
    }
    commitLeftovers(task.worktree, `crew: ${task.title}`);
    task.turns.push({ account: task.account, at: new Date().toISOString(), code: turn.code });
    task.result = turn.final ?? (turn.text.join("").trim().slice(-4000) || null);
    task.error = turn.spawnError || turn.error || (turn.code === 0 ? null : `agent exited with code ${turn.code}`);
    task.status = task.error ? "failed" : "done";
    task.finishedAt = new Date().toISOString();
    writeTask(task);
    const { title, body } = finished(task);
    notify(title, body);
    return;
  }
}
