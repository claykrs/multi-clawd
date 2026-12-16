// Terminal commands for each profile, and putting their folder on PATH.
//
//   claude-<name>          Claude Code signed in as that profile
//   claude-<name>-desktop  Claude Desktop with that profile's data
//
// On Windows each command is a .cmd (PowerShell, cmd) plus an extensionless
// sh script (Git Bash). On macOS and Linux it's one sh script.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { binDir, desktopDir, isMac, isWindows } from "./paths.js";
import { powershell } from "./powershell.js";
import * as registry from "./registry.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "multi-clawd.js");

const sh = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const cmdSafe = (value) => String(value).replace(/%/g, "%%");

export function shimNames(name, profile) {
  const names = [];
  if (profile.code) names.push(`claude-${name}`);
  if (profile.desktop) names.push(`claude-${name}-desktop`);
  return names;
}

// Every file the shims for one profile consist of, with their content.
export function shimFiles(name, profile, desktop) {
  const files = {};
  const bin = binDir();
  if (profile.code) {
    // through `multi-clawd run`, so a second account opening a folder another
    // account is already working in gets warned (see repo.js)
    if (isWindows) {
      files[path.join(bin, `claude-${name}.cmd`)] =
        `@echo off\r\nrem multi-clawd profile: ${name}\r\n"${cmdSafe(process.execPath)}" "${cmdSafe(CLI)}" run ${name} %*\r\n`;
    }
    files[path.join(bin, `claude-${name}`)] =
      `#!/bin/sh\n# multi-clawd profile: ${name}\nexec ${sh(process.execPath)} ${sh(CLI)} run ${name} "$@"\n`;
  }
  if (profile.desktop && desktop) {
    const data = desktopDir(name);
    if (isWindows) {
      const cmdFile = path.join(bin, `claude-${name}-desktop.cmd`);
      files[cmdFile] =
        `@echo off\r\nrem multi-clawd profile: ${name}\r\nstart "" "${cmdSafe(desktop.exe)}" --user-data-dir="${cmdSafe(data)}"\r\n`;
      files[path.join(bin, `claude-${name}-desktop`)] =
        `#!/bin/sh\n# multi-clawd profile: ${name}\nexec cmd.exe //c ${sh(cmdFile)}\n`;
    } else if (isMac) {
      files[path.join(bin, `claude-${name}-desktop`)] =
        `#!/bin/sh\n# multi-clawd profile: ${name}\nexec open -n -a ${sh(desktop.exe)} --args --user-data-dir=${sh(data)}\n`;
    }
  }
  return files;
}

export function writeShims(name, profile, desktop) {
  fs.mkdirSync(binDir(), { recursive: true });
  const files = shimFiles(name, profile, desktop);
  for (const [file, content] of Object.entries(files)) {
    fs.writeFileSync(file, content, { mode: 0o755 });
  }
  return Object.keys(files);
}

export function removeShims(name) {
  const bin = binDir();
  for (const base of [`claude-${name}`, `claude-${name}-desktop`]) {
    for (const ext of ["", ".cmd"]) fs.rmSync(path.join(bin, base + ext), { force: true });
  }
}

// Files whose content no longer matches what this profile needs.
export function staleShims(name, profile, desktop) {
  return Object.entries(shimFiles(name, profile, desktop))
    .filter(([file, content]) => {
      try {
        return fs.readFileSync(file, "utf8") !== content;
      } catch {
        return true;
      }
    })
    .map(([file]) => file);
}

// One Claude: `claude` itself (when profiles.json says "one": true) and
// claude-<label> for each account you named (its "labels"), all through
// multi-clawd. Marked "multi-clawd one:" so they can be told apart.
export function oneShimFiles() {
  const reg = registry.load();
  const files = {};
  const bin = binDir();
  const add = (command, cliArgs, note) => {
    if (isWindows) {
      files[path.join(bin, `${command}.cmd`)] = `@echo off\r\nrem multi-clawd one: ${note}\r\n"${cmdSafe(process.execPath)}" "${cmdSafe(CLI)}" ${cliArgs} %*\r\n`;
    }
    files[path.join(bin, command)] = `#!/bin/sh\n# multi-clawd one: ${note}\nexec ${sh(process.execPath)} ${sh(CLI)} ${cliArgs} "$@"\n`;
  };
  if (reg.one) add("claude", "claude", "Claude Code on whichever account has usage left");
  for (const [account, label] of Object.entries(reg.labels || {})) {
    if (label !== account) add(`claude-${label}`, `run ${account}`, `Claude Code as ${account}`);
  }
  return files;
}

