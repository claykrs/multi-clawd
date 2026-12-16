// A stand-in for `claude -p --output-format stream-json` in tests.
// It writes a file named after the account and the task, then reports.
//   FAKE_LIMITED=alt,work   those accounts answer with a usage-limit error
//   FAKE_LIMITED_FILE=path  same, read from that file on each run (tests change it mid-task)
//   FAKE_DELAY_MS=5000      take that long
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
    say({ type: "result", is_error: true, result: "Claude AI usage limit reached|1764200000", session_id: session });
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
