// Moving from the old name, claude-alts, to multi-clawd.
//
// The first run after updating moves the data folder (profiles, sign-ins,
// chats), takes the old commands folder off PATH, removes the old Start-menu
// folder, and rebuilds every command and shortcut for the new place.
import fs from "node:fs";
import path from "node:path";
import { doctor } from "./doctor.js";
import { appHome, exists, isWindows, startMenuDir } from "./paths.js";
import { removeFromPath } from "./shims.js";

export function migrateFromClaudeAlts() {
  if (process.env.MULTI_CLAWD_HOME) return null; // a custom home is never moved
  const now = appHome();
  const old = path.join(path.dirname(now), "claude-alts");
  if (!exists(old) || exists(now)) return null;
  try {
    fs.renameSync(old, now);
  } catch (error) {
    throw new Error(
      `multi-clawd needs to move your profiles from ${old} to ${now}, but couldn't (${error.code || error.message}). ` +
        "Close any Claude windows opened through a profile, then run the command again.",
    );
  }
  try {
    removeFromPath(path.join(old, "bin"), "claude-alts");
  } catch {}
  if (isWindows) fs.rmSync(path.join(path.dirname(startMenuDir()), "Claude Alts"), { recursive: true, force: true });
  const { fixed } = doctor({ fix: true });
  return { old, now, fixed: fixed.length };
}
