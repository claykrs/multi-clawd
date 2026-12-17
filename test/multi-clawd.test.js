import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const isWindows = process.platform === "win32";
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// a fake machine: your normal Claude setup, a fake Claude Desktop, and a fake `claude`
let main, fakeBin;
beforeEach(() => {
  const root = tmp("multi-clawd-");
  process.env.MULTI_CLAWD_HOME = path.join(root, "alts");
  process.env.MULTI_CLAWD_USER_HOME = path.join(root, "home");
  process.env.MULTI_CLAWD_NO_PATH = "1";
  process.env.MULTI_CLAWD_NO_SHORTCUTS = "1";
  delete process.env.CLAUDE_CONFIG_DIR; // the shell running the tests may be on a profile
  delete process.env.MULTI_CLAWD_PLAN; // or have a usage plan
  main = path.join(root, "home", ".claude");
  process.env.MULTI_CLAWD_MAIN_CODE_DIR = main;
  process.env.MULTI_CLAWD_MAIN_CODE_JSON = path.join(root, "home", ".claude.json");
  fs.mkdirSync(path.join(main, "skills", "mine"), { recursive: true });
  fs.mkdirSync(path.join(main, "plugins"), { recursive: true });
  fs.mkdirSync(path.join(main, "projects", "secret-history"), { recursive: true });
  fs.writeFileSync(path.join(main, "settings.json"), '{"theme":"dark"}');
  fs.writeFileSync(path.join(main, "skills", "mine", "SKILL.md"), "# mine");
  fs.writeFileSync(path.join(main, ".credentials.json"), '{"token":"main-secret"}');
  fs.writeFileSync(
    path.join(main, "plugins", "installed_plugins.json"),
    JSON.stringify({ plugins: { a: [{ installPath: path.join(main, "plugins", "cache", "a") }] } }),
  );
  fs.writeFileSync(
    process.env.MULTI_CLAWD_MAIN_CODE_JSON,
    JSON.stringify({ oauthAccount: { emailAddress: "me@main.dev" }, mcpServers: { git: { command: "git-mcp" } } }),
  );
  const desktopData = path.join(root, "desktop-main");
  fs.mkdirSync(desktopData);
  fs.writeFileSync(path.join(desktopData, "claude_desktop_config.json"), '{"mcpServers":{}}');
  process.env.MULTI_CLAWD_DESKTOP_EXE = path.join(root, "Claude.exe");
  process.env.MULTI_CLAWD_DESKTOP_MAIN_DATA = desktopData;

  // `claude` that prints which config dir it was started with
  fakeBin = path.join(root, "fakebin");
  fs.mkdirSync(fakeBin);
  if (isWindows) {
    fs.writeFileSync(path.join(fakeBin, "claude.cmd"), "@echo off\r\necho CONFIG=%CLAUDE_CONFIG_DIR% ARGS=%*\r\n");
  } else {
    fs.writeFileSync(path.join(fakeBin, "claude"), '#!/bin/sh\necho "CONFIG=$CLAUDE_CONFIG_DIR ARGS=$*"\n', { mode: 0o755 });
  }
});

const load = async () => ({
  profiles: await import("../src/profiles.js"),
  paths: await import("../src/paths.js"),
  doctor: (await import("../src/doctor.js")).doctor,
  registry: await import("../src/registry.js"),
});

test("add copies your setup but not your sign-in or history", async () => {
  const { profiles, paths } = await load();
  const { profile } = profiles.add("work");
  const dir = paths.codeDir("work");
  assert.equal(profile.code, true);
  assert.equal(profile.desktop, true);
  const copiedSettings = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
  assert.equal(copiedSettings.theme, "dark");
  assert.match(copiedSettings.statusLine.command, / badge$/); // plus the account badge
  assert.ok(fs.existsSync(path.join(dir, "skills", "mine", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(dir, ".credentials.json")));
  assert.ok(!fs.existsSync(path.join(dir, "projects")));
  const json = JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8"));
  assert.deepEqual(Object.keys(json), ["mcpServers"]); // no oauthAccount
  assert.deepEqual(json.mcpServers.git, { command: "git-mcp" });
  assert.equal(json.mcpServers.crew.env.MULTI_CLAWD_LEAD, "work"); // and the crew tools, leading as itself
  const plugins = fs.readFileSync(path.join(dir, "plugins", "installed_plugins.json"), "utf8");
  assert.match(plugins, new RegExp(JSON.stringify(dir).slice(1, -1).replace(/\\/g, "\\\\")));
  assert.ok(fs.existsSync(path.join(paths.desktopDir("work"), "claude_desktop_config.json")));
});

test("--fresh copies nothing", async () => {
  const { profiles, paths } = await load();
  const { profile } = profiles.add("clean", { copySetup: false });
  assert.deepEqual(profile.copied, []);
  // nothing of yours, only /multi-clawd
  assert.deepEqual(fs.readdirSync(path.join(paths.codeDir("clean"), "skills")), ["multi-clawd"]);
  const json = JSON.parse(fs.readFileSync(path.join(paths.codeDir("clean"), ".claude.json"), "utf8"));
  assert.deepEqual(Object.keys(json.mcpServers), ["crew"]);
});

test("the claude-<name> command starts claude with the profile's config dir", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  const env = { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` };
  const shim = path.join(paths.binDir(), isWindows ? "claude-work.cmd" : "claude-work");
  const cwd = tmp("multi-clawd-cwd-"); // outside any git repo
  const out = isWindows
    ? execFileSync("cmd.exe", ["/d", "/c", shim, "--resume", "abc"], { env, cwd, encoding: "utf8" })
    : execFileSync(shim, ["--resume", "abc"], { env, cwd, encoding: "utf8" });
  assert.match(out, /CONFIG=.*profiles[\\/]work[\\/]code/);
  assert.match(out, /ARGS=--resume abc/);
});

test("names are checked", async () => {
  const { profiles } = await load();
  assert.throws(() => profiles.add("Work"), /isn't a valid name/);
  assert.throws(() => profiles.add("main"), /reserved/);
  profiles.add("ok-1");
  assert.throws(() => profiles.add("ok-1"), /already exists/);
});

test("list shows which account each profile is signed in as", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  profiles.add("alt");
  fs.writeFileSync(path.join(paths.codeDir("alt"), ".credentials.json"), "{}");
  fs.writeFileSync(
    path.join(paths.codeDir("alt"), ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "alt@x.dev" } }),
  );
  const [alt, work] = profiles.list();
  assert.equal(alt.name, "alt");
  assert.deepEqual(alt.account, { signedIn: true, email: "alt@x.dev" });
  assert.equal(work.account.signedIn, false);
  assert.equal(profiles.mainAccount(), "me@main.dev");
});

test("doctor catches a profile on the same account as main, and repairs commands", async () => {
  const { profiles, paths, doctor } = await load();
  profiles.add("work");
  fs.writeFileSync(path.join(paths.codeDir("work"), ".credentials.json"), "{}");
  fs.writeFileSync(
    path.join(paths.codeDir("work"), ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "ME@main.dev" } }),
  );
  const shim = path.join(paths.binDir(), "claude-work");
  fs.rmSync(shim);
  const first = doctor();
  assert.ok(first.problems.some((p) => /same account as your main/.test(p.message)));
  assert.ok(first.problems.some((p) => /out of date/.test(p.message) && p.fixable));
  const second = doctor({ fix: true });
  assert.ok(second.fixed.some((p) => /out of date/.test(p.message)));
  assert.ok(fs.existsSync(shim));
  assert.ok(!doctor().problems.some((p) => /out of date/.test(p.message)));
});

test("doctor notices a profile that switched accounts", async () => {
  const { profiles, paths, doctor } = await load();
  profiles.add("alt");
  const json = path.join(paths.codeDir("alt"), ".claude.json");
  fs.writeFileSync(path.join(paths.codeDir("alt"), ".credentials.json"), "{}");
  fs.writeFileSync(json, JSON.stringify({ oauthAccount: { emailAddress: "alt@x.dev" } }));
  assert.equal(doctor().problems.filter((p) => !p.message.startsWith("/multi-clawd")).length, 0);
  fs.writeFileSync(json, JSON.stringify({ oauthAccount: { emailAddress: "other@x.dev" } }));
  assert.ok(doctor().problems.some((p) => /was alt@x.dev and is now other@x.dev/.test(p.message)));
});

test("remove deletes data and commands; --keep-data keeps the data", async () => {
  const { profiles, paths, registry } = await load();
  profiles.add("gone");
  profiles.add("kept");
  profiles.remove("gone");
  profiles.remove("kept", { keepData: true });
  assert.ok(!fs.existsSync(paths.profileDir("gone")));
  assert.ok(fs.existsSync(paths.codeDir("kept")));
  assert.ok(!fs.existsSync(path.join(paths.binDir(), "claude-gone")));
  assert.deepEqual(registry.load().profiles, {});
});

test("code-only profiles have no desktop part", async () => {
  const { profiles, paths } = await load();
  const { profile } = profiles.add("cli", { desktop: false });
  assert.equal(profile.desktop, false);
  assert.ok(!fs.existsSync(paths.desktopDir("cli")));
});

test("sync copies your current setup again but keeps the profile's sign-in", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  const dir = paths.codeDir("work");
  // the profile signs in, then you add a skill and an MCP server to your normal setup
  fs.writeFileSync(path.join(dir, ".credentials.json"), '{"token":"work"}');
  fs.writeFileSync(
    path.join(dir, ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "work@x.dev" }, mcpServers: { git: { command: "git-mcp" } } }),
  );
  fs.mkdirSync(path.join(main, "skills", "new"), { recursive: true });
  fs.writeFileSync(path.join(main, "skills", "new", "SKILL.md"), "# new");
  const mainJson = process.env.MULTI_CLAWD_MAIN_CODE_JSON;
  const data = JSON.parse(fs.readFileSync(mainJson, "utf8"));
  data.mcpServers.docs = { command: "docs-mcp" };
  fs.writeFileSync(mainJson, JSON.stringify(data));

  const copied = profiles.sync("work");
  assert.ok(copied.includes("skills") && copied.includes("MCP servers"));
  assert.ok(fs.existsSync(path.join(dir, "skills", "new", "SKILL.md")));
  const json = JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8"));
  assert.equal(json.oauthAccount.emailAddress, "work@x.dev");
  assert.deepEqual(Object.keys(json.mcpServers).sort(), ["docs", "git"]);
  assert.equal(fs.readFileSync(path.join(dir, ".credentials.json"), "utf8"), '{"token":"work"}');
});

test("sync keeps a profile's own Claude Desktop preferences", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  const file = path.join(paths.desktopDir("work"), "claude_desktop_config.json");
  fs.writeFileSync(file, JSON.stringify({ preferences: { theme: "light" }, mcpServers: {} }));
  fs.writeFileSync(
    path.join(process.env.MULTI_CLAWD_DESKTOP_MAIN_DATA, "claude_desktop_config.json"),
    JSON.stringify({ preferences: { theme: "dark" }, mcpServers: { fs: { command: "fs-mcp" } } }),
  );
  profiles.sync("work");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(json.preferences, { theme: "light" });
  assert.deepEqual(Object.keys(json.mcpServers), ["fs"]);
});

test("the picker moves, wraps and only opens apps a profile has", async () => {
  const { pickerKey, renderPicker } = await import("../src/ui.js");
  const items = [
    { name: "main", color: "#d97757", code: true, desktop: true, account: "me@main.dev" },
    { name: "cli", color: "#2563eb", code: true, desktop: false, account: null },
  ];
  let state = { items, index: 0, done: null };
  state = pickerKey(state, "up");
  assert.equal(state.index, 1); // wraps to the bottom
  assert.equal(pickerKey(state, "d").done, null); // cli has no Claude Desktop
  assert.deepEqual(pickerKey(state, "return").done, { item: items[1], app: "code" });
  assert.deepEqual(pickerKey(pickerKey(state, "down"), "d").done, { item: items[0], app: "desktop" });
  assert.deepEqual(pickerKey(state, "q").done, { cancelled: true });
  const text = renderPicker(state).replace(/\x1b\[[\d;]*m/g, "");
  assert.match(text, /me@main\.dev/);
  assert.match(text, /❯ ● cli\s+not signed in\s+code/);
});

test("sync replaces plugins even when they hold read-only git objects", async () => {
  const { profiles, paths } = await load();
  const pack = path.join(main, "plugins", "marketplaces", "m", ".git", "objects", "pack");
  fs.mkdirSync(pack, { recursive: true });
  const object = path.join(pack, "pack-1.pack");
  fs.writeFileSync(object, "v1");
  fs.chmodSync(object, 0o444); // git writes its objects read-only
  profiles.add("work");
  fs.chmodSync(object, 0o644);
  fs.writeFileSync(object, "v2");
  fs.chmodSync(object, 0o444);
  profiles.sync("work");
  const copy = path.join(paths.codeDir("work"), "plugins", "marketplaces", "m", ".git", "objects", "pack", "pack-1.pack");
  assert.equal(fs.readFileSync(copy, "utf8"), "v2");
});

test("sync leaves alone the folders a profile shares with your setup through a link", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  const dir = paths.codeDir("work");
  for (const item of ["skills", "plugins"]) {
    fs.rmSync(path.join(dir, item), { recursive: true, force: true });
    fs.symlinkSync(path.join(main, item), path.join(dir, item), "junction");
  }
  const records = fs.readFileSync(path.join(main, "plugins", "installed_plugins.json"), "utf8");
  const copied = profiles.sync("work");
  assert.ok(copied.includes("skills (linked)") && copied.includes("plugins (linked)"), copied.join(", "));
  assert.equal(fs.readFileSync(path.join(main, "skills", "mine", "SKILL.md"), "utf8"), "# mine");
  assert.equal(fs.readFileSync(path.join(main, "plugins", "installed_plugins.json"), "utf8"), records); // still pointing at ~/.claude
});

// ---- several accounts, one project ----

function makeRepo() {
  const parent = tmp("multi-clawd-team-");
  const dir = path.join(parent, "game");
  fs.mkdirSync(dir);
  const run = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  run("init", "-q", "-b", "main");
  run("config", "user.name", "you");
  run("config", "user.email", "you@x.dev");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  run("add", ".");
  run("commit", "-q", "-m", "start");
  return fs.realpathSync(dir);
}
const sameDir = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

test("a second account in the same folder is noticed; dead sessions are forgotten", async () => {
  const team = await import("../src/repo.js");
  const repo = team.repoAt(makeRepo());
  const forget = team.recordSession(repo, "alt", repo.top);
  assert.deepEqual(team.othersHere(repo, repo.top, "work").map((s) => s.profile), ["alt"]);
  assert.deepEqual(team.othersHere(repo, repo.top, "alt"), []); // yourself doesn't count
  forget();
  assert.deepEqual(team.othersHere(repo, repo.top, "work"), []);
  team.recordSession(repo, "ghost", repo.top, 999999); // a pid that isn't running
  assert.deepEqual(team.sessions(repo), []);
});

test("multi-clawd run warns when another account is already working in the folder", async () => {
  const { profiles } = await load();
  const team = await import("../src/repo.js");
  profiles.add("work");
  const dir = makeRepo();
  const forget = team.recordSession(team.repoAt(dir), "alt", dir); // this test process stands in for alt
  try {
    const env = { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` };
    const out = execFileSync(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "run", "work"], {
      env,
      cwd: dir,
      encoding: "utf8",
    });
    assert.match(out, /alt.*is already working in this folder/);
    assert.match(out, /CONFIG=.*profiles.work.code/); // a warning, then it carries on
  } finally {
    forget();
  }
});

