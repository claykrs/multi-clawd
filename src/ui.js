// Terminal output: colours, and the account picker `multi-clawd` opens on its own.
import readline from "node:readline";

const useColor = () =>
  !process.env.NO_COLOR && (Boolean(process.env.FORCE_COLOR) || Boolean(process.stdout.isTTY) || process.argv[2] === "badge"); // status lines show colors
const wrap = (open, close) => (text) => (useColor() ? `\x1b[${open}m${text}\x1b[${close}m` : String(text));

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  inverse: wrap(7, 27),
};

// A profile's badge colour (#rrggbb) as a terminal colour, so the terminal
// matches its Start-menu icon.
export function hex(color) {
  const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color || "");
  if (!match) return (text) => String(text);
  const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16));
  return wrap(`38;2;${r};${g};${b}`, 39);
}

const ANSI = /\x1b\[[\d;]*m/g;
export const visibleLength = (text) => String(text).replace(ANSI, "").length;
const pad = (text, width) => text + " ".repeat(Math.max(0, width - visibleLength(text)));

export function table(rows) {
  const widths = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] || 0, visibleLength(cell))));
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i]))).join("   ")).join("\n");
}

// ---- picker ----
// Pure state and rendering, so they can be tested without a terminal.

export function pickerKey(state, key) {
  const count = state.items.length;
  switch (key) {
    case "up":
    case "k":
      return { ...state, index: (state.index - 1 + count) % count };
    case "down":
    case "j":
    case "tab":
      return { ...state, index: (state.index + 1) % count };
    case "return":
    case "c":
      return state.items[state.index].code ? { ...state, done: { item: state.items[state.index], app: "code" } } : state;
    case "d":
      return state.items[state.index].desktop
        ? { ...state, done: { item: state.items[state.index], app: "desktop" } }
        : state;
    case "q":
    case "escape":
      return { ...state, done: { cancelled: true } };
    default:
      return state;
  }
}

export function renderPicker(state) {
  const lines = [`${c.bold("multi-clawd")} ${c.dim("· which account?")}`, ""];
  const rows = state.items.map((item, i) => {
    const selected = i === state.index;
    const pointer = selected ? c.cyan("❯") : " ";
    const name = hex(item.color)(selected ? c.bold(item.name) : item.name);
    const account = item.account ? item.account : c.dim(item.code ? "not signed in" : "desktop only");
    const apps = [item.code && "code", item.desktop && "desktop"].filter(Boolean).join(" · ");
    return [`${pointer} ${hex(item.color)("●")} ${name}`, account, c.dim(apps)];
  });
  lines.push(...table(rows).split("\n"), "");
  lines.push(c.dim("↑/↓ choose   enter Claude Code   d Claude Desktop   q quit"));
  return lines.join("\n");
}

// Draws the picker until a choice is made. Resolves { item, app } or { cancelled }.
export function pick(items) {
  return new Promise((resolve) => {
    let state = { items, index: 0, done: null };
    let drawn = 0;
    const out = process.stdout;
    const draw = () => {
      if (drawn) out.write(`\x1b[${drawn}A\x1b[0J`);
      const text = renderPicker(state);
      out.write(`${text}\n`);
      drawn = text.split("\n").length;
    };
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    out.write("\x1b[?25l"); // hide the cursor while choosing
    draw();
    const onKey = (text, key = {}) => {
      if (key.ctrl && key.name === "c") state = { ...state, done: { cancelled: true } };
      else state = pickerKey(state, key.name || text);
      if (!state.done) return draw();
      process.stdin.off("keypress", onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      out.write(`\x1b[${drawn}A\x1b[0J\x1b[?25h`);
      resolve(state.done);
    };
    process.stdin.on("keypress", onKey);
  });
}
