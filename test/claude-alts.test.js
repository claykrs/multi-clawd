import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";

const isWindows = process.platform === "win32";
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// a fake machine: your normal Claude setup, a fake Claude Desktop, and a fake `claude`
let main, fakeBin;
beforeEach(() => {
  const root = tmp("claude-alts-");
  process.env.CLAUDE_ALTS_HOME = path.join(root, "alts");
  process.env.CLAUDE_ALTS_USER_HOME = path.join(root, "home");
  process.env.CLAUDE_ALTS_NO_PATH = "1";
  process.env.CLAUDE_ALTS_NO_SHORTCUTS = "1";
  main = path.join(root, "home", ".claude");
  process.env.CLAUDE_ALTS_MAIN_CODE_DIR = main;
  process.env.CLAUDE_ALTS_MAIN_CODE_JSON = path.join(root, "home", ".claude.json");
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
    process.env.CLAUDE_ALTS_MAIN_CODE_JSON,
    JSON.stringify({ oauthAccount: { emailAddress: "me@main.dev" }, mcpServers: { git: { command: "git-mcp" } } }),
  );
  const desktopData = path.join(root, "desktop-main");
  fs.mkdirSync(desktopData);
  fs.writeFileSync(path.join(desktopData, "claude_desktop_config.json"), '{"mcpServers":{}}');
  process.env.CLAUDE_ALTS_DESKTOP_EXE = path.join(root, "Claude.exe");
  process.env.CLAUDE_ALTS_DESKTOP_MAIN_DATA = desktopData;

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
  assert.equal(fs.readFileSync(path.join(dir, "settings.json"), "utf8"), '{"theme":"dark"}');
  assert.ok(fs.existsSync(path.join(dir, "skills", "mine", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(dir, ".credentials.json")));
  assert.ok(!fs.existsSync(path.join(dir, "projects")));
  const json = JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8"));
  assert.deepEqual(json, { mcpServers: { git: { command: "git-mcp" } } }); // no oauthAccount
  const plugins = fs.readFileSync(path.join(dir, "plugins", "installed_plugins.json"), "utf8");
  assert.match(plugins, new RegExp(JSON.stringify(dir).slice(1, -1).replace(/\\/g, "\\\\")));
  assert.ok(fs.existsSync(path.join(paths.desktopDir("work"), "claude_desktop_config.json")));
});

test("--fresh copies nothing", async () => {
  const { profiles, paths } = await load();
  const { profile } = profiles.add("clean", { copySetup: false });
  assert.deepEqual(profile.copied, []);
  assert.deepEqual(fs.readdirSync(paths.codeDir("clean")), []);
});

test("the claude-<name> command starts claude with the profile's config dir", async () => {
  const { profiles, paths } = await load();
  profiles.add("work");
  const env = { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` };
  const shim = path.join(paths.binDir(), isWindows ? "claude-work.cmd" : "claude-work");
  const out = isWindows
    ? execFileSync("cmd.exe", ["/d", "/c", shim, "--resume", "abc"], { env, encoding: "utf8" })
    : execFileSync(shim, ["--resume", "abc"], { env, encoding: "utf8" });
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
  assert.equal(doctor().problems.length, 0);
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
