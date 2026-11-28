// Draws docs/chat.svg, a Claude Code chat leading a crew, from the transcript
// of a real run (claude -p ... --output-format stream-json --verbose).
//
//   node scripts/render-chat.mjs <run.jsonl> [docs/chat.svg]
//
// Every line comes from the transcript: the prompt, what the lead said, each
// crew tool it called and the first line of what came back.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [input, output = path.join(root, "docs", "chat.svg")] = process.argv.slice(2);
if (!input) throw new Error("Usage: node scripts/render-chat.mjs <run.jsonl> [out.svg]");

const events = fs
  .readFileSync(input, "utf8")
  .split("\n")
  .filter((l) => l.trim().startsWith("{"))
  .map((l) => JSON.parse(l));

const COLORS = { fg: "#e6edf3", dim: "#8b949e", accent: "#d97757", ok: "#3fb950", tool: "#e6edf3", prompt: "#b1bac4" };
const WIDTH = 92; // characters per line
const wrap = (text, width = WIDTH) => {
  const out = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > width) {
        out.push(line);
        line = word;
      } else line = (line + " " + word).trim();
    }
    if (line) out.push(line);
  }
  return out;
};
const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// rows: [{ kind, text }] where kind picks the bullet and colour
const rows = [];
let prompt = null;
const results = new Map();
for (const e of events) {
  if (e.type === "user") {
    for (const block of e.message?.content || []) {
      if (block.type === "tool_result") {
        const text = Array.isArray(block.content) ? block.content.map((c) => c.text || "").join("") : String(block.content || "");
        results.set(block.tool_use_id, text);
      }
    }
  }
}
for (const e of events) {
  if (e.type === "system" && e.subtype === "init") continue;
  if (e.type !== "assistant") continue;
  for (const block of e.message?.content || []) {
    // what the lead says: its first paragraph is enough for a picture
    if (block.type === "text" && block.text.trim()) rows.push({ kind: "text", text: block.text.trim().split(/\n\s*\n/)[0] });
    if (block.type === "tool_use" && block.name.startsWith("mcp__crew__")) {
      const tool = block.name.replace("mcp__crew__", "");
      const input = block.input || {};
      const what = input.description || input.title || (input.ids ? input.ids.join(", ") : input.id) || "";
      const extra = [input.subagent_type, input.model].filter(Boolean).join(" · ");
      // first line of the answer, without local folder paths
      const result = ((results.get(block.id) || "").split("\n").find((l) => l.trim()) || "")
        .replace(/,? in [A-Za-z]:\\\S+/g, "")
        .replace(/\s*\(branch [^)]*\)/, "");
      rows.push({ kind: "tool", text: `crew · ${tool}${what ? ` (${what})` : ""}`, extra, result });
    }
  }
}
prompt = process.env.CHAT_PROMPT || "/multi-clawd";

// lay out
const lines = [];
wrap(prompt, WIDTH - 2).forEach((t, i) => lines.push({ text: `${i ? " " : ">"} ${t}`, color: COLORS.prompt, bg: true }));
lines.push({ text: "" });
for (const row of rows) {
  if (row.kind === "text") {
    const wrapped = wrap(row.text, WIDTH - 2);
    wrapped.forEach((t, i) => lines.push({ bullet: i === 0 ? "●" : " ", bulletColor: COLORS.fg, text: t, color: COLORS.fg }));
  } else {
    lines.push({ bullet: "●", bulletColor: COLORS.ok, text: row.text, color: COLORS.tool, bold: true, extra: row.extra });
    if (row.result) lines.push({ text: `  ⎿  ${short(row.result, WIDTH - 6)}`, color: COLORS.dim });
  }
  lines.push({ text: "" });
}
while (lines.at(-1)?.text === "") lines.pop();

const CHAR = 8.4;
const LINE = 21;
const W = Math.ceil(WIDTH * CHAR + 56);
const H = 52 + lines.length * LINE + 22;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const body = lines
  .map((l, i) => {
    const y = 64 + i * LINE;
    const parts = [];
    if (l.bg) parts.push(`<rect x="16" y="${y - 15}" width="${W - 32}" height="${LINE + 2}" rx="4" fill="#161b22"/>`);
    const x = 28;
    let tx = `<text x="${l.bullet ? x + 2 * CHAR : x}" y="${y}" fill="${l.color || COLORS.fg}"${l.bold ? ' font-weight="700"' : ""} xml:space="preserve">${esc(l.text)}`;
    if (l.extra) tx += `<tspan fill="${COLORS.dim}" font-weight="400">  ${esc(l.extra)}</tspan>`;
    tx += "</text>";
    if (l.bullet && l.bullet.trim()) parts.push(`<text x="${x}" y="${y}" fill="${l.bulletColor}">${l.bullet}</text>`);
    parts.push(tx);
    return parts.join("");
  })
  .join("\n  ");
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="A Claude Code chat leading a crew of agents">
  <rect width="${W}" height="${H}" rx="12" fill="#0d1117"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="11.5" fill="none" stroke="#30363d"/>
  <circle cx="22" cy="20" r="6" fill="#ff5f57"/><circle cx="42" cy="20" r="6" fill="#febc2e"/><circle cx="62" cy="20" r="6" fill="#28c840"/>
  <text x="${W / 2}" y="25" fill="#7d8590" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="13" text-anchor="middle">Claude Code</text>
  <g font-family="Cascadia Mono, Consolas, SFMono-Regular, Menlo, monospace" font-size="14">
  ${body}
  </g>