// ---- one account leads, the others are agents ----

const fakeClaude = path.join(here, "fakes", "claude.js");
function crewSetup() {
  process.env.MULTI_CLAWD_CLAUDE = `"${process.execPath}" "${fakeClaude}"`;
  process.env.MULTI_CLAWD_ASSUME_SIGNED_IN = "1";
  process.env.MULTI_CLAWD_NOTIFY = "0";
  process.env.MULTI_CLAWD_NO_TERMINAL = "1";
}

test("agents work in parallel, each in its own worktree, and their leftovers get committed", async () => {
  crewSetup();
  const { profiles } = await load();
  const crew = await import("../src/crew.js");
  profiles.add("alt");
  profiles.add("work");
  const repo = crew.repoAt(makeRepo());
  const a = crew.launch(crew.createTask(repo, { prompt: "write the alt file", account: "alt" }));
  const w = crew.launch(crew.createTask(repo, { prompt: "write the work file", account: "work" }));
  const { timedOut, tasks } = await crew.wait(repo, [a.id, w.id], { timeoutMs: 30000, pollMs: 200 });
  assert.equal(timedOut, false);
  const [ta, tw] = tasks;
  assert.equal(ta.status, "done", ta.error);
  assert.equal(tw.status, "done", tw.error);
  assert.match(ta.result, /Done as alt/);
  assert.match(crew.diff(repo, a.id).commits, /crew: write the alt file/);
  const files = (branch) => execFileSync("git", ["ls-tree", "--name-only", branch], { cwd: repo.main, encoding: "utf8" });
  assert.match(files(ta.branch), /alt\.txt/);
  assert.doesNotMatch(files(ta.branch), /work\.txt/);
  assert.match(files(tw.branch), /work\.txt/);
});

test("an account at its usage limit hands the task to the next account", async () => {
  crewSetup();
  process.env.FAKE_LIMITED = "alt";
  try {
    const { profiles } = await load();
    const crew = await import("../src/crew.js");
    profiles.add("alt");
    profiles.add("work");
    const repo = crew.repoAt(makeRepo());
    const task = crew.launch(crew.createTask(repo, { prompt: "limited work", account: "alt" }));
    const { tasks } = await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 });
    assert.equal(tasks[0].status, "done", tasks[0].error);
    assert.notEqual(tasks[0].account, "alt");
    assert.match(tasks[0].notes.join(" "), /alt hit its usage limit; continued on/);
    // later tasks skip the limited account
    assert.notEqual(crew.pickAccount(repo, {}), "alt");
  } finally {
    delete process.env.FAKE_LIMITED;
  }
});

test("a reply continues the same session, and merge brings the work in", async () => {
  crewSetup();
  const { profiles } = await load();
  const crew = await import("../src/crew.js");
  profiles.add("alt");
  const repo = crew.repoAt(makeRepo());
  const task = crew.launch(crew.createTask(repo, { prompt: "first pass", account: "alt" }));
  let [done] = (await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 })).tasks;
  const session = done.sessionId;
  crew.reply(repo, task.id, "now a follow-up");
  [done] = (await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 })).tasks;
  assert.equal(done.status, "done", done.error);
  assert.equal(done.sessionId, session);
  assert.match(done.result, /follow-up/);
  assert.equal(crew.merge(repo, task.id).ok, true);
  assert.ok(fs.existsSync(path.join(repo.top, "alt.txt")));
  assert.ok(fs.existsSync(path.join(repo.top, "alt-followup.txt")));
  assert.ok(!fs.existsSync(done.worktree));
  assert.equal(crew.getTask(repo, task.id).status, "merged");
});

