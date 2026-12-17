// Creating, describing and removing profiles.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as chat from "./chat.js";
import { codeDir, desktopDir, exists, findDesktop, isWindows, mainCode, profileDir, samePlace } from "./paths.js";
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
  if (reg.profiles[name]) throw new Error(`Profile "${name}" already exists. See: multi-clawd list`);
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
    ...(copySetup ? {} : { fresh: true }),
  };
  const notes = [];
  if (desktop && !app) notes.push("Claude Desktop isn't installed here, so this profile is Claude Code only.");

  if (code) {
    fs.mkdirSync(codeDir(name), { recursive: true });
    if (copySetup) {
      profile.copied.push(...copyCodeSetup(codeDir(name)));
      profile.synced = setupFingerprint();
    }
  }
  if (wantDesktop) {
    fs.mkdirSync(desktopDir(name), { recursive: true });
    if (copySetup && copyDesktopSetup(app, desktopDir(name))) profile.copied.push("claude_desktop_config.json");
  }

  reg.profiles[name] = profile;
  registry.save(reg);
  const shims = writeShims(name, profile, app);
  let shortcut = null;
  if (wantDesktop && isWindows && !process.env.MULTI_CLAWD_NO_SHORTCUTS) {
    try {
      shortcut = makeShortcut(name, profile, app);
    } catch (error) {
      notes.push(`Couldn't make the Start-menu shortcut (${error.message}). Run: multi-clawd doctor --fix`);
    }
  }
  if (code) {
    try {
      chat.install({ lead: name, dir: codeDir(name), json: path.join(codeDir(name), ".claude.json") });
    } catch (error) {
      notes.push(`Couldn't set up /multi-clawd (${error.message}). Run: multi-clawd doctor --fix`);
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
    const to = path.join(target, item);
    // shared with your normal setup through a link: writing here would delete
    // or overwrite your own folder, so leave it as it is
    if (fs.lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink() || samePlace(to, from)) {
      copied.push(`${item} (linked)`);
      continue;
    }
    if (item === "settings.json") {
      // merged, so what the profile changed for itself (its model, what you
      // always allowed there) stays unless your normal setup says otherwise
      const mine = readJson(from);
      if (mine) {
        fs.writeFileSync(to, JSON.stringify(mergeDeep(readJson(to) || {}, mine), null, 2));
        copied.push(item);
        continue;
      }
    }
    // plugins are entirely derived from your setup, and their marketplaces are
    // git clones whose read-only object files can't be copied over: start clean
    if (item === "plugins") fs.rmSync(to, { recursive: true, force: true, maxRetries: 3 });
    // a linked folder (e.g. a shared skills folder) is linked again: a junction
    // needs no admin rights on Windows, where copying the link as a symlink fails
    if (fs.lstatSync(from).isSymbolicLink() && fs.statSync(from).isDirectory()) {
      if (!fs.existsSync(to)) fs.symlinkSync(fs.realpathSync(from), to, "junction");
    } else fs.cpSync(from, to, { recursive: true });
    copied.push(item);
  }
  // plugin records hold absolute paths into ~/.claude; point them at the copy
  for (const file of ["installed_plugins.json", "known_marketplaces.json"]) {
    if (copied.includes("plugins (linked)")) break;
    const record = path.join(target, "plugins", file);
    if (!exists(record)) continue;
    const text = fs.readFileSync(record, "utf8");
    const swap = (s) => s.split(JSON.stringify(main.dir).slice(1, -1)).join(JSON.stringify(target).slice(1, -1));
    fs.writeFileSync(record, swap(text));
  }
  // your user-level MCP servers live in ~/.claude.json; take only those, and
  // merge them so a signed-in profile keeps its own account, history, and its
  // own crew server (which leads as the profile, not as you)
  const { crew, ...mcpServers } = readJson(main.json)?.mcpServers || {};
  if (Object.keys(mcpServers).length) {
    const file = path.join(target, ".claude.json");
    mergeJson(file, { mcpServers: { ...(readJson(file)?.mcpServers || {}), ...mcpServers } });
    copied.push("MCP servers");
  }
  return copied;
}

