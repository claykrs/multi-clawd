// Find what drifted and, with --fix, repair what can be repaired safely.
import fs from "node:fs";
import path from "node:path";
import * as chat from "./chat.js";
import { codeDir, desktopDir, findDesktop, isWindows, mainCode } from "./paths.js";
import { codeAccount, mainAccount } from "./profiles.js";
import * as registry from "./registry.js";
import { addToPath, onPath, staleOneShims, staleShims, writeOneShims, writeShims } from "./shims.js";
import { makeShortcut, shortcutProblem } from "./windows.js";

export function doctor({ fix = false } = {}) {
  const reg = registry.load();
  const app = findDesktop();
  const problems = [];
  const fixed = [];
  const report = (profile, message, repair) => {
    const item = { profile, message, fixable: Boolean(repair) };
    problems.push(item);
    if (fix && repair) {
      try {
        repair();
        fixed.push(item);
      } catch (error) {
        item.message += ` (fix failed: ${error.message})`;
      }
    }
  };

  const names = Object.keys(reg.profiles);
  if (names.length && !onPath()) {
    report(null, "The multi-clawd commands folder isn't on your PATH", () => addToPath());
  }

  // the same account in two places is how "I'm on the wrong account" happens
  const seen = new Map();
  const main = mainAccount();
  if (main) seen.set(main.toLowerCase(), "your main Claude Code");

  for (const name of names) {
    const profile = reg.profiles[name];
    if (profile.code) {
      if (!fs.existsSync(codeDir(name))) {
        report(name, "Claude Code data folder is missing", () => fs.mkdirSync(codeDir(name), { recursive: true }));
      }
      const account = codeAccount(codeDir(name));
      if (!account.signedIn) {
        report(name, `Claude Code isn't signed in yet. Run: multi-clawd login ${name}`);
      } else if (account.email) {
        const key = account.email.toLowerCase();
        if (seen.has(key)) {
          report(name, `Claude Code is signed in as ${account.email}, the same account as ${seen.get(key)}`);
        } else {
          seen.set(key, `profile "${name}"`);
        }
        if (profile.email && profile.email.toLowerCase() !== key) {
          report(name, `Claude Code was ${profile.email} and is now ${account.email}`);
        }
        if (!profile.email) {
          profile.email = account.email; // remember it, so a later switch is noticed
          registry.save(reg);
        }
      }
    }
    if (profile.desktop) {
      if (!app) {
        report(name, "Claude Desktop is no longer installed");
      } else {
        if (!fs.existsSync(desktopDir(name))) {
          report(name, "Claude Desktop data folder is missing", () =>
            fs.mkdirSync(desktopDir(name), { recursive: true }),
          );
        }
        if (isWindows && !process.env.MULTI_CLAWD_NO_SHORTCUTS) {
          const problem = shortcutProblem(name, app);
          if (problem) report(name, problem, () => makeShortcut(name, profile, app));
        }
      }
    }
    const stale = staleShims(name, profile, app);
    if (stale.length) {
      report(name, `Terminal command${stale.length > 1 ? "s are" : " is"} missing or out of date`, () =>
        writeShims(name, profile, app),
      );
    }
  }
  // settings.json is meant to be one hard-linked file across your setup and the
  // profiles; an editor that saves by replacing the file quietly breaks the link
  const fileId = (file) => {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return st ? `${st.dev}:${st.ino}` : null;
  };
  const shared = path.join(mainCode().dir, "settings.json");
  const owners = [["main", shared], ...names.filter((n) => reg.profiles[n].code).map((n) => [n, path.join(codeDir(n), "settings.json")])];
  const groups = new Map();
  for (const [owner, file] of owners) {
    const id = fileId(file);
    if (id) groups.set(id, [...(groups.get(id) || []), owner]);
  }
  if ([...groups.values()].some((g) => g.length > 1)) {
    const keep = [...groups.values()].find((g) => g.includes("main")) || [...groups.values()].sort((a, b) => b.length - a.length)[0];
    for (const [owner, file] of owners) {
      if (keep.includes(owner) || !fileId(file)) continue;
      report(
        owner === "main" ? null : owner,
        `settings.json is no longer hard-linked to the shared one (${owner === "main" ? shared : file} is its own file now). Re-link it: delete that file, then run: ${isWindows ? `mklink /H "${file}" "${shared}"` : `ln "${shared}" "${file}"`}`,
      );
    }
  }
  if (staleOneShims().length) report(null, "The claude command (one Claude) or an account's named command is missing or out of date", () => writeOneShims());
  if (reg.one && !onPath({ first: true })) {
    report(null, "multi-clawd's commands folder isn't first in your PATH, so `claude` skips one Claude", () => addToPath({ first: true }));
  }
  for (const setup of chat.setups()) {
    const missing = chat.problems(setup);
    if (missing.length) {
      report(setup.lead === "main" ? null : setup.lead, `/multi-clawd in Claude Code needs setting up: ${missing.join(", ")}`, () => chat.install(setup));
    }
  }
  return { problems, fixed, desktop: app };
}
