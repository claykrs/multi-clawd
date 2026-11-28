// How much each account has used in its current 5-hour window, from the chat
// logs Claude Code keeps on this PC (<config>/projects/**/*.jsonl). It never
// asks Anthropic and never touches a sign-in, so it only sees this PC's use.
import fs from "node:fs";
import path from "node:path";

const HOUR = 3600_000;
const WINDOW = 5 * HOUR;
const LIMIT = /hit your (?:5-hour |weekly |session )?limit|usage limit reached/i;

// Every log line from the last `ms`, read from the end of each file, so a
// 100 MB chat costs only its recent part.
function recentLines(projects, since) {
  const out = [];
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 3) visit(full, depth + 1);
      } else if (entry.name.endsWith(".jsonl")) {
        try {
          if (fs.statSync(full).mtimeMs >= since) out.push(...tail(full, since));
        } catch {}
      }
    }
  };
  visit(projects, 0);
  return out;
}

function tail(file, since) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const lines = [];
    let end = size;
    let carry = "";
    const chunk = 1 << 20;
    while (end > 0) {
      const start = Math.max(0, end - chunk);
      const buf = Buffer.alloc(end - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const parts = (buf.toString("utf8") + carry).split("\n");
      carry = start > 0 ? parts.shift() : "";
      let older = false;
      for (let i = parts.length - 1; i >= 0; i--) {
        const line = parts[i];
        const m = line.match(/"timestamp":"([^"]+)"/);
        if (!m) continue;
        const ts = Date.parse(m[1]);
        if (ts < since) {
          older = true;
          break;
        }
        lines.push(line);
      }
      if (older) break;
      end = start;
    }
    if (carry) lines.push(carry);
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

// { messages, tokens, resetsAt, limited, limitText } for the window that's
// open now, or null when the account hasn't been used in the last 5 hours.
export function usage(configDir, now = Date.now()) {
  const events = [];
  const seen = new Set();
  for (const line of recentLines(path.join(configDir, "projects"), now - 2 * WINDOW)) {
    if (!line.includes('"assistant"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "assistant") continue;
    const ts = Date.parse(entry.timestamp);
    if (!Number.isFinite(ts) || ts > now) continue;
    if (entry.isApiErrorMessage) {
      const text = (entry.message?.content || []).map((c) => c.text || "").join(" ");
      if (LIMIT.test(text)) events.push({ ts, limit: text.trim() });
      continue;
    }
    const u = entry.message?.usage;
    if (!u) continue;
    const key = `${entry.message.id}:${entry.requestId}`;
    if (seen.has(key)) continue; // a streamed reply is logged more than once
    seen.add(key);
    events.push({ ts, tokens: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) });
  }
  events.sort((a, b) => a.ts - b.ts);

  // windows start at the hour of the first message after the last one closed
  let start = null;
  let current = [];
  for (const e of events) {
    if (start === null || e.ts >= start + WINDOW) {
      start = Math.floor(e.ts / HOUR) * HOUR;
      current = [];
    }
    current.push(e);
  }
  if (start === null || now >= start + WINDOW) return null;
  const replies = current.filter((e) => e.tokens !== undefined);
  const lastLimit = current.filter((e) => e.limit).at(-1);
  const lastReply = replies.at(-1);
  const limited = Boolean(lastLimit && (!lastReply || lastLimit.ts > lastReply.ts));
  return {
    messages: replies.length,
    tokens: replies.reduce((sum, e) => sum + e.tokens, 0),
    resetsAt: start + WINDOW,
    limited,
    limitText: limited ? lastLimit.limit : null,
  };
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function compact(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

// One short line: "at its limit · resets 4:20pm", "23 replies · 1.2M tokens ·
// resets 4:20pm", or "not used in the last 5h".
export function describe(u) {
  if (!u) return "not used in the last 5h";
  if (u.limited) {
    const said = u.limitText?.match(/resets ([^·(]+)/)?.[1]?.trim();
    return `at its limit · resets ${said || clock(u.resetsAt)}`;
  }
  return `${u.messages} repl${u.messages === 1 ? "y" : "ies"} · ${compact(u.tokens)} tokens · resets ${clock(u.resetsAt)}`;
}