test("stop ends a running agent and discard throws its work away", async () => {
  crewSetup();
  process.env.FAKE_DELAY_MS = "20000";
  try {
    const { profiles } = await load();
    const crew = await import("../src/crew.js");
    profiles.add("alt");
    const repo = crew.repoAt(makeRepo());
    const task = crew.launch(crew.createTask(repo, { prompt: "slow", account: "alt" }));
    await new Promise((r) => setTimeout(r, 1500));
    crew.stop(repo, task.id);
    const { timedOut, tasks } = await crew.wait(repo, [task.id], { timeoutMs: 10000, pollMs: 200 });
    assert.equal(timedOut, false);
    assert.equal(tasks[0].status, "stopped");
    crew.discard(repo, task.id);
    assert.ok(!fs.existsSync(task.worktree));
    assert.equal(crew.getTask(repo, task.id).status, "discarded");
  } finally {
    delete process.env.FAKE_DELAY_MS;
  }
});

test("the lead's MCP server lists its tools and runs a delegated task to the end", async () => {
  crewSetup();
  const { profiles } = await load();
  profiles.add("alt");
  const dir = makeRepo();
  const { spawn } = await import("node:child_process");
  const server = spawn(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "mcp"], {
    cwd: dir,
    env: { ...process.env, MULTI_CLAWD_LEAD: "main" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let buffer = "";
  server.stdout.on("data", (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      pending.get(msg.id)?.(msg);
    }
  });
  let next = 1;
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    assert.equal(init.result.serverInfo.name, "crew");
    const { result } = await call("tools/list", {});
    for (const name of ["delegate", "wait", "review", "reply", "merge", "show", "accounts"]) {
      assert.ok(result.tools.some((t) => t.name === name), name);
    }
    const started = await call("tools/call", { name: "delegate", arguments: { task: "make the alt file", account: "alt" } });
    const id = /Started (\w+)/.exec(started.result.content[0].text)[1];
    const waited = await call("tools/call", { name: "wait", arguments: { ids: [id], timeout_seconds: 30 } });
    assert.match(waited.result.content[0].text, /\[done\][\s\S]*Done as alt/);
    const review = await call("tools/call", { name: "review", arguments: { id } });
    assert.match(review.result.content[0].text, /alt\.txt/);
    const merged = await call("tools/call", { name: "merge", arguments: { id } });
    assert.match(merged.result.content[0].text, /Merged/);
    assert.ok(fs.existsSync(path.join(dir, "alt.txt")));
  } finally {
    server.stdin.end();
    server.kill();
  }
});

test("the old claude-alts folder moves to multi-clawd, with commands rebuilt", async () => {
  const { paths } = await load();
  const root = tmp("multi-clawd-move-");
  const saved = process.env.MULTI_CLAWD_HOME;
  delete process.env.MULTI_CLAWD_HOME;
  const savedLocal = process.env.LOCALAPPDATA;
  const savedXdg = process.env.XDG_DATA_HOME;
  process.env.LOCALAPPDATA = root;
  process.env.XDG_DATA_HOME = root;
  process.env.MULTI_CLAWD_USER_HOME = root;
  try {
    const home = paths.appHome();
    const old = path.join(path.dirname(home), "claude-alts");
    fs.mkdirSync(path.join(old, "profiles", "alt", "code"), { recursive: true });
    fs.writeFileSync(path.join(old, "profiles", "alt", "code", ".credentials.json"), "{}");
    fs.writeFileSync(path.join(old, "profiles.json"), JSON.stringify({ profiles: { alt: { code: true, desktop: false, color: "#2563eb" } } }));
    const { migrateFromClaudeAlts } = await import("../src/migrate.js");
    const moved = migrateFromClaudeAlts();
    assert.ok(moved);
    assert.ok(!fs.existsSync(old));
    assert.ok(fs.existsSync(path.join(home, "profiles", "alt", "code", ".credentials.json")));
    assert.ok(fs.existsSync(path.join(home, "bin", "claude-alt"))); // rebuilt for the new place
    assert.equal(migrateFromClaudeAlts(), null); // only once
  } finally {
    process.env.MULTI_CLAWD_HOME = saved;
    process.env.LOCALAPPDATA = savedLocal;
    if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = savedXdg;
  }
});

test("every Claude Code setup gets /multi-clawd and the crew tools, kept current by doctor", async () => {
  const { profiles, doctor } = await load();
  const chat = await import("../src/chat.js");
  profiles.add("alt");
  const mainJson = process.env.MULTI_CLAWD_MAIN_CODE_JSON;
  const before = JSON.parse(fs.readFileSync(mainJson, "utf8"));

  // your normal Claude isn't set up yet; doctor says so and fixes it
  assert.ok(doctor().problems.some((p) => p.profile === null && /\/multi-clawd/.test(p.message)));
  doctor({ fix: true });
  assert.ok(!doctor().problems.some((p) => /\/multi-clawd/.test(p.message)));

  const skill = fs.readFileSync(path.join(main, "skills", "multi-clawd", "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: multi-clawd\n/);
  assert.match(skill, /use my team/);
  assert.match(skill, /allowed-tools: mcp__crew__accounts,/);
  assert.match(skill, /# You lead a crew/);
  const after = JSON.parse(fs.readFileSync(mainJson, "utf8"));
  assert.deepEqual(after.oauthAccount, before.oauthAccount); // the rest of the file is untouched
  assert.deepEqual(after.mcpServers.git, before.mcpServers.git);
  assert.deepEqual(after.mcpServers.crew.args.slice(-1), ["mcp"]);
  assert.equal(after.mcpServers.crew.env.MULTI_CLAWD_LEAD, "main");

  // an edited skill is put back
  fs.writeFileSync(path.join(main, "skills", "multi-clawd", "SKILL.md"), "old");
  assert.ok(doctor().problems.some((p) => /skill \(out of date\)/.test(p.message)));

  // a config file it can't read is left alone
  fs.writeFileSync(mainJson, "{ not json");
  assert.throws(() => chat.install(chat.setups()[0]), /left alone/);
  assert.equal(fs.readFileSync(mainJson, "utf8"), "{ not json");

  fs.writeFileSync(mainJson, JSON.stringify(after));
  for (const setup of chat.setups()) chat.uninstall(setup);
  assert.ok(!fs.existsSync(path.join(main, "skills", "multi-clawd")));
  assert.ok(fs.existsSync(path.join(main, "skills", "mine")));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(mainJson, "utf8")).mcpServers), ["git"]);
});

