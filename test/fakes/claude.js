// A stand-in for `claude -p --output-format stream-json` in tests.
// It writes a file named after the account and the task, then reports.
//   FAKE_LIMITED=alt,work   those accounts answer with a usage-limit error
//   FAKE_DELAY_MS=5000      take that long
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const resume = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
const flag = (name) => (args.includes(name) ? ` ${name} ${args[args.indexOf(name) + 1]}` : "");
const dir = process.env.CLAUDE_CONFIG_DIR;
const account = dir ? path.basename(path.dirname(dir)) : "main";
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

let prompt = "";
process.stdin.on("data", (chunk) => (prompt += chunk));
process.stdin.on("end", async () => {
  const session = resume || `session-${account}-${Date.now()}`;
  say({ type: "system", subtype: "init", session_id: session });
  if ((process.env.FAKE_LIMITED || "").split(",").includes(account)) {
    say({ type: "result", is_error: true, result: "Claude AI usage limit reached|1764200000", session_id: session });
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_DELAY_MS || 0)));
  const name = `${account}${resume ? "-followup" : ""}.txt`;
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: name } }] } });
  fs.writeFileSync(name, `${prompt.split("\n")[0]}\n`);
  say({ type: "assistant", message: { content: [{ type: "text", text: `Wrote ${name}.` }] } });
  say({ type: "result", is_error: false, result: `Done as ${account}${resume ? " (follow-up)" : ""}.${flag("--agent")}${flag("--model")}`, session_id: session });
});
