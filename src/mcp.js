// The lead's tools, as a small MCP server over stdio (no dependencies).
// Claude Code starts it for the lead: `multi-clawd mcp`.
import readline from "node:readline";
import * as crew from "./crew.js";
import { openTerminal } from "./repo.js";

const lead = () => process.env.MULTI_CLAWD_LEAD || "main";
const repo = () => {
  const found = crew.repoAt(process.cwd());
  if (!found) throw new Error("The lead isn't inside a git repository; crew tasks need one.");
  return found;
};

const trim = (text, max) => (text && text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text || "");

function summary(task) {
  const lines = [`${task.id} [${task.status}] ${task.account}: ${task.title}`];
  if (task.notes?.length) lines.push(`  notes: ${task.notes.join("; ")}`);
  if (task.error) lines.push(`  error: ${trim(task.error, 500)}`);
  return lines.join("\n");
}

function watch(task) {
  return openTerminal(`agent ${task.account} · ${task.id}`, task.worktree, `"${process.execPath}" "${crew.CLI}" watch ${task.id}`);
}

const TOOLS = [
  {
    name: "accounts",
    description: "Which Claude accounts can take tasks, how busy each is, which are at their usage limit, and the agent types you can delegate to.",
    inputSchema: { type: "object", properties: {} },
    run() {
      const r = repo();
      const running = crew.listTasks(r).filter((t) => t.status === "running");
      const limited = crew.limitedAccounts(r);
      return crew
        .accounts()
        .map((a) => `${a}${a === lead() ? " (you, the lead)" : ""}: ${running.filter((t) => t.account === a).length} running${limited.has(a) ? ", at its usage limit" : ""}`)
        .join("\n")
        .concat(`\nagent types: ${crew.agentTypes(r).join(", ") || "none of your own; agents run as general agents"}`);
    },
  },
  {
    name: "delegate",
    description:
      "Start an agent on another Claude account, like your own Agent tool but in parallel on that account's usage. It's a full Claude Code session in its own git worktree and branch (started from your current branch), so agents never collide, and it can use its own subagents. It runs the project's tests before it reports. Returns at once with a task id; use wait for its report. The agent doesn't see this conversation, so the prompt must stand alone.",
    inputSchema: {
      type: "object",
      properties: {
        description: { type: "string", description: "A short (3-5 word) description of the task." },
        prompt: { type: "string", description: "The task for the agent: goal, files, constraints, and how to check the work." },
        subagent_type: { type: "string", description: "Run as one of your agent types (for example a reviewer or tester); accounts lists them. Leave out for a general agent." },
        model: { type: "string", description: "sonnet, opus, haiku or a full model id. A faster model for simple tasks, the strongest for hard ones. Leave out for the account's default." },
        account: { type: "string", description: "A specific account. Leave out to pick automatically: other accounts first, then the least busy." },
        visible: { type: "boolean", description: "Open a terminal tab that shows the agent working live. Default false." },
      },
      required: ["prompt"],
    },
    run({ description, prompt, subagent_type, model, account, visible, task, title }) {
      const created = crew.createTask(repo(), {
        prompt: prompt ?? task,
        title: description ?? title,
        account,
        lead: lead(),
        agentType: subagent_type,
        model,
      });
      crew.launch(created);
      const shown = visible ? watch(created) : false;
      const as = [created.agentType && `as ${created.agentType}`, created.model && `on ${created.model}`].filter(Boolean).join(", ");
      return `Started ${created.id} on the ${created.account} account${as ? ` (${as})` : ""}, in ${created.worktree} (branch ${created.branch}).${shown ? " Opened a tab showing it." : ""}`;
    },
  },
  {
    name: "handoff",
    description:
      "The lead's handoff note for this project: a short running summary (the goal, decisions made, what each task is for, what's next) that the next lead reads first. Call with no note to read it. Call with a note to replace it; write the whole summary each time, not just what changed.",
    inputSchema: { type: "object", properties: { note: { type: "string", description: "The full summary to save, in Markdown. Leave out to read." } } },
    run({ note }) {
      const r = repo();
      if (note !== undefined) {
        if (!note.trim()) throw new Error("The note is empty; nothing was saved.");
        crew.writeHandoff(r, note, lead());
        return "Saved. The next lead will read it first.";
      }
      const saved = crew.readHandoff(r);
      if (!saved) return "No handoff note yet: this is a fresh start. Write one once you have a plan.";
      return `Handoff note${saved.by ? ` from ${saved.by}, ${saved.at}` : ""}:\n\n${saved.note}`;
    },
  },
  {
    name: "tasks",
    description: "Every crew task in this repo and its state.",
    inputSchema: { type: "object", properties: {} },
    run() {
      const all = crew.listTasks(repo());
      return all.length ? all.map(summary).join("\n") : "No tasks yet.";
    },
  },
  {
    name: "wait",
    description: "Wait until tasks finish (all of them, or the first one with any=true), then get their reports. Times out after timeout_seconds (default 600) and says which are still running.",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" } },
        any: { type: "boolean" },
        timeout_seconds: { type: "number" },
      },
      required: ["ids"],
    },
    async run({ ids, any, timeout_seconds }) {
      const { timedOut, tasks } = await crew.wait(repo(), ids, { any, timeoutMs: (timeout_seconds ?? 600) * 1000 });
      const parts = tasks.map((t) => `${summary(t)}${t.result ? `\n  report:\n${trim(t.result, 6000)}` : ""}`);
      return `${timedOut ? "Timed out; some tasks are still running.\n\n" : ""}${parts.join("\n\n")}`;
    },
  },
  {
    name: "review",
    description: "An agent's report, commits and full diff against where it started, to review before merging.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run({ id }) {
      const r = repo();
      const task = crew.getTask(r, id);
      const d = crew.diff(r, id);
      return [
        summary(task),
        `report:\n${trim(task.result, 6000) || "(none yet)"}`,
        `commits:\n${d.commits}`,
        d.uncommitted ? `uncommitted:\n${d.uncommitted}` : "",
        `diffstat:\n${d.stat}`,
        `diff:\n${trim(d.patch, 40000)}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  },
  {
    name: "log",
    description: "The end of an agent's live output, to see what it's doing right now.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, chars: { type: "number" } }, required: ["id"] },
    run({ id, chars }) {
      return crew.logTail(crew.getTask(repo(), id), chars ?? 4000) || "(no output yet)";
    },
  },
  {
    name: "reply",
    description: "Send follow-up instructions (review feedback, fixes) to a finished task. It continues in the same conversation and worktree.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, message: { type: "string" } }, required: ["id", "message"] },
    run({ id, message }) {
      const task = crew.reply(repo(), id, message);
      return `${task.id} is working on your reply (${task.account}).`;
    },
  },
  {
    name: "show",
    description: "Open a terminal tab that shows a task's agent working, so the user can watch it.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run({ id }) {
      return watch(crew.getTask(repo(), id)) ? `Opened a tab for ${id}.` : "Couldn't open a terminal here.";
    },
  },
  {
    name: "stop",
    description: "Stop a running task. Its worktree and commits are kept.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run({ id }) {
      return summary(crew.stop(repo(), id));
    },
  },
  {
    name: "merge",
    description: "Merge a finished task's branch into your current branch and remove its worktree. Only after you've reviewed it and the tests pass. On conflicts nothing changes and the files are listed.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run({ id }) {
      const result = crew.merge(repo(), id);
      if (result.ok) return result.already ? `${id} was already merged.` : `Merged ${id}.`;
      if (result.conflicts?.length) return `Not merged: ${id} conflicts with your branch in:\n${result.conflicts.join("\n")}\nNothing was changed. Ask the agent to rebase onto your branch with reply, or resolve it yourself.`;
      return `Not merged: ${result.reason}`;
    },
  },
  {
    name: "discard",
    description: "Throw a task's work away: stop it and delete its worktree and branch.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    run({ id }) {
      return summary(crew.discard(repo(), id));
    },
  },
];

export function serve(input = process.stdin, output = process.stdout) {
  const send = (message) => output.write(`${JSON.stringify(message)}\n`);
  const rl = readline.createInterface({ input });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => send({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
    if (msg.id === undefined) return; // notifications need no answer
    switch (msg.method) {
      case "initialize":
        return reply({
          protocolVersion: msg.params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "crew", version: "1" },
        });
      case "ping":
        return reply({});
      case "tools/list":
        if (process.env.MULTI_CLAWD_AGENT) return reply({ tools: [] }); // agents don't run crews of their own
        return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === msg.params?.name);
        if (!tool) return fail(-32602, `Unknown tool ${msg.params?.name}`);
        try {
          const text = await tool.run(msg.params.arguments || {});
          return reply({ content: [{ type: "text", text: String(text) }] });
        } catch (error) {
          return reply({ content: [{ type: "text", text: error.message }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  });
  return new Promise((resolve) => rl.on("close", resolve));
}

export const LEAD_PROMPT = `
# You lead a crew

You are the lead of a crew of Claude Code agents. They run on the user's Claude accounts (several agents can share one account, splitting its usage) and work in parallel on this repository, each in its own git worktree and branch, so they never edit the same files.

Use the crew tools (accounts, handoff, delegate, tasks, wait, review, log, reply, show, stop, merge, discard) when work splits into parts that can be done at the same time, or when a part is big enough to hand off. Small things are faster to just do yourself.

Keep the handoff note current. Read it first (handoff with no note): an earlier lead may have left the goal, decisions and next steps, and tasks may still be running. Then update it whenever something important changes (a plan, a delegation, a merge, a decision the user made), so that if this chat ends or this account runs out of usage, a new lead on any account can carry on. Keep it short: the goal, the decisions, each open task and what it's for, and what's next.

How to run the crew well:
- Plan first. Split the work into tasks that don't touch the same files, and say in each task which files are its own.
- Each task must stand alone: the agent doesn't see this conversation. Give it the goal, the files, the constraints, and how to check its work (which tests to run).
- delegate returns immediately. Start every independent task, then wait for them together.
- Delegate like you use your own Agent tool: a short description, a prompt that stands alone, an agent type when one fits (a reviewer to check another agent's branch, a tester to write tests), and a model that fits the task (a fast one for simple work, the strongest for hard work).
- Review every result before merging: read the report and the diff with review. Agents run the tests before they report; never merge work whose report doesn't show the tests passing. If something is wrong, send it back with reply; the agent continues with its own context.
- Merge only work you've reviewed and tested. If a merge conflicts, have the agent rebase onto your branch (reply) or fix it yourself.
- An account at its usage limit hands its task to the next account automatically; you'll see it in the task's notes.
- Use visible: true (or show) when the user wants to watch an agent work.
- Tell the user what you delegated, to whom, and what you merged.
`;
