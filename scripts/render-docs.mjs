// Draws the README's terminal pictures from the program's real output.
// Each scene runs multi-clawd against a throwaway sandbox with made-up
// accounts, captures its coloured output, and writes it as an SVG terminal.
//
//   node scripts/render-docs.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "docs");
fs.mkdirSync(out, { recursive: true });

// ---- sandbox ----
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "multi-clawd-docs-"));
const home = path.join(sandbox, "home");
fs.mkdirSync(path.join(home, ".claude", "skills", "review"), { recursive: true });
fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}");
fs.writeFileSync(path.join(home, ".claude", "skills", "review", "SKILL.md"), "# review");
fs.writeFileSync(
  path.join(home, ".claude.json"),
  JSON.stringify({ oauthAccount: { emailAddress: "you@personal.dev" }, mcpServers: { github: { command: "gh-mcp" } } }),
);
const desktopData = path.join(sandbox, "desktop");
fs.mkdirSync(desktopData);
fs.writeFileSync(path.join(desktopData, "claude_desktop_config.json"), '{"mcpServers":{}}');

const env = {
  ...process.env,
  FORCE_COLOR: "1",
  MULTI_CLAWD_PLATFORM: "win32",
  MULTI_CLAWD_HOME: path.join(sandbox, "alts"),
  MULTI_CLAWD_USER_HOME: home,
  MULTI_CLAWD_MAIN_CODE_DIR: path.join(home, ".claude"),
  MULTI_CLAWD_MAIN_CODE_JSON: path.join(home, ".claude.json"),
  MULTI_CLAWD_DESKTOP_EXE: "C:\\Users\\you\\AppData\\Local\\Microsoft\\WindowsApps\\claude-desktop.exe",
  MULTI_CLAWD_DESKTOP_MAIN_DATA: desktopData,
  MULTI_CLAWD_NO_PATH: "1",
  MULTI_CLAWD_NO_SHORTCUTS: "1",
};
const cli = (...args) =>
  execFileSync(process.execPath, [path.join(root, "bin", "multi-clawd.js"), ...args], { env, encoding: "utf8" });
const signIn = (name, email) => {
  const dir = path.join(env.MULTI_CLAWD_HOME, "profiles", name, "code");
  fs.writeFileSync(path.join(dir, ".credentials.json"), "{}");
  const file = path.join(dir, ".claude.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...json, oauthAccount: { emailAddress: email } }));
};

cli("--version"); // the first run sets up /multi-clawd; keep that out of the pictures
const addOutput = cli("add", "work").replace(/\r/g, "");
cli("add", "alt");
signIn("work", "you@company.com");
const listOutput = cli("list");

process.env.MULTI_CLAWD_HOME = env.MULTI_CLAWD_HOME;
process.env.MULTI_CLAWD_USER_HOME = home;
process.env.MULTI_CLAWD_MAIN_CODE_JSON = env.MULTI_CLAWD_MAIN_CODE_JSON;
process.env.MULTI_CLAWD_DESKTOP_EXE = env.MULTI_CLAWD_DESKTOP_EXE;
process.env.FORCE_COLOR = "1";
const { renderPicker } = await import("../src/ui.js");
const profiles = await import("../src/profiles.js");
const items = [
  { name: "main", color: "#d97757", code: true, desktop: true, account: profiles.mainAccount() },
  ...profiles.list().map((p) => ({ ...p, account: p.account.email })),
];
const pickerOutput = renderPicker({ items, index: 1 });

// signing work in as your main account is the mix-up doctor catches
signIn("alt", "you@personal.dev");
let doctorOutput;
try {
  doctorOutput = cli("doctor");
} catch (error) {
  doctorOutput = error.stdout; // doctor exits 1 when it finds something
}

// a crew at work on one project: stand-in Claudes from the tests do the work
const project = path.join(sandbox, "projects", "my-game");
fs.mkdirSync(project, { recursive: true });
const g = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
g(project, "init", "-q", "-b", "main");
g(project, "config", "user.name", "you");
g(project, "config", "user.email", "you@personal.dev");
fs.writeFileSync(path.join(project, "README.md"), "# my game\n");
g(project, "add", ".");
g(project, "commit", "-q", "-m", "start");
signIn("alt", "you@other.dev");
process.env.MULTI_CLAWD_CLAUDE = env.MULTI_CLAWD_CLAUDE = `"${process.execPath}" "${path.join(root, "test", "fakes", "claude.js")}"`;
process.env.MULTI_CLAWD_ASSUME_SIGNED_IN = env.MULTI_CLAWD_ASSUME_SIGNED_IN = "1";
process.env.MULTI_CLAWD_MAIN_CODE_DIR = env.MULTI_CLAWD_MAIN_CODE_DIR;
const crew = await import("../src/crew.js");
const repo = crew.repoAt(project);
const tags = crew.launch(crew.createTask(repo, { prompt: "Add tags", title: "Tags: #words in a note, list #tag", account: "work", lead: "main", model: "haiku" }));
const exporter = crew.launch(crew.createTask(repo, { prompt: "Add export", title: "notes export as a Markdown checklist", account: "alt", lead: "main", model: "haiku" }));
await crew.wait(repo, [tags.id, exporter.id], { timeoutMs: 60000, pollMs: 200 });
crew.merge(repo, tags.id);
process.env.FAKE_DELAY_MS = "60000";
const review = crew.launch(crew.createTask(repo, { prompt: "Review export", title: "Review the export branch", account: "work", lead: "main", agentType: "reviewer", model: "sonnet" }));
await new Promise((r) => setTimeout(r, 1500));
crew.writeHandoff(repo, "Notes app: tags merged, export in review, search next.", "main");
const crewOutput = execFileSync(process.execPath, [path.join(root, "bin", "multi-clawd.js"), "crew"], { env, cwd: project, encoding: "utf8" });
crew.stop(repo, review.id);
await new Promise((r) => setTimeout(r, 1000));
for (const t of crew.listTasks(repo)) fs.rmSync(t.worktree, { recursive: true, force: true });

fs.rmSync(sandbox, { recursive: true, force: true });

// ---- ANSI to SVG ----
const PALETTE = {
  fg: "#e6edf3",
  dim: "#7d8590",
  31: "#ff7b72",
  32: "#3fb950",
  33: "#d29922",
  34: "#58a6ff",
  35: "#d2a8ff",
  36: "#39c5cf",
};
const CHAR = 8.43;
const LINE = 21;
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function spans(line) {
  const parts = [];
  let style = { bold: false, dim: false, color: null };
  const re = /\x1b\[([\d;]*)m/g;
  let last = 0;
  let match;
  const push = (text) => text && parts.push({ text, ...style });
  while ((match = re.exec(line))) {
    push(line.slice(last, match.index));
    last = re.lastIndex;
    const codes = match[1].split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === 0) style = { bold: false, dim: false, color: null };
      else if (code === 1) style = { ...style, bold: true };
      else if (code === 2) style = { ...style, dim: true };
      else if (code === 22) style = { ...style, bold: false, dim: false };
      else if (code === 39) style = { ...style, color: null };
      else if (code === 38 && codes[i + 1] === 2) {
        const [r, g, b] = codes.slice(i + 2, i + 5);
        style = { ...style, color: `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}` };
        i += 4;
      } else if (PALETTE[code]) style = { ...style, color: PALETTE[code] };
    }
  }
  push(line.slice(last));
  return parts;
}

