// Where things live on each platform, and how to find Claude Desktop.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const platform = process.env.CLAUDE_ALTS_PLATFORM || process.platform;
export const isWindows = platform === "win32";
export const isMac = platform === "darwin";

const home = () => process.env.CLAUDE_ALTS_USER_HOME || os.homedir();
const localAppData = () => process.env.LOCALAPPDATA || path.join(home(), "AppData", "Local");
const appData = () => process.env.APPDATA || path.join(home(), "AppData", "Roaming");

// claude-alts' own folder: the registry, the shims and every profile's data.
export function altsHome() {
  if (process.env.CLAUDE_ALTS_HOME) return process.env.CLAUDE_ALTS_HOME;
  if (isWindows) return path.join(localAppData(), "claude-alts");
  if (isMac) return path.join(home(), "Library", "Application Support", "claude-alts");
  return path.join(process.env.XDG_DATA_HOME || path.join(home(), ".local", "share"), "claude-alts");
}

export const binDir = () => path.join(altsHome(), "bin");
export const iconDir = () => path.join(altsHome(), "icons");
export const profileDir = (name) => path.join(altsHome(), "profiles", name);
export const codeDir = (name) => path.join(profileDir(name), "code");
export const desktopDir = (name) => path.join(profileDir(name), "desktop");

// Your normal Claude Code setup: ~/.claude and ~/.claude.json.
export function mainCode() {
  const dir = process.env.CLAUDE_ALTS_MAIN_CODE_DIR || path.join(home(), ".claude");
  const json = process.env.CLAUDE_ALTS_MAIN_CODE_JSON || path.join(home(), ".claude.json");
  return { dir, json };
}

// Claude Desktop: how to start it and where your normal profile keeps its data.
//   store   - the Microsoft Store (MSIX) build, started through its app alias
//   classic - the older per-user installer in %LOCALAPPDATA%\AnthropicClaude
//   mac     - Claude.app
export function findDesktop() {
  if (process.env.CLAUDE_ALTS_DESKTOP_EXE) {
    return {
      kind: "custom",
      exe: process.env.CLAUDE_ALTS_DESKTOP_EXE,
      mainData: process.env.CLAUDE_ALTS_DESKTOP_MAIN_DATA || null,
      iconPng: null,
    };
  }
  if (isWindows) {
    const alias = path.join(localAppData(), "Microsoft", "WindowsApps", "claude-desktop.exe");
    if (exists(alias)) {
      return { kind: "store", exe: alias, mainData: storeMainData(), iconPng: null };
    }
    const classic = path.join(localAppData(), "AnthropicClaude", "claude.exe");
    if (exists(classic)) {
      return { kind: "classic", exe: classic, mainData: path.join(appData(), "Claude"), iconPng: null };
    }
    return null;
  }
  if (isMac) {
    for (const app of ["/Applications/Claude.app", path.join(home(), "Applications", "Claude.app")]) {
      if (exists(app)) {
        return { kind: "mac", exe: app, mainData: path.join(home(), "Library", "Application Support", "Claude") };
      }
    }
    return null;
  }
  return null; // no official Claude Desktop on Linux
}

function storeMainData() {
  // the Store build keeps its data in %LOCALAPPDATA%\Claude-Data\claude_<id>
  const root = path.join(localAppData(), "Claude-Data");
  try {
    const dir = fs.readdirSync(root).find((name) => name.startsWith("claude_"));
    if (dir) return path.join(root, dir);
  } catch {}
  return path.join(appData(), "Claude");
}

export function startMenuDir() {
  return path.join(appData(), "Microsoft", "Windows", "Start Menu", "Programs", "Claude Alts");
}

// fs.existsSync is false for the Store app's launcher (an app execution
// alias), so check with access(), which follows what Windows does.
export function exists(file) {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}
