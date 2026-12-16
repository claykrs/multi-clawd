// profiles.json: the list of profiles and what each one has.
import fs from "node:fs";
import path from "node:path";
import { readShared, writeAtomic } from "./files.js";
import { appHome } from "./paths.js";

const file = () => path.join(appHome(), "profiles.json");

// No file yet means no profiles. Any other trouble reading it is an error:
// treating it as empty, then saving, would forget every profile.
export function load() {
  let text;
  try {
    text = readShared(file());
  } catch (error) {
    if (error.code === "ENOENT") return { profiles: {} };
    throw error;
  }
  const data = JSON.parse(text);
  return { ...data, profiles: data.profiles || {} };
}

export function save(registry) {
  fs.mkdirSync(appHome(), { recursive: true });
  writeAtomic(file(), JSON.stringify(registry, null, 2) + "\n");
}

export const RESERVED = new Set(["main", "default", "claude", "alts", "desktop", "code"]);

export function checkName(name) {
  if (!name) throw new Error("Give the profile a name, for example: multi-clawd add work");
  if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(name)) {
    throw new Error(`"${name}" isn't a valid name. Use lowercase letters, digits and dashes (up to 24).`);
  }
  if (RESERVED.has(name)) throw new Error(`"${name}" is reserved. Pick another name.`);
}

// Badge colours for profile icons, in the order profiles are added.
const COLORS = ["#2563eb", "#16a34a", "#db2777", "#ea580c", "#7c3aed", "#0891b2", "#ca8a04", "#dc2626"];

export function nextColor(registry) {
  const used = new Set(Object.values(registry.profiles).map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[Object.keys(registry.profiles).length % COLORS.length];
}