test("agents can't run crews of their own", async () => {
  const { spawn } = await import("node:child_process");
  const server = spawn(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "mcp"], {
    env: { ...process.env, MULTI_CLAWD_AGENT: "1" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const answer = new Promise((resolve) => {
    let buffer = "";
    server.stdout.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.includes("\n")) resolve(JSON.parse(buffer.slice(0, buffer.indexOf("\n"))));
    });
  });
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })}\n`);
  try {
    assert.deepEqual((await answer).result.tools, []);
  } finally {
    server.kill();
  }
  const agent = fs.readFileSync(path.join(here, "..", "src", "agent.js"), "utf8");
  assert.match(agent, /"--disallowedTools", "mcp__crew"/);
});

test("the handoff note carries a lead's summary to the next lead", async () => {
  crewSetup();
  const crew = await import("../src/crew.js");
  const team = await import("../src/repo.js");
  const repo = team.repoAt(makeRepo());
  assert.equal(crew.readHandoff(repo), null);
  crew.writeHandoff(repo, "## Goal\nShop UI.\n", "main");
  crew.writeHandoff(repo, "## Goal\nShop UI, then waves.\n", "work");
  const saved = crew.readHandoff(repo);
  assert.equal(saved.by, "work");
  assert.equal(saved.note, "## Goal\nShop UI, then waves.");
  assert.match(saved.at, /^\d{4}-\d\d-\d\dT/);
  assert.match(fs.readFileSync(path.join(repo.common, "multi-clawd", "handoff.prev.md"), "utf8"), /by main/);
});

test("opening a profile brings it up to date with your setup, merging settings, only when something changed", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  const dir = paths.codeDir("work");
  const settings = path.join(dir, "settings.json");
  // the profile picks its own model and allows a tool for itself
  fs.writeFileSync(settings, JSON.stringify({ theme: "dark", model: "opus", permissions: { allow: ["Bash(ls)"] } }));
  assert.deepEqual(profiles.autoSync("work"), []); // your setup didn't change: nothing copied

  fs.writeFileSync(path.join(main, "settings.json"), JSON.stringify({ theme: "light", permissions: { allow: ["Read"] } }));
  fs.writeFileSync(path.join(main, "skills", "mine", "SKILL.md"), "# mine, v2");
  assert.ok(profiles.autoSync("work").includes("skills"));
  const merged = JSON.parse(fs.readFileSync(settings, "utf8"));
  assert.equal(merged.theme, "light"); // yours wins where both say something
  assert.equal(merged.model, "opus"); // the profile's own choice stays
  assert.deepEqual(merged.permissions.allow.sort(), ["Bash(ls)", "Read"]);
  assert.equal(fs.readFileSync(path.join(dir, "skills", "mine", "SKILL.md"), "utf8"), "# mine, v2");
  assert.deepEqual(profiles.autoSync("work"), []);

  // a profile's own crew server is never replaced by yours
  const mainJson = process.env.MULTI_CLAWD_MAIN_CODE_JSON;
  const j = JSON.parse(fs.readFileSync(mainJson, "utf8"));
  j.mcpServers.crew = { command: "x", env: { MULTI_CLAWD_LEAD: "main" } };
  j.mcpServers.extra = { command: "extra-mcp" };
  fs.writeFileSync(mainJson, JSON.stringify(j));
  profiles.autoSync("work");
  const servers = JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8")).mcpServers;
  assert.equal(servers.crew.env.MULTI_CLAWD_LEAD, "work");
  assert.deepEqual(servers.extra, { command: "extra-mcp" });

  // --fresh profiles are left alone
  profiles.add("clean", { copySetup: false });
  assert.deepEqual(profiles.autoSync("clean"), []);
});

test("the account badge is set up unless you have your own status line, and says which account this is", async () => {
  const { profiles, paths, doctor } = await load();
  const chat = await import("../src/chat.js");
  profiles.add("work");
  doctor({ fix: true });
  const mainSettings = JSON.parse(fs.readFileSync(path.join(main, "settings.json"), "utf8"));
  assert.match(mainSettings.statusLine.command, /multi-clawd\.js" badge$/);
  assert.equal(mainSettings.theme, "dark"); // the rest is untouched

  // your own status line is left alone, and isn't reported as a problem
  const workSettings = path.join(paths.codeDir("work"), "settings.json");
  fs.writeFileSync(workSettings, JSON.stringify({ statusLine: { type: "command", command: "my-line" } }));
  chat.install(chat.setups().find((s) => s.lead === "work"));
  assert.equal(JSON.parse(fs.readFileSync(workSettings, "utf8")).statusLine.command, "my-line");
  assert.ok(!doctor().problems.some((p) => /badge/.test(p.message)));

  const out = execFileSync(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "badge"], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: paths.codeDir("work"), NO_COLOR: "1" },
    encoding: "utf8",
  });
  assert.match(out, /work/);
  assert.doesNotMatch(out, /crew/); // not in a project with a crew
  for (const setup of chat.setups()) chat.uninstall(setup);
  assert.equal(JSON.parse(fs.readFileSync(path.join(main, "settings.json"), "utf8")).statusLine, undefined);
});

test("the badge shows the crew's tasks for the project the session is in", async () => {
  crewSetup();
  process.env.FAKE_DELAY_MS = "3000";
  try {
    const crew = await import("../src/crew.js");
    const dir = makeRepo();
    const repo = crew.repoAt(dir);
    crew.launch(crew.createTask(repo, { prompt: "slow work", account: "main" }));
    const out = execFileSync(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "badge"], {
      env: { ...process.env, NO_COLOR: "1" },
      input: JSON.stringify({ workspace: { current_dir: dir } }),
      encoding: "utf8",
    });
    assert.match(out, /^● main/);
    assert.match(out, /crew 1 running/);
  } finally {
    delete process.env.FAKE_DELAY_MS;
  }
});

test("delegating works like the Agent tool: an agent type and a model, on another account first", async () => {
  crewSetup();
  const { profiles } = await load();
  const crew = await import("../src/crew.js");
  profiles.add("alt");
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, ".claude", "agents"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "agents", "code-reviewer.md"), "---\nname: reviewer\ndescription: reviews\n---\nReview.");
  const repo = crew.repoAt(dir);
  assert.deepEqual(crew.agentTypes(repo), ["reviewer"]);

  // the lead is main, so the work goes to alt even though both are free
  assert.equal(crew.pickAccount(repo, { lead: "main" }), "alt");
  const task = crew.launch(crew.createTask(repo, { prompt: "review the shop branch", title: "Review shop", lead: "main", agentType: "reviewer", model: "sonnet" }));
  assert.equal(task.account, "alt");
  const { tasks } = await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 });
  assert.equal(tasks[0].status, "done", tasks[0].error);
  assert.match(tasks[0].result, /--agent reviewer --model sonnet/);
  assert.throws(() => crew.createTask(repo, { prompt: "x", agentType: "a b; rm -rf /" }), /isn't an agent type name/);
});

test("move copies this folder's latest chat into another account, ready to --resume", async () => {
  const { profiles, paths } = await load();
  const chats = await import("../src/chats.js");
  profiles.add("work");
  const dir = makeRepo();
  const key = chats.projectKey(dir);
  assert.match(key, /^[A-Za-z0-9-]+$/);
  const folder = path.join(main, "projects", key);
  fs.mkdirSync(path.join(folder, "new-chat", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(folder, "old-chat.jsonl"), "{}\n");
  fs.utimesSync(path.join(folder, "old-chat.jsonl"), new Date(2020, 0, 1), new Date(2020, 0, 1));
  fs.writeFileSync(path.join(folder, "new-chat.jsonl"), '{"hello":1}\n');
  fs.writeFileSync(path.join(folder, "new-chat", "subagents", "a.jsonl"), "{}\n");

  assert.equal(chats.moveChat({ from: "main", to: "work", dir }), "new-chat");
  const target = path.join(paths.codeDir("work"), "projects", key);
  assert.equal(fs.readFileSync(path.join(target, "new-chat.jsonl"), "utf8"), '{"hello":1}\n');
  assert.ok(fs.existsSync(path.join(target, "new-chat", "subagents", "a.jsonl")));
  assert.ok(fs.existsSync(path.join(folder, "new-chat.jsonl"))); // the original stays
  assert.throws(() => chats.moveChat({ from: "work", to: "work", dir }), /already on that account/);
  assert.throws(() => chats.moveChat({ from: "main", to: "work", dir: makeRepo() }), /no chat in/);

  const out = execFileSync(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "move", "work", "--no-open"], { cwd: dir, encoding: "utf8" });
  assert.match(out, /claude-work --resume [0-9a-f-]{36}/, "the CLI move hands over a fresh copy, so Claude Code does not ask to copy it");
});

test("moving a chat between accounts that share one projects folder leaves it where it is", async () => {
  const { profiles, paths } = await load();
  const chats = await import("../src/chats.js");
  profiles.add("work");
  fs.symlinkSync(path.join(main, "projects"), path.join(paths.codeDir("work"), "projects"), "junction");
  const dir = makeRepo();
  const folder = path.join(main, "projects", chats.projectKey(dir));
  fs.mkdirSync(path.join(folder, "chat", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(folder, "chat.jsonl"), '{"hello":1}\n');
  fs.writeFileSync(path.join(folder, "chat", "subagents", "a.jsonl"), "{}\n");
  assert.equal(chats.moveChat({ from: "main", to: "work", dir, id: "chat" }), "chat");
  assert.equal(fs.readFileSync(path.join(folder, "chat.jsonl"), "utf8"), '{"hello":1}\n');
  assert.equal(fs.readFileSync(path.join(folder, "chat", "subagents", "a.jsonl"), "utf8"), "{}\n");
});

test("clean removes finished agents' worktrees, branches and records, and keeps unmerged work", async () => {
  crewSetup();
  const crew = await import("../src/crew.js");
  const repo = crew.repoAt(makeRepo());
  const merged = crew.launch(crew.createTask(repo, { prompt: "merge me", account: "main" }));
  const left = crew.launch(crew.createTask(repo, { prompt: "leave me", account: "main" }));
  const byHand = crew.launch(crew.createTask(repo, { prompt: "merged by hand", account: "main" }));
  await crew.wait(repo, [merged.id, left.id, byHand.id], { timeoutMs: 30000, pollMs: 200 });
  assert.equal(crew.merge(repo, merged.id).ok, true);
  // merged with git by hand: the record still says done or stopped, git says merged
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "-s", "ours", "-m", "by hand", byHand.branch], { cwd: repo.main });
  crew.writeTask({ ...crew.listTasks(repo).find((t) => t.id === byHand.id), status: "stopped" });
  // an old-style account worktree that's fully merged
  execFileSync("git", ["worktree", "add", "-q", "-b", "clawd/alt", path.join(path.dirname(repo.main), "game.alt")], { cwd: repo.main });

  const out = crew.clean(repo);
  assert.deepEqual(out.kept.map((t) => t.id), [left.id]);
  assert.ok(fs.existsSync(left.worktree));
  assert.equal(crew.listTasks(repo).map((t) => t.id).join(), left.id); // the merged task's record is gone
  const branches = execFileSync("git", ["branch", "--format=%(refname:short)"], { cwd: repo.main, encoding: "utf8" });
  assert.doesNotMatch(branches, /clawd\/alt/);
  assert.match(branches, new RegExp(left.branch));

  const everything = crew.clean(repo, { all: true });
  assert.equal(everything.kept.length, 0);
  assert.ok(!fs.existsSync(left.worktree));
  assert.equal(crew.listTasks(repo).length, 0);
});

test("clean also removes branches merged by squash or rebase, and judges from inside a worktree", async () => {
  const crew = await import("../src/crew.js");
  const dir = fs.realpathSync(tmp("clean-merge-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const main = path.join(dir, "game");
  fs.mkdirSync(main);
  g(main, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(main, "a"), "1");
  g(main, "add", "-A");
  g(main, "commit", "-qm", "init");
  const wt = (b) => {
    const d = path.join(dir, `game.${b.replace("/", "-")}`);
    g(main, "worktree", "add", "-q", "-b", b, d);
    fs.writeFileSync(path.join(d, b.replace("/", "_")), "x");
    g(d, "add", "-A");
    g(d, "commit", "-qm", b);
    return d;
  };
  for (const b of ["clawd/ff", "clawd/mc", "clawd/sq", "clawd/rb"]) wt(b);
  const open = wt("clawd/open");
  g(main, "merge", "-q", "--ff-only", "clawd/ff");
  g(main, "merge", "-q", "--no-ff", "-m", "mc", "clawd/mc");
  g(main, "merge", "-q", "--squash", "clawd/sq");
  g(main, "commit", "-qm", "squash");
  g(main, "cherry-pick", "clawd/rb");
  // run from inside the unmerged agent's worktree: still judged against main
  const repo = crew.repoAt(open);
  const out = crew.clean(repo);
  assert.equal(out.branches, 4);
  assert.equal(g(main, "branch", "--format=%(refname:short)").split("\n").sort().join(), "clawd/open,main");
});

test("doctor warns when profiles' settings.json is no longer hard-linked to the shared one", async () => {
  const { profiles, paths, doctor } = await load();
  profiles.add("a", { copySetup: false });
  profiles.add("b", { copySetup: false });
  const link = (n) => {
    const f = path.join(paths.codeDir(n), "settings.json");
    fs.rmSync(f, { force: true });
    fs.linkSync(path.join(main, "settings.json"), f);
    return f;
  };
  link("a");
  const b = link("b");
  const bad = () => doctor().problems.filter((p) => /hard-linked/.test(p.message));
  assert.equal(bad().length, 0);
  // an editor that saves by replacing the file breaks the link
  fs.rmSync(b);
  fs.writeFileSync(b, '{"theme":"dark"}');
  assert.equal(bad().length, 1);
  assert.equal(bad()[0].profile, "b");
  assert.match(bad()[0].message, /ln |mklink/);
});

test("login signs a profile in, and catches signing in as an account that's already used", async () => {
  crewSetup();
  const { profiles } = await load();
  profiles.add("work");
  const cli = (email) =>
    execFileSync(process.execPath, [path.join(here, "..", "bin", "multi-clawd.js"), "login", "work"], {
      env: { ...process.env, FAKE_LOGIN_EMAIL: email, NO_COLOR: "1" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  // signed in to the browser as the main account: caught
  try {
    cli("me@main.dev");
    assert.fail("should exit 1");
  } catch (error) {
    assert.match(error.stdout, /the same account as main/);
  }
  assert.match(cli("work@x.dev"), /work is signed in as work@x\.dev/);
});

test("agents get the lead's notes, and the ignored files .worktreeinclude lists", async () => {
  crewSetup();
  const crew = await import("../src/crew.js");
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, ".gitignore"), ".env\nlogs/\nsecret.key\n");
  fs.writeFileSync(path.join(dir, ".worktreeinclude"), "# what agents need\n.env\nconfig/*.local.json\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "ignore"], { cwd: dir });
  fs.writeFileSync(path.join(dir, ".env"), "TOKEN=x\n");
  fs.writeFileSync(path.join(dir, "secret.key"), "no\n");
  fs.mkdirSync(path.join(dir, "config"));
  fs.writeFileSync(path.join(dir, "config", "app.local.json"), "{}");
  fs.appendFileSync(path.join(dir, ".gitignore"), "config/*.local.json\n");
  const repo = crew.repoAt(dir);
  crew.writeHandoff(repo, "Goal: coins, not gems.", "main");
  const task = crew.launch(crew.createTask(repo, { prompt: "write the file", account: "main" }));
  assert.ok(fs.existsSync(path.join(task.worktree, ".env")));
  assert.ok(fs.existsSync(path.join(task.worktree, "config", "app.local.json")));
  assert.ok(!fs.existsSync(path.join(task.worktree, "secret.key"))); // not listed
  const { tasks } = await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 });
  // the task comes first in the prompt, the lead's notes after it
  assert.match(fs.readFileSync(path.join(task.worktree, "main.txt"), "utf8"), /write the file/);
  assert.match(tasks[0].result, /Read the lead's notes/);
});

test("an account's newest limit hit decides, so a stated reset frees it", async () => {
  crewSetup();
  const { profiles } = await load();
  const crew = await import("../src/crew.js");
  profiles.add("alt");
  const repo = crew.repoAt(makeRepo());
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const a = crew.createTask(repo, { prompt: "a", account: "alt" });
  a.limits = [{ account: "alt", at: ago(60) }]; // no reset stated: the 5-hour guess alone would keep alt limited
  crew.writeTask(a);
  const b = crew.createTask(repo, { prompt: "b", account: "alt" });
  b.limits = [{ account: "alt", at: ago(50), resetsAt: ago(5) }, { account: "main", at: ago(10) }];
  crew.writeTask(b);
  assert.deepEqual([...crew.limitedAccounts(repo)], ["main"]);
  assert.equal(crew.pickAccount(repo, {}), "alt");
});

test("reads when a usage limit lifts from Claude Code's message", async () => {
  const { resetTime } = await import("../src/agent.js");
  const now = new Date(2026, 11, 16, 6, 39).getTime();
  assert.equal(resetTime("You've hit your 5-hour limit · resets 6:50am (America/Indiana/Indianapolis)", now), new Date(2026, 11, 16, 6, 50).getTime());
  assert.equal(resetTime("limit · resets 10pm (America/Indiana/Indianapolis)", now), new Date(2026, 11, 16, 22, 0).getTime());
  assert.equal(resetTime("resets 1:50am", now), new Date(2026, 11, 17, 1, 50).getTime()); // already past today: tomorrow
  assert.equal(resetTime("Claude AI usage limit reached|1764200000", now), 1764200000 * 1000);
  assert.equal(resetTime("Claude AI usage limit reached", now), null);
});

test("when every account is at its limit, the task waits for a reset instead of failing", async () => {
  crewSetup();
  const limitFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mc-limit-")), "limited.txt");
  fs.writeFileSync(limitFile, "main,alt");
  process.env.FAKE_LIMITED_FILE = limitFile;
  process.env.MULTI_CLAWD_LIMIT_WAIT_MS = "300";
  try {
    const { profiles } = await load();
    const crew = await import("../src/crew.js");
    profiles.add("alt");
    const repo = crew.repoAt(makeRepo());
    const task = crew.launch(crew.createTask(repo, { prompt: "night work", account: "alt" }));
    const deadline = Date.now() + 20000;
    while (!crew.getTask(repo, task.id).waitingUntil) {
      assert.ok(Date.now() < deadline, "task never started waiting");
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(crew.getTask(repo, task.id).status, "running");
    fs.writeFileSync(limitFile, ""); // the reset
    const { tasks } = await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 });
    assert.equal(tasks[0].status, "done", tasks[0].error);
    assert.match(tasks[0].notes.join(" "), /every account hit its usage limit; waited, then continued on/);
  } finally {
    delete process.env.FAKE_LIMITED_FILE;
    delete process.env.MULTI_CLAWD_LIMIT_WAIT_MS;
  }
});

test("an agent that hits a limit continues the same conversation on the next account", async () => {
  crewSetup();
  process.env.FAKE_LIMITED = "alt";
  try {
    const { profiles } = await load();
    const crew = await import("../src/crew.js");
    profiles.add("alt");
    const repo = crew.repoAt(makeRepo());
    const task = crew.launch(crew.createTask(repo, { prompt: "limited work", account: "alt" }));
    const { tasks } = await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 });
    assert.equal(tasks[0].status, "done", tasks[0].error);
    assert.equal(tasks[0].account, "main");
    assert.match(tasks[0].result, /follow-up/); // resumed, not started over
  } finally {
    delete process.env.FAKE_LIMITED;
  }
});

test("the Claude Code plugin's skill and version match the program's", async () => {
  const chat = await import("../src/chat.js");
  const root = path.join(here, "..");
  // git on Windows may check it out with CRLF line endings
  const skill = fs.readFileSync(path.join(root, "plugin", "skills", "multi-clawd", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(skill, chat.skillText({ prefix: chat.PLUGIN_PREFIX, plugin: true }), "run: node scripts/build-plugin.mjs");
  const plugin = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(plugin.version, JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);
  assert.match(plugin.mcpServers.crew.args[0], /CLAUDE_PLUGIN_ROOT.*bin\/multi-clawd\.js/);
});

test("with the plugin installed, the program removes its own duplicate /multi-clawd", async () => {
  const { doctor } = await load();
  const chat = await import("../src/chat.js");
  doctor({ fix: true });
  assert.ok(fs.existsSync(path.join(main, "skills", "multi-clawd")));
  fs.writeFileSync(path.join(main, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "multi-clawd@claykrs": [{}] } }));
  assert.ok(doctor().problems.some((p) => /duplicate of the plugin/.test(p.message)));
  doctor({ fix: true });
  assert.ok(!fs.existsSync(path.join(main, "skills", "multi-clawd")));
  assert.equal(JSON.parse(fs.readFileSync(process.env.MULTI_CLAWD_MAIN_CODE_JSON, "utf8")).mcpServers.crew, undefined);
  assert.ok(!doctor().problems.some((p) => /multi-clawd/.test(p.message)));
  assert.equal(chat.pluginInstalled(chat.setups()[0]), true);
});

// ---- one Claude: `claude` on the account with the most usage left ----

const CLI = path.join(here, "..", "bin", "multi-clawd.js");
const nowS = () => Math.floor(Date.now() / 1000);
function oneSetup({ main, alt }) {
  process.env.MULTI_CLAWD_CLAUDE = `"${process.execPath}" "${fakeClaude}"`;
  process.env.MULTI_CLAWD_ASSUME_SIGNED_IN = "1";
  process.env.MULTI_CLAWD_NO_USAGE_FETCH = "1";
  const cache = path.join(process.env.MULTI_CLAWD_HOME, "cache");
  fs.mkdirSync(cache, { recursive: true });
  if (main) fs.writeFileSync(path.join(cache, "usage-main.json"), JSON.stringify(main));
  if (alt) fs.writeFileSync(path.join(cache, "usage-alt.json"), JSON.stringify(alt));
}
const usage = (five, seven = 10, resets = nowS() + 3600) => ({ five_hour: { used_percentage: five, resets_at: resets }, seven_day: { used_percentage: seven, resets_at: nowS() + 86400 } });
// the launcher as a terminal would start it, outside any Claude Code session
function launcherEnv(extra = {}) {
  const env = { ...process.env, FAKE_INTERACTIVE: "1", MULTI_CLAWD_ONE_WATCH: "1", MULTI_CLAWD_WATCH_MS: "100", MULTI_CLAWD_NO_CHAT_SETUP: "1", ...extra };
  for (const key of ["CLAUDECODE", "MULTI_CLAWD_ONE", "MULTI_CLAWD_AGENT", "CLAUDE_CONFIG_DIR"]) delete env[key];
  return env;
}
const launcher = (args, extra, cwd = tmp("multi-clawd-cwd-")) =>
  spawnSync(process.execPath, [CLI, ...args], { env: launcherEnv(extra), cwd, encoding: "utf8", timeout: 60000 });
const shimRun = (shim, args, extra) =>
  isWindows
    ? spawnSync("cmd.exe", ["/d", "/c", shim, ...args], { env: launcherEnv(extra), cwd: tmp("multi-clawd-cwd-"), encoding: "utf8", timeout: 60000 })
    : spawnSync(shim, args, { env: launcherEnv(extra), cwd: tmp("multi-clawd-cwd-"), encoding: "utf8", timeout: 60000 });

test("one Claude picks the account with the most usage left", async () => {
  const { pickAccount, limitedUntil } = await import("../src/one.js");
  const names = ["main", "alt"];
  assert.equal(pickAccount(names, { main: usage(62), alt: usage(40) }), "alt"); // lower 5-hour %
  assert.equal(pickAccount(names, { main: usage(30), alt: usage(40) }), "main");
  assert.equal(pickAccount(names, { main: usage(50, 87), alt: usage(50, 30) }), "alt"); // tie: lower weekly %
  assert.equal(pickAccount(names, { main: usage(100), alt: usage(95) }), "alt"); // skip one at its limit
  assert.equal(pickAccount(names, { main: usage(20, 100), alt: usage(95) }), "alt"); // a weekly limit counts too
  assert.equal(pickAccount(names, { main: usage(100, 10, nowS() + 600), alt: usage(100, 10, nowS() + 60) }), "alt"); // both out: first reset
  assert.equal(pickAccount(names, { main: usage(100, 10, nowS() - 60), alt: usage(40) }), "main"); // its limit already lifted
  assert.equal(pickAccount(names, { main: null, alt: usage(90) }), "alt"); // no figures comes last
  assert.ok(limitedUntil(usage(100)) > Date.now());
  assert.equal(limitedUntil(usage(99)), 0);
});

test("reads Claude Code's usage-limit line from a transcript", async () => {
  const { limitLine } = await import("../src/one.js");
  const line = JSON.stringify({ type: "assistant", sessionId: "s1", message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 12:10am (America/Indiana/Indianapolis)" }] }, apiError: "usage_limit_reached", apiErrorParams: { rate_limit_info: { resetsAt: 1796447400 } } });
  assert.deepEqual(limitLine(line), { sessionId: "s1", resetsAt: 1796447400000 });
  assert.equal(limitLine(JSON.stringify({ type: "user", sessionId: "s1", message: { content: "why did I hit your usage limit" } })), null);
  assert.equal(limitLine(line.replace('"isSidechain"', "x").replace('"type":"assistant"', '"type":"assistant","isSidechain":true')), null);
});

test("claude starts on the account with more usage left; claude-john, claude-jane and claude-alt force one", async () => {
  const { profiles, paths } = await load();
  profiles.add("alt");
  oneSetup({ main: usage(62), alt: usage(30) });
  for (const args of [["label", "main", "john"], ["label", "alt", "jane"], ["one", "on"]]) execFileSync(process.execPath, [CLI, ...args], { env: launcherEnv(), stdio: "pipe" });
  const shim = (name) => path.join(paths.binDir(), isWindows ? `${name}.cmd` : name);
  let out = shimRun(shim("claude"), ["--resume", "abc"]);
  assert.match(out.stdout, /RAN alt --resume abc/, out.stderr);
  assert.match(shimRun(shim("claude-john"), []).stdout, /RAN main/);
  assert.match(shimRun(shim("claude-jane"), []).stdout, /RAN alt/);
  assert.match(shimRun(shim("claude-alt"), []).stdout, /RAN alt/);
  // usage changes: claude follows it
  oneSetup({ main: usage(10), alt: usage(30) });
  assert.match(shimRun(shim("claude"), ["-c"]).stdout, /RAN main -c/);
  // exit codes come through
  assert.equal(shimRun(shim("claude"), [], { FAKE_EXIT: "3" }).status, 3);
  // the badge says which account, by its name
  const badge = execFileSync(process.execPath, [CLI, "badge"], { env: { ...launcherEnv(), CLAUDE_CONFIG_DIR: paths.codeDir("alt") }, input: "{}", encoding: "utf8" });
  assert.match(badge, /jane/);
});

test("claude never runs itself: it and the crew find the real Claude Code past multi-clawd's commands", async () => {
  const { profiles, paths } = await load();
  profiles.add("alt");
  oneSetup({ main: usage(10), alt: usage(30) });
  delete process.env.MULTI_CLAWD_CLAUDE;
  execFileSync(process.execPath, [CLI, "one", "on"], { env: launcherEnv(), stdio: "pipe" });
  const PATH = `${paths.binDir()}${path.delimiter}${fakeBin}${path.delimiter}${process.env.PATH}`;
  const one = await import("../src/one.js");
  const saved = process.env.PATH;
  process.env.PATH = PATH;
  try {
    assert.equal(path.dirname(one.realClaude().file), fakeBin);
    assert.match(one.claudeLine(["-p"]), new RegExp(`${path.basename(fakeBin)}.*claude.* -p$`));
  } finally {
    process.env.PATH = saved;
  }
  // `claude` through the PATH: the shim, then the fake claude (it echoes), not the shim again
  const out = isWindows
    ? spawnSync("cmd.exe", ["/d", "/c", "claude", "--version"], { env: launcherEnv({ PATH }), encoding: "utf8", timeout: 30000 })
    : spawnSync("claude", ["--version"], { env: launcherEnv({ PATH }), encoding: "utf8", timeout: 30000 });
  assert.match(out.stdout, /ARGS=--version/, out.stderr);
  // inside a Claude Code session, plain claude stays on that session's account
  const inside = spawnSync(process.execPath, [CLI, "claude", "-p", "hi"], { env: { ...launcherEnv({ PATH }), CLAUDECODE: "1", CLAUDE_CONFIG_DIR: paths.codeDir("alt") }, encoding: "utf8", timeout: 30000 });
  assert.match(inside.stdout, /CONFIG=.*profiles.alt.code/, inside.stderr);
});

test("at its usage limit, the session moves to the other account with --resume", async () => {
  const { profiles } = await load();
  profiles.add("alt");
  oneSetup({ main: usage(10), alt: usage(30) });
  execFileSync(process.execPath, [CLI, "label", "main", "john"], { env: launcherEnv(), stdio: "pipe" });
  execFileSync(process.execPath, [CLI, "label", "alt", "jane"], { env: launcherEnv(), stdio: "pipe" });
  const out = launcher(["claude", "--model", "opus", "fix it"], { FAKE_LIMITED: "main" });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /RAN main --model opus fix it/);
  assert.match(out.stderr, /→ jane \(john at limit, resets \d+:\d\d[ap]m\)/);
  assert.match(out.stdout, /RAN alt --model opus --resume [0-9a-f-]{36} Usage moved from john to jane .*Carry on/);
  // the next claude knows john is out
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.MULTI_CLAWD_HOME, "cache", "usage-main.json"), "utf8")).five_hour.used_percentage, 100);
});

test("/switch ends the session and resumes the same chat on the other account; each account's own settings apply", async () => {
  const { profiles, paths } = await load();
  profiles.add("alt");
  oneSetup({ main: usage(10), alt: usage(30) });
  execFileSync(process.execPath, [CLI, "label", "main", "john"], { env: launcherEnv(), stdio: "pipe" });
  execFileSync(process.execPath, [CLI, "label", "alt", "jane"], { env: launcherEnv(), stdio: "pipe" });
  const own = path.join(paths.codeDir("alt"), "account-settings.json");
  fs.writeFileSync(own, JSON.stringify({ theme: "custom:vivid-jane" }));
  const cwd = tmp("multi-clawd-cwd-");
  const out = launcher(["claude", "fix it"], { FAKE_SWITCH_TO: "alt" }, cwd);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /RAN main fix it/);
  assert.match(out.stderr, /→ jane \(switched from john\)/);
  assert.ok(new RegExp(`RAN alt --settings ${own.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} --resume [0-9a-f-]{36}`).test(out.stdout), out.stdout);
  // outside a launcher there is nobody to ask
  const alone = spawnSync(process.execPath, [CLI, "switch", "jane"], { env: { ...launcherEnv(), MULTI_CLAWD_SWITCH: "" }, cwd, encoding: "utf8" });
  assert.equal(alone.status, 0, alone.stderr);
  assert.match(alone.stdout, /claude-jane --resume [0-9a-f-]{36}/, "outside a launcher it copies the chat and says how to open it");
});

test("when both accounts are out, claude counts down to the first reset, then carries on", async () => {
  const { profiles } = await load();
  profiles.add("alt");
  oneSetup({ main: usage(10), alt: usage(100, 10, nowS() + 600) });
  const started = Date.now();
  const out = launcher(["claude"], { FAKE_LIMITED: "main", FAKE_RESETS_AT: String(nowS() + 2) });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stderr, /All accounts at limit/);
  assert.match(out.stdout, /RAN main --resume session-new Usage limit has reset/);
  assert.ok(Date.now() - started >= 2000);
});

test("another session's limit line in the same folder doesn't end this one", async () => {
  const { profiles } = await load();
  profiles.add("alt");
  oneSetup({ main: usage(10), alt: usage(30) });
  for (const kind of ["moved", "live"]) {
    const out = launcher(["claude"], { FAKE_OTHER_LIMIT: kind });
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stderr, /at limit/, kind);
    assert.doesNotMatch(out.stdout, /--resume/, kind);
  }
});

test("goal --help prints usage instead of starting a lead, and other flags are rejected", () => {
  const help = launcher(["goal", "--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /multi-clawd goal "\.\.\."/);
  assert.doesNotMatch(help.stdout, /leads/);
  const bad = launcher(["goal", "--bogus"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Unknown option "--bogus"/);
});

// Claude Code marks a chat with the login holding it and asks before another login resumes it
function markedChat(paths, dir, owner) {
  const chats = path.join(main, "projects", path.resolve(dir).replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(chats, { recursive: true });
  const id = "11111111-2222-3333-4444-555555555555";
  fs.writeFileSync(path.join(chats, `${id}.jsonl`), `${JSON.stringify({ type: "user", sessionId: id })}\n${JSON.stringify({ type: "session-owner", accountUuid: owner, organizationUuid: "org", sessionId: id })}\n`);
  const login = (file, uuid) => fs.writeFileSync(file, JSON.stringify({ ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}), oauthAccount: { accountUuid: uuid } }));
  login(process.env.MULTI_CLAWD_MAIN_CODE_JSON, "uuid-main");
  login(path.join(paths.codeDir("alt"), ".claude.json"), "uuid-alt");
  return { id, file: path.join(chats, `${id}.jsonl`) };
}

test("claimChat: a chat marked with another login is forked without the mark; its own login resumes it as is", async () => {
  const { profiles, paths } = await load();
  const chats = await import("../src/chats.js");
  profiles.add("alt");
  const dir = tmp("multi-clawd-cwd-");
  const { id, file } = markedChat(paths, dir, "uuid-main");
  const accounts = ["main", "alt"];
  assert.equal(chats.chatMark(file), "uuid-main");
  assert.equal(chats.chatOwner({ dir, id, accounts }), "main");
  assert.equal(chats.claimChat({ account: "main", dir, id, accounts }), id);
  const fresh = chats.claimChat({ account: "alt", dir, id, accounts });
  assert.notEqual(fresh, id);
  const copy = path.join(paths.codeDir("alt"), "projects", chats.projectKey(dir), `${fresh}.jsonl`);
  assert.equal(chats.chatMark(copy), null, "the copy carries no owner mark, so alt resumes it without asking");
  assert.match(fs.readFileSync(copy, "utf8"), new RegExp(fresh));
  // marked as alt but kept in main's folder: alt's own chat, copied over under the same id
  const dir2 = tmp("multi-clawd-cwd-");
  const other = markedChat(paths, dir2, "uuid-alt");
  assert.equal(chats.claimChat({ account: "alt", dir: dir2, id: other.id, accounts }), other.id);
  assert.ok(fs.existsSync(path.join(paths.codeDir("alt"), "projects", chats.projectKey(dir2), `${other.id}.jsonl`)));
});

test("claude --resume stays on the chat's own account while it has usage, else forks onto the one with usage: never the account prompt", async () => {
  const { profiles, paths } = await load();
  profiles.add("alt");
  const cwd = tmp("multi-clawd-cwd-");
  const { id } = markedChat(paths, cwd, "uuid-main");
  oneSetup({ main: usage(40), alt: usage(10) });
  let out = launcher(["claude", "--resume", id], {}, cwd);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`RAN main --resume ${id}`), "alt has more left, but main owns the chat and isn't out");
  oneSetup({ main: usage(100), alt: usage(10) });
  out = launcher(["claude", "--resume", id], {}, cwd);
  assert.equal(out.status, 0, out.stderr);
  const moved = out.stdout.match(/RAN alt --resume ([0-9a-f-]{36})/);
  assert.ok(moved && moved[1] !== id, out.stdout);
  // an account named outright (multi-clawd run alt --resume ...) gets a fork too
  out = launcher(["run", "alt", "--resume", id], {}, cwd);
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, new RegExp(`--resume ${id}`));
  assert.match(out.stdout, /RAN alt --resume [0-9a-f-]{36}/);
});

test("a session started in the home folder runs in the stand-in folder, so no start or switch stops at the trust screen", async () => {
  const { profiles, paths } = await load();
  const chats = await import("../src/chats.js");
  profiles.add("alt");
  const home = process.env.MULTI_CLAWD_USER_HOME;
  const standIn = tmp("multi-clawd-standin-");
  const key = (account, dir) => path.join(account === "main" ? main : paths.codeDir(account), "projects", chats.projectKey(dir));
  const { id } = markedChat(paths, home, "uuid-main");
  oneSetup({ main: usage(10), alt: usage(30) });
  // a fresh start, then a usage limit: both runs land in the stand-in, never in home
  let out = launcher(["claude", "fix it"], { FAKE_LIMITED: "main", MULTI_CLAWD_HOME_STANDIN: standIn }, home);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stderr, /continuing in .*multi-clawd-standin-.* \(home folder can't stay trusted\)/);
  const moved = out.stdout.match(/RAN alt --resume ([0-9a-f-]{36})/);
  assert.ok(moved, out.stdout);
  assert.ok(fs.existsSync(path.join(key("main", standIn), "session-new.jsonl")), "the first run was in the stand-in");
  assert.ok(fs.existsSync(path.join(key("alt", standIn), `${moved[1]}.jsonl`)), "the relaunch after the limit was in the stand-in");
  assert.ok(!fs.existsSync(path.join(key("main", home), "session-new.jsonl")));
  // a chat from home is copied over (same account, same id) and resumed there
  oneSetup({ main: usage(10), alt: usage(30) });
  out = launcher(["claude", "--resume", id], { MULTI_CLAWD_HOME_STANDIN: standIn }, home);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`RAN main --resume ${id}`));
  assert.ok(fs.existsSync(path.join(key("main", standIn), `${id}.jsonl`)));
  // -c continues home's newest chat, not the stand-in's
  fs.utimesSync(path.join(key("main", home), `${id}.jsonl`), new Date(), new Date(Date.now() + 60000));
  out = launcher(["claude", "-c"], { MULTI_CLAWD_HOME_STANDIN: standIn }, home);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`RAN main --resume ${id}`));
  // the chat went on in the stand-in: resuming it from home again keeps that, not home's older copy
  const there = path.join(key("main", standIn), `${id}.jsonl`);
  fs.appendFileSync(there, `${JSON.stringify({ type: "user", sessionId: id, said: "later" })}\n`);
  fs.utimesSync(there, new Date(), new Date(Date.now() + 120000));
  out = launcher(["claude", "--resume", id], { MULTI_CLAWD_HOME_STANDIN: standIn }, home);
  assert.equal(out.status, 0, out.stderr);
  assert.match(fs.readFileSync(there, "utf8"), /later/);
  // -c from home after a session in the stand-in continues that session
  const later = "99999999-2222-3333-4444-555555555555";
  fs.writeFileSync(path.join(key("main", standIn), `${later}.jsonl`), `${JSON.stringify({ type: "user", sessionId: later })}\n`);
  fs.utimesSync(path.join(key("main", standIn), `${later}.jsonl`), new Date(), new Date(Date.now() + 300000));
  out = launcher(["claude", "-c"], { MULTI_CLAWD_HOME_STANDIN: standIn }, home);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`RAN main --resume ${later}`));
  // a relative path given to a flag still means the home folder's file
  fs.writeFileSync(path.join(home, "mcp.json"), "{}");
  out = launcher(["claude", "--mcp-config", "mcp.json", "hi"], { MULTI_CLAWD_HOME_STANDIN: standIn }, home);
  assert.ok(out.stdout.includes(`--mcp-config ${path.join(home, "mcp.json")} hi`), out.stdout);
  // any other folder is left as it is
  out = launcher(["claude", "fix it"], { MULTI_CLAWD_HOME_STANDIN: standIn });
  assert.doesNotMatch(out.stderr, /continuing in/);
});

test("a terminal that inherited a Claude Code session's tool environment gets a clean one", async () => {
  const { dropLeakedSession } = await import("../src/one.js");
  const leaked = { PATH: "p", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", CLAUDE_PID: "9", CLAUDE_CONFIG_DIR: "d",
    NO_COLOR: "1", GIT_EDITOR: "true", MULTI_CLAWD_ONE: "sam", CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "75" };
  assert.deepEqual(dropLeakedSession(leaked, true), { PATH: "p", CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "75" });
  // inside a session (its tools have no terminal) nothing changes, and neither does a person's own NO_COLOR
  assert.equal(dropLeakedSession(leaked, false), leaked);
  const own = { PATH: "p", NO_COLOR: "1" };
  assert.equal(dropLeakedSession(own, true), own);
});

// ---- the usage plan ----

const PLAN = { reserve: 25, fiveHourStop: 85, spendDownReserve: 10, spendDownHours: 24, background: ["alt"], models: { chat: "opus", crew: "sonnet", never: ["fable"] } };
const writePlan = (plan) => {
  fs.mkdirSync(process.env.MULTI_CLAWD_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.MULTI_CLAWD_HOME, "plan.json"), JSON.stringify(plan));
};
// usage figures whose week resets in weekH hours
const figures = (five, week = 10, weekH = 72) => ({ five_hour: { used_percentage: five, resets_at: nowS() + 3600 }, seven_day: { used_percentage: week, resets_at: nowS() + weekH * 3600 } });
function cacheUsage(byName) {
  const cache = path.join(process.env.MULTI_CLAWD_HOME, "cache");
  fs.mkdirSync(cache, { recursive: true });
  for (const [name, u] of Object.entries(byName)) fs.writeFileSync(path.join(cache, `usage-${name}.json`), JSON.stringify(u));
}
// a test that runs git keeps the environment's GIT_* variables (a git hook's) away from it
function withoutGitEnv(fn) {
  const saved = Object.entries(process.env).filter(([k]) => k.startsWith("GIT_"));
  for (const [k] of saved) delete process.env[k];
  return Promise.resolve()
    .then(fn)
    .finally(() => Object.assign(process.env, Object.fromEntries(saved)));
}

test("chats under a usage plan: an account under its 5-hour stop, in the plan's order, reserve or not", async () => {
  const { pickChatAccount } = await import("../src/one.js");
  const names = ["main", "alt", "sam"];
  const plan = { ...PLAN, you: ["main", "sam"] };
  // no plan: the most usage left, as before
  assert.equal(pickChatAccount(names, { main: figures(50, 90), alt: figures(20), sam: figures(30) }, null), "alt");
  // the first listed account under the stop, though others have more left and its week is past the reserve
  assert.equal(pickChatAccount(names, { main: figures(50, 90), alt: figures(20), sam: figures(30) }, plan), "main");
  assert.equal(pickChatAccount(names, { main: figures(86), alt: figures(20), sam: figures(30) }, plan), "sam");
  // listed ones over the stop: one that isn't listed but is under it
  assert.equal(pickChatAccount(names, { main: figures(90), alt: figures(60), sam: figures(88) }, plan), "alt");
  // every account over the stop: as without a plan
  assert.equal(pickChatAccount(names, { main: figures(95), alt: figures(90), sam: figures(88) }, plan), "sam");
});

test("claude with a usage plan starts where the plan says, on the plan's model unless you name one", async () => {
  const { profiles } = await load();
  profiles.add("alt");
  oneSetup({ main: figures(50, 90), alt: figures(20) });
  let out = launcher(["claude", "fix it"]); // no plan: as before
  assert.match(out.stdout, /RAN alt fix it/, out.stderr);
  writePlan({ ...PLAN, you: ["main"] });
  out = launcher(["claude", "fix it"]);
  assert.match(out.stdout, /RAN main --model opus fix it/, out.stderr);
  out = launcher(["claude", "--model", "sonnet", "fix it"]);
  assert.match(out.stdout, /RAN main --model sonnet fix it/, out.stderr);
  assert.doesNotMatch(out.stdout, /opus/);
  // a model the plan rules out never reaches Claude Code
  out = launcher(["claude", "--model=claude-fable-5", "fix it"]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /usage plan rules out claude-fable-5/);
  assert.doesNotMatch(out.stdout, /RAN/);
  // commands that aren't a session get no model
  out = launcher(["claude", "mcp", "list"]);
  assert.match(out.stdout, /RAN main mcp list/, out.stderr);
  assert.doesNotMatch(out.stdout, /--model/);
  writePlan({ ...PLAN, models: { chat: "fable", never: ["fable"] } });
  out = launcher(["claude", "fix it"]);
  assert.match(out.stdout, /RAN alt fix it/, out.stderr);
});

test("crew tasks under a usage plan keep the reserve and stay on its background accounts", async () => {
  crewSetup();
  const { profiles } = await load();
  const crew = await import("../src/crew.js");
  profiles.add("alt");
  profiles.add("work");
  const repo = { common: tmp("multi-clawd-common-") }; // no tasks recorded
  cacheUsage({ main: figures(10), alt: figures(10, 80), work: figures(10) });
  assert.equal(crew.pickAccount(repo, {}), "main"); // no plan: as before
  writePlan({ ...PLAN, background: ["alt", "work"] });
  // main isn't a background account, and alt's week is into the reserve
  assert.equal(crew.pickAccount(repo, {}), "work");
  cacheUsage({ work: figures(86) }); // over the 5-hour stop
  assert.throws(() => crew.pickAccount(repo, {}), /usage limit or held back by the usage plan/);
  // a week that resets within spendDownHours keeps only the spend-down reserve
  cacheUsage({ alt: figures(10, 80, 10) });
  assert.equal(crew.pickAccount(repo, {}), "alt");
  cacheUsage({ alt: figures(10, 95, 10) });
  assert.throws(() => crew.pickAccount(repo, {}), /usage limit/);
  // an account asked for outright isn't held back
  assert.equal(crew.pickAccount(repo, { requested: "main" }), "main");
});

test("crew tasks take the plan's model unless the lead names one, and never one the plan rules out", () =>
  withoutGitEnv(async () => {
    crewSetup();
    const crew = await import("../src/crew.js");
    const repo = crew.repoAt(makeRepo());
    assert.equal(crew.createTask(repo, { prompt: "a", account: "main" }).model, null); // no plan: the account's default
    writePlan(PLAN);
    assert.equal(crew.createTask(repo, { prompt: "b", account: "main" }).model, "sonnet");
    assert.equal(crew.createTask(repo, { prompt: "c", account: "main", model: "haiku" }).model, "haiku");
    assert.throws(() => crew.createTask(repo, { prompt: "d", account: "main", model: "fable" }), /usage plan rules out fable/);
    writePlan({ ...PLAN, models: { crew: "fable", never: ["fable"] } });
    assert.throws(() => crew.createTask(repo, { prompt: "e", account: "main" }), /usage plan rules out fable/);
  }));

test("goal with a usage plan leads on an account the plan lets background work use", () =>
  withoutGitEnv(async () => {
    crewSetup();
    const { profiles } = await load();
    profiles.add("alt");
    cacheUsage({ main: figures(10), alt: figures(10) });
    const dir = makeRepo();
    let out = launcher(["goal", "ship it"], {}, dir);
    assert.match(out.stdout, /main leads game/, out.stderr);
    writePlan(PLAN);
    out = launcher(["goal", "ship it"], {}, dir);
    assert.match(out.stdout, /alt leads game/, out.stderr);
  }));

test("after a limit wait, a usage plan keeps the task waiting until it lets an account in", async () => {
  crewSetup();
  const limitFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mc-limit-")), "limited.txt");
  fs.writeFileSync(limitFile, "main,alt");
  process.env.FAKE_LIMITED_FILE = limitFile;
  process.env.MULTI_CLAWD_LIMIT_WAIT_MS = "300";
  process.env.FAKE_LIMIT_RESET_AT = String(Math.ceil(Date.now() / 1000) + 2);
  try {
    const { profiles } = await load();
    const crew = await import("../src/crew.js");
    profiles.add("alt");
    cacheUsage({ main: figures(10), alt: figures(10, 95) }); // alt's week is into the reserve
    writePlan(PLAN);
    const repo = crew.repoAt(makeRepo());
    const task = crew.launch(crew.createTask(repo, { prompt: "night work", account: "alt" }));
    const deadline = Date.now() + 20000;
    while (!crew.getTask(repo, task.id).waitingUntil) {
      assert.ok(Date.now() < deadline, "task never started waiting");
      await new Promise((r) => setTimeout(r, 100));
    }
    fs.writeFileSync(limitFile, ""); // the limits lift, but the plan still holds alt back
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal(crew.getTask(repo, task.id).status, "running");
    cacheUsage({ alt: figures(10, 10) }); // the plan lets alt in
    const { tasks } = await crew.wait(repo, [task.id], { timeoutMs: 30000, pollMs: 200 });
    assert.equal(tasks[0].status, "done", tasks[0].error);
  } finally {
    delete process.env.FAKE_LIMITED_FILE;
    delete process.env.MULTI_CLAWD_LIMIT_WAIT_MS;
    delete process.env.FAKE_LIMIT_RESET_AT;
  }
});

test("usage plan lists accept labels; background needs figures; chats rank figureless accounts last", async () => {
  crewSetup();
  const { profiles } = await load();
  const { qualifies } = await import("../src/plan.js");
  const { pickChatAccount } = await import("../src/one.js");
  profiles.add("alt");
  const reg = await import("../src/registry.js");
  const data = reg.load();
  data.labels = { alt: "ben" };
  reg.save(data);
  assert.equal(qualifies("alt", figures(10), { background: ["ben"] }, { background: true }), true);
  assert.equal(qualifies("main", figures(10), { background: ["ben"] }, { background: true }), false);
  assert.equal(qualifies("alt", null, { background: ["alt"] }, { background: true }), false);
  const plan = { you: ["ben", "main"] };
  assert.equal(pickChatAccount(["main", "alt"], { main: figures(10) }, plan), "main"); // alt has no figures
  assert.equal(pickChatAccount(["main", "alt"], { main: figures(10), alt: figures(50) }, plan), "alt");
});

test("the plan's crew model skips agent types; --fallback-model respects models.never; goal --as needs a value", () =>
  withoutGitEnv(async () => {
    crewSetup();
    const crew = await import("../src/crew.js");
    const repo = crew.repoAt(makeRepo());
    writePlan(PLAN);
    assert.equal(crew.createTask(repo, { prompt: "a", account: "main", agentType: "reviewer" }).model, null);
    for (const args of [["--fallback-model", "fable"], ["--fallback-model=fable"]]) {
      const out = launcher(["claude", ...args, "hi"]);
      assert.match(out.stderr, /usage plan rules out fable/);
    }
    const out = launcher(["goal", "x", "--as"], {}, makeRepo());
    assert.match(out.stderr, /Which profile\?/);
  }));
