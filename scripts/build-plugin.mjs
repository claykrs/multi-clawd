// Writes the Claude Code plugin's skill (plugin/skills/multi-clawd/SKILL.md)
// from the same text the program installs, with the plugin's tool names, and
// keeps the plugin's version in step with package.json.
//   node scripts/build-plugin.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_PREFIX, skillText } from "../src/chat.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = path.join(root, "plugin", "skills", "multi-clawd", "SKILL.md");
fs.mkdirSync(path.dirname(skill), { recursive: true });
fs.writeFileSync(skill, skillText({ prefix: PLUGIN_PREFIX, plugin: true }));
const manifest = path.join(root, ".claude-plugin", "plugin.json");
const plugin = JSON.parse(fs.readFileSync(manifest, "utf8"));
plugin.version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
fs.writeFileSync(manifest, JSON.stringify(plugin, null, 2) + "\n");
console.log("wrote plugin/skills/multi-clawd/SKILL.md");
