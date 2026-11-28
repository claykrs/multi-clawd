// Find what drifted and, with --fix, repair what can be repaired safely.
import fs from "node:fs";
import { codeDir, desktopDir, findDesktop, isWindows } from "./paths.js";
import { codeAccount, mainAccount } from "./profiles.js";
import * as registry from "./registry.js";
import { addToPath, onPath, staleShims, writeShims } from "./shims.js";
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
    report(null, "The claude-alts commands folder isn't on your PATH", () => addToPath());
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
        report(name, `Claude Code isn't signed in yet. Run claude-${name}, then /login`);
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
        if (isWindows && !process.env.CLAUDE_ALTS_NO_SHORTCUTS) {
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
  return { problems, fixed, desktop: app };
}