function terminal(name, title, command, output) {
  const lines = [`\x1b[32m❯\x1b[39m ${command}`, ...output.replace(/\s+$/, "").split("\n")];
  const width = Math.max(560, Math.ceil(Math.max(...lines.map((l) => l.replace(/\x1b\[[\d;]*m/g, "").length)) * CHAR) + 48);
  const height = 52 + lines.length * LINE + 20;
  const body = lines
    .map((line, i) => {
      const y = 62 + i * LINE;
      const tspans = spans(line)
        .map((p) => {
          const fill = p.color || (p.dim ? PALETTE.dim : PALETTE.fg);
          const attrs = [`fill="${fill}"`];
          if (p.bold) attrs.push('font-weight="700"');
          if (p.dim && p.color) attrs.push('opacity="0.7"');
          return `<tspan ${attrs.join(" ")}>${escape(p.text)}</tspan>`;
        })
        .join("");
      return `  <text x="24" y="${y}" xml:space="preserve">${tspans}</text>`;
    })
    .join("\n");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}">
  <rect width="${width}" height="${height}" rx="12" fill="#0d1117"/>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="11.5" fill="none" stroke="#30363d"/>
  <circle cx="22" cy="20" r="6" fill="#ff5f57"/><circle cx="42" cy="20" r="6" fill="#febc2e"/><circle cx="62" cy="20" r="6" fill="#28c840"/>
  <text x="${width / 2}" y="25" fill="#7d8590" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="13" text-anchor="middle">${escape(title)}</text>
  <g font-family="Cascadia Mono, Consolas, SFMono-Regular, Menlo, monospace" font-size="14">
${body}
  </g>
</svg>
`;
  fs.writeFileSync(path.join(out, name), svg);
  console.log(`wrote docs/${name}`);
}

terminal("picker.svg", "multi-clawd", "multi-clawd", pickerOutput);
terminal("add.svg", "multi-clawd add", "multi-clawd add work", addOutput);
terminal("list.svg", "multi-clawd list", "multi-clawd list", listOutput);
terminal("doctor.svg", "multi-clawd doctor", "multi-clawd doctor", doctorOutput);
terminal("crew.svg", "multi-clawd crew", "multi-clawd crew", crewOutput);
