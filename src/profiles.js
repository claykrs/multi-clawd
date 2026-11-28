// Creating, describing and removing profiles.
import fs from "node:fs";
import path from "node:path";
import { codeDir, desktopDir, exists, findDesktop, isWindows, mainCode, profileDir } from "./paths.js";
import * as registry from "./registry.js";
import { addToPath, removeShims, writeShims } from "./shims.js";
import { makeShortcut, removeShortcut } from "./windows.js";

// What a new Claude Code profile copies from your normal ~/.claude.
// Never the sign-in (.credentials.json), conversations, history or caches.
const CODE_SETUP = [
  "settings.json",
  "CLAUDE.md",
  "keybindings.json",
  "commands",
  "agents",
  "skills",
  "output-styles",
  "hooks",
  "plugins",
];

export function add(name, { code = true, desktop = true, copySetup = true } = {}) {
  registry.checkName(name);
  const reg = registry.load();
  if (reg.profiles[name]) throw new Error(`Profile "${name}" already exists. See: claude-alts list`);
  const app = findDesktop();
  const wantDesktop = desktop && Boolean(app);
  if (!code && !wantDesktop) {
    throw new Error(desktop ? "Claude Desktop isn't installed, and --no-code was given." : "Nothing to create.");
  }
  const profile = {
    code,
    desktop: wantDesktop,
    color: registry.nextColor(reg),
    createdAt: new Date().toISOString(),
    copied: [],
  };
  const notes = [];
  if (desktop && !app) notes.push("Claude Desktop isn't installed here, so this profile is Claude Code only.");

  if (code) {
    fs.mkdirSync(codeDir(name), { recursive: true });
    if (copySetup) profile.copied.push(...copyCodeSetup(codeDir(name)));
  }
  if (wantDesktop) {
    fs.mkdirSync(desktopDir(name), { recursive: true });
    if (copySetup && copyDesktopSetup(app, desktopDir(name))) profile.copied.push("claude_desktop_config.json");
  }

  reg.profiles[name] = profile;
  registry.save(reg);
  const shims = writeShims(name, profile, app);
  let shortcut = null;
  if (wantDesktop && isWindows && !process.env.CLAUDE_ALTS_NO_SHORTCUTS) {
    try {
      shortcut = makeShortcut(name, profile, app);
    } catch (error) {
      notes.push(`Couldn't make the Start-menu shortcut (${error.message}). Run: claude-alts doctor --fix`);
    }
  }
  const pathChanged = addToPath();
  return { profile, shims, shortcut, pathChanged, notes };
}

function copyCodeSetup(target) {
  const main = mainCode();
  const copied = [];
  for (const item of CODE_SETUP) {
    const from = path.join(main.dir, item);
    if (!exists(from)) continue;
    fs.cpSync(from, path.join(target, item), { recursive: true });
    copied.push(item);
  }
  // plugin records hold absolute paths into ~/.claude; point them at the copy
  for (const file of ["installed_plugins.json", "known_marketplaces.json"]) {
    const record = path.join(target, "plugins", file);
    if (!exists(record)) continue;
    const text = fs.readFileSync(record, "utf8");
    const swap = (s) => s.split(JSON.stringify(main.dir).slice(1, -1)).join(JSON.stringify(target).slice(1, -1));
    fs.writeFileSync(record, swap(text));
  }
  // your user-level MCP servers live in ~/.claude.json; take only those
  try {
    const mcpServers = JSON.parse(fs.readFileSync(main.json, "utf8")).mcpServers;
    if (mcpServers && Object.keys(mcpServers).length) {
      fs.writeFileSync(path.join(target, ".claude.json"), JSON.stringify({ mcpServers }, null, 2));
      copied.push("MCP servers");
    }
  } catch {}
  return copied;
}

function copyDesktopSetup(app, target) {
  if (!app?.mainData) return false;
  const from = path.join(app.mainData, "claude_desktop_config.json");
  if (!exists(from)) return false;
  fs.copyFileSync(from, path.join(target, "claude_desktop_config.json"));
  return true;
}

// Which account a profile's Claude Code is signed in as, if any.
export function codeAccount(dir) {
  let email = null;
  try {
    email = JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8")).oauthAccount?.emailAddress || null;
  } catch {}
  const signedIn = exists(path.join(dir, ".credentials.json")) || Boolean(email);
  return { signedIn, email };
}

export function mainAccount() {
  try {
    return JSON.parse(fs.readFileSync(mainCode().json, "utf8")).oauthAccount?.emailAddress || null;
  } catch {
    return null;
  }
}

export function describe(name, profile) {
  const out = { name, ...profile };
  if (profile.code) out.account = codeAccount(codeDir(name));
  if (profile.desktop) out.desktopUsed = exists(path.join(desktopDir(name), "Local Storage"));
  return out;
}

export function list() {
  const reg = registry.load();
  return Object.entries(reg.profiles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, profile]) => describe(name, profile));
}

export function remove(name, { keepData = false } = {}) {
  const reg = registry.load();
  if (!reg.profiles[name]) throw new Error(`No profile "${name}". See: claude-alts list`);
  removeShims(name);
  if (isWindows) removeShortcut(name);
  if (!keepData) fs.rmSync(profileDir(name), { recursive: true, force: true });
  delete reg.profiles[name];
  registry.save(reg);
}