// objects merge key by key, lists keep both sides' entries, and for anything
// else `over` wins
function mergeDeep(base, over) {
  if (Array.isArray(base) && Array.isArray(over)) {
    const seen = new Set(over.map((v) => JSON.stringify(v)));
    return [...over, ...base.filter((v) => !seen.has(JSON.stringify(v)))];
  }
  if (base && over && typeof base === "object" && typeof over === "object" && !Array.isArray(base) && !Array.isArray(over)) {
    const out = { ...base };
    for (const [key, value] of Object.entries(over)) out[key] = key in base ? mergeDeep(base[key], value) : value;
    return out;
  }
  return over;
}

// A fingerprint of your normal setup: every file's path, size and time, plus
// your MCP servers. Opening a profile copies your setup only when it changed.
function setupFingerprint() {
  const main = mainCode();
  const parts = [];
  const walk = (file) => {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file)) walk(path.join(file, entry));
    } else {
      parts.push(`${path.relative(main.dir, file)}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
    }
  };
  for (const item of CODE_SETUP) walk(path.join(main.dir, item));
  const { crew, ...servers } = readJson(main.json)?.mcpServers || {};
  parts.push(JSON.stringify(servers));
  return crypto.createHash("sha1").update(parts.join("\n")).digest("hex");
}

// Run each time a profile opens: bring it up to date with your normal setup,
// if that changed since last time. Profiles made with --fresh are left alone.
export function autoSync(name) {
  if (!name) return [];
  const reg = registry.load();
  const profile = reg.profiles[name];
  if (!profile?.code || profile.fresh) return [];
  const fingerprint = setupFingerprint();
  if (profile.synced === fingerprint) return [];
  const copied = copyCodeSetup(codeDir(name));
  profile.synced = fingerprint;
  registry.save(reg);
  return copied;
}

function copyDesktopSetup(app, target) {
  if (!app?.mainData) return false;
  const from = readJson(path.join(app.mainData, "claude_desktop_config.json"));
  if (!from) return false;
  const file = path.join(target, "claude_desktop_config.json");
  // a new profile takes the whole file; an existing one keeps its own preferences
  mergeJson(file, exists(file) ? { mcpServers: from.mcpServers || {} } : from);
  return true;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function mergeJson(file, fields) {
  fs.writeFileSync(file, JSON.stringify({ ...(readJson(file) || {}), ...fields }, null, 2));
}

// Copy your current setup into a profile now, whatever changed. Sign-ins stay.
export function sync(name) {
  const reg = registry.load();
  const profile = reg.profiles[name];
  if (!profile) throw new Error(`No profile "${name}". See: multi-clawd list`);
  const copied = [];
  if (profile.code) {
    copied.push(...copyCodeSetup(codeDir(name)));
    profile.synced = setupFingerprint();
    registry.save(reg);
  }
  if (profile.desktop && copyDesktopSetup(findDesktop(), desktopDir(name))) {
    copied.push("Claude Desktop MCP servers");
  }
  return copied;
}

// Claude Desktop's side of autoSync: your MCP servers, each time it opens.
export function syncDesktop(name) {
  const profile = registry.load().profiles[name];
  if (profile?.desktop && !profile.fresh) copyDesktopSetup(findDesktop(), desktopDir(name));
}

// Which account a profile's Claude Code is signed in as, if any.
export function codeAccount(dir) {
  const email = readJson(path.join(dir, ".claude.json"))?.oauthAccount?.emailAddress || null;
  const signedIn = exists(path.join(dir, ".credentials.json")) || Boolean(email);
  return { signedIn, email };
}

export function mainAccount() {
  return readJson(mainCode().json)?.oauthAccount?.emailAddress || null;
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
  if (!reg.profiles[name]) throw new Error(`No profile "${name}". See: multi-clawd list`);
  removeShims(name);
  if (isWindows) removeShortcut(name);
  if (!keepData) fs.rmSync(profileDir(name), { recursive: true, force: true });
  delete reg.profiles[name];
  registry.save(reg);
}