</svg>
`;
fs.writeFileSync(output, svg);
console.log(`wrote ${path.relative(root, output)} (${lines.length} lines)`);

// ---- the banner: the claw icon and name, next to a short cut of the same run ----

const iconSvg = fs.readFileSync(path.join(root, "docs", "icon.svg"), "utf8");
const iconInner = iconSvg.slice(iconSvg.indexOf("<defs>"), iconSvg.lastIndexOf("</svg>")).replace(/id="(bg|claw)"/g, 'id="icon-$1"').replace(/url\(#(bg|claw)\)/g, "url(#icon-$1)");
const BW = 64; // characters per line in the banner's chat
const keep = new Set(["delegate", "wait", "merge", "reply"]);
const small = [];
small.push({ text: `> ${short(prompt, BW - 2)}`, color: COLORS.prompt, bg: true });
small.push({ text: "" });
for (const row of rows) {
  if (row.kind === "tool") {
    const tool = row.text.split(" · ")[1].split(" ")[0];
    if (!keep.has(tool)) continue;
    small.push({ bullet: "●", bulletColor: COLORS.ok, text: short(row.text, BW - 10), bold: true, extra: row.extra });
    if (tool === "merge" || tool === "reply") small.push({ text: `  ⎿  ${short(row.result, BW - 6)}`, color: COLORS.dim });
  }
}
const final = rows.filter((r) => r.kind === "text").at(-1);
if (final) {
  small.push({ text: "" });
  wrap(final.text.split(/(?<=\.)\s/)[0], BW - 2).forEach((t, i) => small.push({ bullet: i === 0 ? "●" : " ", bulletColor: COLORS.fg, text: t }));
}
const SC = 7.4;
const SL = 17.5;
const PW = Math.ceil(BW * SC + 40);
const PX = 1280 - 56 - PW;
const PY = 28;
const PH = 40 + small.length * SL + 14;
const BH = Math.max(340, PY * 2 + PH);
const smallBody = small
  .map((l, i) => {
    const y = PY + 48 + i * SL;
    const parts = [];
    if (l.bg) parts.push(`<rect x="${PX + 12}" y="${y - 13}" width="${PW - 24}" height="${SL + 2}" rx="4" fill="#161b22"/>`);
    const x = PX + 20;
    let tx = `<text x="${l.bullet ? x + 2 * SC : x}" y="${y}" fill="${l.color || COLORS.fg}"${l.bold ? ' font-weight="700"' : ""} xml:space="preserve">${esc(l.text)}`;
    if (l.extra) tx += `<tspan fill="${COLORS.dim}" font-weight="400">  ${esc(l.extra)}</tspan>`;
    tx += "</text>";
    if (l.bullet && l.bullet.trim()) parts.push(`<text x="${x}" y="${y}" fill="${l.bulletColor}">${l.bullet}</text>`);
    parts.push(tx);
    return parts.join("");
  })
  .join("\n    ");
const ty = BH / 2;
const banner = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="${BH}" viewBox="0 0 1280 ${BH}" role="img" aria-label="multi-clawd: type /multi-clawd in a Claude Code chat and it leads a crew of agents, here adding two features to a notes app in parallel">
  <defs>
    <linearGradient id="banner-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0d1117"/>
      <stop offset="1" stop-color="#161b22"/>
    </linearGradient>
    <radialGradient id="banner-glow" cx="0.25" cy="0.4" r="0.5">
      <stop offset="0" stop-color="#d97757" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#d97757" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="${BH}" rx="18" fill="url(#banner-bg)"/>
  <rect width="1280" height="${BH}" rx="18" fill="url(#banner-glow)"/>
  <g transform="translate(72 ${ty - 118}) scale(0.72)">${iconInner}</g>
  <g font-family="Cascadia Mono, Consolas, SFMono-Regular, Menlo, monospace">
    <text x="72" y="${ty + 22}" fill="#e6edf3" font-size="56" font-weight="700">multi<tspan fill="#d97757">-</tspan>clawd</text>
    <text x="74" y="${ty + 62}" fill="#9ba7b4" font-size="19">Type /multi-clawd in any Claude Code chat,</text>
    <text x="74" y="${ty + 88}" fill="#9ba7b4" font-size="19">and it leads a crew of agents in parallel.</text>
  </g>
  <g>
    <rect x="${PX}" y="${PY}" width="${PW}" height="${PH}" rx="12" fill="#0d1117" stroke="#30363d"/>
    <circle cx="${PX + 20}" cy="${PY + 18}" r="5" fill="#ff5f57"/><circle cx="${PX + 37}" cy="${PY + 18}" r="5" fill="#febc2e"/><circle cx="${PX + 54}" cy="${PY + 18}" r="5" fill="#28c840"/>
    <text x="${PX + PW / 2}" y="${PY + 22}" fill="#7d8590" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="12" text-anchor="middle">Claude Code</text>
    <g font-family="Cascadia Mono, Consolas, SFMono-Regular, Menlo, monospace" font-size="12.5">
    ${smallBody}
    </g>
  </g>
</svg>
`;
fs.writeFileSync(path.join(root, "docs", "banner.svg"), banner);
console.log(`wrote docs/banner.svg (${small.length} chat lines)`);