// Writes the one-Claude commands and removes ones no longer wanted.
export function writeOneShims() {
  fs.mkdirSync(binDir(), { recursive: true });
  const files = oneShimFiles();
  for (const file of fs.readdirSync(binDir()).map((f) => path.join(binDir(), f))) {
    if (files[file] || !/^claude/.test(path.basename(file))) continue;
    try {
      if (fs.readFileSync(file, "utf8").includes("multi-clawd one:")) fs.rmSync(file, { force: true });
    } catch {}
  }
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(file, content, { mode: 0o755 });
  return Object.keys(files);
}

export const staleOneShims = () =>
  Object.entries(oneShimFiles())
    .filter(([file, content]) => {
      try {
        return fs.readFileSync(file, "utf8") !== content;
      } catch {
        return true;
      }
    })
    .map(([file]) => file);

// ---- PATH ----

const MARK_START = "# >>> multi-clawd >>>";
const MARK_END = "# <<< multi-clawd <<<";

const WIN_PATH_SCRIPT = `
$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$v = [string]$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$parts = @($v -split ';' | Where-Object { $_ -ne '' })
$has = $parts | Where-Object { $_.TrimEnd('\\') -ieq $env:CA_DIR.TrimEnd('\\') }
$first = $parts.Count -gt 0 -and $parts[0].TrimEnd('\\') -ieq $env:CA_DIR.TrimEnd('\\')
if ($env:CA_MODE -eq 'check') { if ($has) { 'yes' } else { 'no' }; return }
if ($env:CA_MODE -eq 'checkfirst') { if ($first) { 'yes' } else { 'no' }; return }
if ($env:CA_MODE -eq 'first') {
  if ($first) { 'present'; return }
  $parts = @($env:CA_DIR) + @($parts | Where-Object { $_.TrimEnd('\\') -ine $env:CA_DIR.TrimEnd('\\') })
} elseif ($env:CA_MODE -eq 'add') {
  if ($has) { 'present'; return }
  $parts += $env:CA_DIR
} else {
  if (-not $has) { 'absent'; return }
  $parts = @($parts | Where-Object { $_.TrimEnd('\\') -ine $env:CA_DIR.TrimEnd('\\') })
}
$k.SetValue('Path', ($parts -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
# tell Explorer and new terminals that the environment changed
[Environment]::SetEnvironmentVariable('MULTI_CLAWD_REFRESH', '1', 'User')
[Environment]::SetEnvironmentVariable('MULTI_CLAWD_REFRESH', $null, 'User')
'changed'
`;

function rcFiles() {
  const home = process.env.MULTI_CLAWD_USER_HOME || os.homedir();
  const files = [".zshrc", ".bashrc"].map((f) => path.join(home, f)).filter((f) => fs.existsSync(f));
  if (files.length === 0) files.push(path.join(home, isMac ? ".zshrc" : ".bashrc"));
  return files;
}

// first: ahead of every other folder in your PATH, so `claude` finds multi-clawd's
// (on Windows: first in your user PATH; the system PATH comes before it, and has no claude)
export function onPath({ first = false } = {}) {
  if (process.env.MULTI_CLAWD_NO_PATH) return true;
  const dir = binDir();
  if (isWindows) return powershell(WIN_PATH_SCRIPT, { CA_DIR: dir, CA_MODE: first ? "checkfirst" : "check" }) === "yes";
  return rcFiles().some((f) => fs.existsSync(f) && fs.readFileSync(f, "utf8").includes(MARK_START));
}

// Returns true when PATH was changed (so new terminals are needed).
export function addToPath({ first = false } = {}) {
  if (process.env.MULTI_CLAWD_NO_PATH) return false;
  const dir = binDir();
  if (isWindows) return powershell(WIN_PATH_SCRIPT, { CA_DIR: dir, CA_MODE: first ? "first" : "add" }) === "changed";
  let changed = false;
  for (const file of rcFiles()) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (text.includes(MARK_START)) continue;
    fs.appendFileSync(file, `\n${MARK_START}\nexport PATH=${sh(dir)}:"$PATH"\n${MARK_END}\n`);
    changed = true;
  }
  return changed;
}

// `dir` and the marker name default to this install; the move from the old
// name (claude-alts) passes its own
export function removeFromPath(dir = binDir(), name = "multi-clawd") {
  if (process.env.MULTI_CLAWD_NO_PATH) return;
  if (isWindows) {
    powershell(WIN_PATH_SCRIPT, { CA_DIR: dir, CA_MODE: "remove" });
    return;
  }
  const startMark = `# >>> ${name} >>>`;
  const endMark = `# <<< ${name} <<<`;
  for (const file of rcFiles()) {
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    const start = text.indexOf(`\n${startMark}`);
    const end = text.indexOf(endMark);
    if (start < 0 || end < 0) continue;
    fs.writeFileSync(file, text.slice(0, start) + text.slice(end + endMark.length + 1));
  }
}
