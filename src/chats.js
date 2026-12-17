import crypto from "node:crypto";
// Moving a chat to another account: Claude Code keeps each chat as a file in
// <config>/projects/<folder>/<session>.jsonl. Copying it (and its folder of
// subagent logs and tool output) into another account lets that account
// continue the chat with --resume, after a usage limit, say.
import fs from "node:fs";
import path from "node:path";
import { codeDir, mainCode, samePlace } from "./paths.js";

// Claude Code names a project's folder after its path, every character that
// isn't a letter or digit turned into "-".
export const projectKey = (dir) => path.resolve(dir).replace(/[^A-Za-z0-9]/g, "-");

export const configDir = (account) => (!account || account === "main" ? mainCode().dir : codeDir(account));

// The newest chat this account had in `dir`, or null.
export function latestChat(account, dir) {
  const folder = path.join(configDir(account), "projects", projectKey(dir));
  let newest = null;
  let files = [];
  try {
    files = fs.readdirSync(folder).filter((f) => f.endsWith(".jsonl"));
  } catch {}
  for (const file of files) {
    const mtime = fs.statSync(path.join(folder, file)).mtimeMs;
    if (!newest || mtime > newest.mtime) newest = { id: file.slice(0, -6), file: path.join(folder, file), mtime };
  }
  return newest;
}

const chatFile = (account, dir, id) => path.join(configDir(account), "projects", projectKey(dir), `${id}.jsonl`);

// The Claude account an account's login is (oauthAccount.accountUuid in its .claude.json), or null.
export function accountUuid(account) {
  const file = !account || account === "main" ? mainCode().json : path.join(codeDir(account), ".claude.json");
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).oauthAccount?.accountUuid || null;
  } catch {
    return null;
  }
}

// Claude Code writes a {"type":"session-owner","accountUuid":...} line into a chat for the login that
// holds it, and when another login resumes it, shows "This session belongs to another account" and
// waits for a choice. The chat's latest mark, or null.
export function chatMark(file) {
  let mark = null;
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {}
  for (const line of text.split("\n")) {
    if (!line.includes('"session-owner"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === "session-owner" && entry.accountUuid) mark = entry.accountUuid;
    } catch {}
  }
  return mark;
}

// The account (of `accounts`) whose login chat `id` in `dir` is marked with, or null.
export function chatOwner({ dir, id, accounts }) {
  const file = accounts.map((a) => chatFile(a, dir, id)).find((f) => fs.existsSync(f));
  const mark = file && chatMark(file);
  return (mark && accounts.find((a) => accountUuid(a) === mark)) || null;
}

// The id `account` can --resume chat `id` under without that screen: the same id when the chat is
// unmarked or marked with this account's login (copied over if it's only on another account), else
// a fork on this account, which carries no mark. Unknown chats are left to Claude Code.
export function claimChat({ account, dir, id, accounts = [] }) {
  const from = [account, ...accounts.filter((a) => a !== account)].find((a) => fs.existsSync(chatFile(a, dir, id)));
  if (!from) return id;
  const mark = chatMark(chatFile(from, dir, id));
  if (mark && mark !== accountUuid(account)) return moveChat({ from, to: account, dir, id, fork: true });
  return from === account ? id : moveChat({ from, to: account, dir, id });
}

// Copy chat `id` (and its folder of extras) from folder `from`'s chats to folder `to`'s, on the same
// account and under the same id: Claude Code looks a chat up by the folder it runs in. A copy already
// there that is as new or newer (the chat went on there) is kept. False if nothing was copied.
export function copyChat({ account, from, to, id }) {
  const file = chatFile(account, from, id);
  if (!fs.existsSync(file)) return false;
  const there = chatFile(account, to, id);
  if (fs.existsSync(there) && fs.statSync(there).mtimeMs >= fs.statSync(file).mtimeMs) return false;
  const target = path.dirname(there);
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(file, path.join(target, `${id}.jsonl`));
  if (fs.existsSync(file.slice(0, -6))) fs.cpSync(file.slice(0, -6), path.join(target, id), { recursive: true });
  return true;
}

// Copy the chat into `to`. Returns its session id, for `claude --resume`.
// A fork may stay on the same account (a copy without the mark).
export function moveChat({ from, to, dir, id, fork = false }) {
  if (!fork && (from || "main") === (to || "main")) throw new Error("That chat is already on that account.");
  const chat = id ? { id, file: path.join(configDir(from), "projects", projectKey(dir), `${id}.jsonl`) } : latestChat(from, dir);
  if (!chat || !fs.existsSync(chat.file)) {
    throw new Error(`${from || "main"} has no chat in ${dir}. Run it from the folder the chat was in.`);
  }
  const target = path.join(configDir(to), "projects", projectKey(dir));
  if (!fork) {
    // both accounts share one projects folder (a junction): the chat is already there
    if (samePlace(target, path.dirname(chat.file))) return chat.id;
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(chat.file, path.join(target, `${chat.id}.jsonl`));
    const extras = chat.file.slice(0, -6);
    if (fs.existsSync(extras)) fs.cpSync(extras, path.join(target, chat.id), { recursive: true });
    return chat.id;
  }
  // fork (an interactive session moving): Claude Code marks a chat with the account it started on
  // and asks before another account continues it. So the other account gets its own copy under a
  // new id, word for word, minus that mark (and the remote-control link that names the owner too): nothing is lost or summarized, and it resumes without asking.
  const fresh = crypto.randomUUID();
  fs.mkdirSync(target, { recursive: true });
  const lines = fs.readFileSync(chat.file, "utf8").split("\n").filter((line) => !/"type":"(session-owner|bridge-session)"/.test(line));
  fs.writeFileSync(path.join(target, `${fresh}.jsonl`), lines.join("\n").split(chat.id).join(fresh));
  const extras = chat.file.slice(0, -6);
  if (fs.existsSync(extras)) fs.cpSync(extras, path.join(target, fresh), { recursive: true });
  return fresh;
}
