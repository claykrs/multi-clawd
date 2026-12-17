// A stand-in for `claude -p --output-format stream-json` in tests.
// It writes a file named after the account and the task, then reports.
//   FAKE_LIMITED=alt,work   those accounts answer with a usage-limit error
//   FAKE_LIMITED_FILE=path  same, read from that file on each run (tests change it mid-task)
//   FAKE_LIMIT_RESET_AT=1764200000  (with FAKE_LIMITED*) the limit error says when it lifts, epoch seconds
//   FAKE_DELAY_MS=5000      take that long
//   FAKE_INTERACTIVE=1      act like an interactive session instead: print "RAN <account> <args>", write
//                           the transcript, and if the account is in FAKE_LIMITED (and this isn't a
//                           --resume), write Claude Code's usage-limit line (resetting at FAKE_RESETS_AT,
//                           epoch seconds) and stay open until ended; else exit with FAKE_EXIT
//   FAKE_SWITCH_TO=alt      (interactive) ask the launcher to switch this session to that account, as /switch does
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "login") {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json");
  let json = {};
  try {
    json = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  fs.writeFileSync(file, JSON.stringify({ ...json, oauthAccount: { emailAddress: process.env.FAKE_LOGIN_EMAIL } }));
  process.exit(0);
}
const resume = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
const flag = (name) => (args.includes(name) ? ` ${name} ${args[args.indexOf(name) + 1]}` : "");
const dir = process.env.CLAUDE_CONFIG_DIR;
const account = dir ? path.basename(path.dirname(dir)) : "main";
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

if (process.env.FAKE_INTERACTIVE) {
  const session = resume || "session-new";
  const chats = path.join(dir || process.env.MULTI_CLAWD_MAIN_CODE_DIR, "projects", path.resolve(process.cwd()).replace(/[^A-Za-z0-9]/g, "-"));
  const transcript = path.join(chats, `${session}.jsonl`);
  fs.mkdirSync(chats, { recursive: true });
  fs.appendFileSync(transcript, `${JSON.stringify({ type: "user", sessionId: session })}\n`);
  console.log(`RAN ${account} ${args.join(" ")}`);
  // another session's limit, landing in this folder: FAKE_OTHER_LIMIT=moved (an old
  // line in a chat that was just moved here) or =live (a fresh one while both run)
  const other = process.env.FAKE_OTHER_LIMIT;
  if (other) {
    const sessions = path.join(dir || process.env.MULTI_CLAWD_MAIN_CODE_DIR, "sessions");
    fs.mkdirSync(sessions, { recursive: true });
    for (const pid of [process.pid, process.ppid]) fs.writeFileSync(path.join(sessions, `${pid}.json`), JSON.stringify({ pid, sessionId: session }));
    const timestamp = new Date(Date.now() - (other === "moved" ? 3600_000 : 0)).toISOString();
    const line = { type: "assistant", timestamp, sessionId: "other", message: { content: [{ type: "text", text: "You've hit your 5-hour limit" }] }, apiError: "usage_limit_reached" };
    setTimeout(() => fs.writeFileSync(path.join(chats, "other.jsonl"), `${JSON.stringify(line)}\n`), 300);
    setTimeout(() => process.exit(0), 1500);
  } else if (!resume && process.env.FAKE_SWITCH_TO) {
    // /switch: the session asks its launcher for another account, then waits to be ended
    const sessions = path.join(dir || process.env.MULTI_CLAWD_MAIN_CODE_DIR, "sessions");
    fs.mkdirSync(sessions, { recursive: true });
    for (const pid of [process.pid, process.ppid]) fs.writeFileSync(path.join(sessions, `${pid}.json`), JSON.stringify({ pid, sessionId: session }));
    setTimeout(() => fs.writeFileSync(process.env.MULTI_CLAWD_SWITCH, JSON.stringify({ to: process.env.FAKE_SWITCH_TO })), 200);
    setInterval(() => {}, 1000);
  } else
  if (!resume && (process.env.FAKE_LIMITED || "").split(",").includes(account)) {
    const resetsAt = Number(process.env.FAKE_RESETS_AT) || Math.floor(Date.now() / 1000) + 3600;
    const text = "You've hit your 5-hour limit · resets 9:50pm (America/Indiana/Indianapolis)";
    const line = { type: "assistant", isSidechain: false, sessionId: session, message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text }] }, apiError: "usage_limit_reached", apiErrorParams: { rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour" }, plan_limit_line: text } };
    fs.appendFileSync(transcript, `${JSON.stringify(line)}\n`);
    setInterval(() => {}, 1000); // the session stays open until it's ended
  } else {
    process.exit(Number(process.env.FAKE_EXIT || 0));
  }
} else {

let prompt = "";
process.stdin.on("data", (chunk) => (prompt += chunk));
process.stdin.on("end", async () => {
  const session = resume || `session-${account}-${Date.now()}`;
  const dirOf = process.env.CLAUDE_CONFIG_DIR || process.env.MULTI_CLAWD_MAIN_CODE_DIR;
  const chats = path.join(dirOf, "projects", path.resolve(process.cwd()).replace(/[^A-Za-z0-9]/g, "-"));
  if (resume && !fs.existsSync(path.join(chats, `${resume}.jsonl`))) {
    say({ type: "result", is_error: true, result: `No conversation found with session ID: ${resume}`, session_id: resume });
    process.exit(1);
  }
  fs.mkdirSync(chats, { recursive: true });
  fs.appendFileSync(path.join(chats, `${session}.jsonl`), "{}\n");
  say({ type: "system", subtype: "init", session_id: session });
  let limited = process.env.FAKE_LIMITED || "";
  try {
    limited += "," + fs.readFileSync(process.env.FAKE_LIMITED_FILE, "utf8");
  } catch {}
  if (limited.split(",").map((s) => s.trim()).includes(account)) {
    say({ type: "result", is_error: true, result: "Claude AI usage limit reached" + (process.env.FAKE_LIMIT_RESET_AT ? `|${process.env.FAKE_LIMIT_RESET_AT}` : ""), session_id: session });
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_DELAY_MS || 0)));
  const name = `${account}${resume ? "-followup" : ""}.txt`;
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: name } }] } });
  fs.writeFileSync(name, `${prompt.split("\n")[0]}\n`);
  say({ type: "assistant", message: { content: [{ type: "text", text: `Wrote ${name}.` }] } });
  const notes = prompt.includes("The lead's notes on the project") ? " Read the lead's notes." : "";
  say({ type: "result", is_error: false, result: `Done as ${account}${resume ? " (follow-up)" : ""}.${flag("--agent")}${flag("--model")}${notes}`, session_id: session });
});
}
