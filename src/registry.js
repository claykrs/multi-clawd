// profiles.json: the list of profiles and what each one has.
import fs from "node:fs";
import path from "node:path";
import { altsHome } from "./paths.js";

const file = () => path.join(altsHome(), "profiles.json");

export function load() {
  try {
    const data = JSON.parse(fs.readFileSync(file(), "utf8"));
    return { profiles: data.profiles || {} };
  } catch {
    return { profiles: {} };
  }
}

export function save(registry) {
  fs.mkdirSync(altsHome(), { recursive: true });
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2) + "\n");
  fs.renameSync(tmp, file());
}

export const RESERVED = new Set(["main", "default", "claude", "alts", "desktop", "code"]);

export function checkName(name) {
  if (!name) throw new Error("Give the profile a name, for example: claude-alts add work");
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
