// The usage plan: an optional JSON file that says how far each account's usage
// may go. Your own chats may use it all; background work (crew tasks, `goal`)
// keeps a reserve. No file (or a broken one) means no plan.
//   { "reserve": 25, "fiveHourStop": 85, "spendDownReserve": 10, "spendDownHours": 24,
//     "you": ["main", "alt"], "background": ["alt"],
//     "models": { "chat": "opus", "crew": "sonnet", "never": ["fable"] } }
import fs from "node:fs";
import path from "node:path";
import { appHome } from "./paths.js";
import * as registry from "./registry.js";

export const planFile = () => process.env.MULTI_CLAWD_PLAN || path.join(appHome(), "plan.json");

export function readPlan() {
  try {
    const plan = JSON.parse(fs.readFileSync(planFile(), "utf8").replace(/^\uFEFF/, ""));
    return plan && typeof plan === "object" && !Array.isArray(plan) ? plan : null;
  } catch {
    return null;
  }
}

// "john" or "alt" -> the account's name, or null
export function accountNamed(text) {
  if (!text) return null;
  const reg = registry.load();
  const byLabel = Object.entries(reg.labels || {}).find(([, label]) => label === text);
  if (byLabel) return byLabel[0];
  if (text === "main" || reg.profiles[text]?.code) return text;
  return null;
}

// a plan's account list (names or labels) as account names
export const planAccounts = (value) => list(value).map((e) => accountNamed(e) || e);

// Each account's usage figures, as the hub, the status line and `claude` cache them.
export const usageFile = (name) => path.join(appHome(), "cache", `usage-${name}.json`);
export function cachedUsage(name) {
  try {
    return JSON.parse(fs.readFileSync(usageFile(name), "utf8"));
  } catch {
    return null;
  }
}

// A window's used %, or 0 once it has reset.
export function used(window, now = Date.now()) {
  if (!window || typeof window.used_percentage !== "number") return null;
  if (window.resets_at && window.resets_at * 1000 <= now) return 0;
  return window.used_percentage;
}

const num = (value, fallback) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const list = (value) => (Array.isArray(value) ? value : []);

// Whether an account's usage is within the plan. Chats: 5-hour % under the stop
// and the week not used up. Background also keeps the reserve of the week (a
// smaller one when the week resets soon, so it isn't wasted), and only on the
// accounts the plan names for it. Missing figures count as unused for chats; for
// background work an account with none doesn't qualify.
export function qualifies(name, usage, plan, { background = false, now = Date.now() } = {}) {
  const five = used(usage?.five_hour, now) ?? 0;
  const week = used(usage?.seven_day, now) ?? 0;
  if (five >= num(plan.fiveHourStop, 100) || week >= 100) return false;
  if (!background) return true;
  if (!usage) return false;
  const only = planAccounts(plan.background);
  if (only.length && !only.includes(name)) return false;
  let reserve = num(plan.reserve, 0);
  const resets = usage?.seven_day?.resets_at;
  if (resets && resets * 1000 - now <= num(plan.spendDownHours, 24) * 3600 * 1000) reserve = num(plan.spendDownReserve, reserve);
  return week < 100 - reserve;
}

// false for a model the plan lists under models.never ("fable" also covers "claude-fable-...")
export function allowedModel(model, plan) {
  const m = String(model).toLowerCase();
  return !list(plan?.models?.never).some((n) => m.includes(String(n).toLowerCase()));
}
