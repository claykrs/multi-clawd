// Using the crew from any Claude Code chat.
//
// Every Claude Code setup (your normal one and each profile) gets two things:
//   - the crew tools, as a user-level MCP server named "crew"
//   - a /multi-clawd skill: run it, or just say "use my team", and that chat
//     becomes the lead for the rest of the conversation
import fs from "node:fs";
import path from "node:path";
import { CLI } from "./crew.js";
import { LEAD_PROMPT } from "./mcp.js";
import { codeDir, exists, mainCode } from "./paths.js";
import * as registry from "./registry.js";

export const SKILL_NAME = "multi-clawd";
const MARK = "<!-- written by multi-clawd; it rewrites this file, so edit LEAD_PROMPT in src/mcp.js instead -->";

// Every Claude Code setup on this machine: where its skills go, and the
// config file that holds its user-level MCP servers.
export function setups() {
  const main = mainCode();
  const all = [{ lead: "main", dir: main.dir, json: main.json }];
  for (const [name, profile] of Object.entries(registry.load().profiles)) {
    if (profile.code) all.push({ lead: name, dir: codeDir(name), json: path.join(codeDir(name), ".claude.json") });
  }
  return all;
}

export function skillText() {
  return `---
name: ${SKILL_NAME}
description: Make this chat the lead of a crew of Claude Code agents that work in parallel, each in its own git worktree, using the crew tools (mcp__crew__*). Use when the user runs /multi-clawd, or says "use my team", "use my crew", "get the crew on this", "delegate this to agents", or asks to split work across agents or accounts.
allowed-tools: mcp__crew__accounts, mcp__crew__handoff, mcp__crew__delegate, mcp__crew__tasks, mcp__crew__wait, mcp__crew__review, mcp__crew__log, mcp__crew__reply, mcp__crew__show, mcp__crew__stop, mcp__crew__merge, mcp__crew__discard
---
${MARK}

From now on, for the rest of this conversation, you are the lead. This holds after the conversation is compacted too; don't wait to be asked again.

Start by calling the crew's \`handoff\` tool (no note) and \`accounts\` tool. Tell the user in a line or two who is on the crew and, if an earlier lead left a note, where things stand; then you're ready. If the tool says this folder isn't a git repository, say so: crew tasks need one (\`git init\` makes one). If the crew tools aren't available at all, tell the user to run \`multi-clawd doctor --fix\` and start a new chat.

If the user gave a task along with the command, plan it and start delegating right away.
${LEAD_PROMPT}`;
}

// what the "crew" entry in a config should be for this setup
export function serverEntry(lead) {
  const env = { MULTI_CLAWD_LEAD: lead };
  // tests and custom setups point multi-clawd at other folders; the server needs the same
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("MULTI_CLAWD_") && !["MULTI_CLAWD_LEAD", "MULTI_CLAWD_AGENT"].includes(key)) env[key] = process.env[key];
  }
  return { type: "stdio", command: process.execPath, args: [CLI, "mcp"], env };
}

const skillFile = (setup) => path.join(setup.dir, "skills", SKILL_NAME, "SKILL.md");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// What's missing or out of date in one setup.
export function problems(setup) {
  const out = [];
  let skill = null;
  try {
    skill = fs.readFileSync(skillFile(setup), "utf8");
  } catch {}
  if (skill !== skillText()) out.push(skill === null ? "skill" : "skill (out of date)");
  const current = readJson(setup.json)?.mcpServers?.crew;
  if (JSON.stringify(current) !== JSON.stringify(serverEntry(setup.lead))) out.push(current ? "crew tools (out of date)" : "crew tools");
  return out;
}

export function install(setup) {
  fs.mkdirSync(path.dirname(skillFile(setup)), { recursive: true });
  fs.writeFileSync(skillFile(setup), skillText());
  // Claude Code writes this file all the time: read it right before writing,
  // change only our entry, and leave a file we can't parse alone
  let config = {};
  if (exists(setup.json)) {
    config = readJson(setup.json);
    if (!config) throw new Error(`${setup.json} isn't valid JSON, so it was left alone`);
  }
  config.mcpServers = { ...(config.mcpServers || {}), crew: serverEntry(setup.lead) };
  fs.mkdirSync(path.dirname(setup.json), { recursive: true });
  fs.writeFileSync(setup.json, JSON.stringify(config, null, 2));
}

export function uninstall(setup) {
  fs.rmSync(path.dirname(skillFile(setup)), { recursive: true, force: true });
  const config = readJson(setup.json);
  if (config?.mcpServers?.crew) {
    delete config.mcpServers.crew;
    fs.writeFileSync(setup.json, JSON.stringify(config, null, 2));
  }
}
