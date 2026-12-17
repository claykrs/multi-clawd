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

// Copy the chat into `to`. Returns its session id, for `claude --resume`.
export function moveChat({ from, to, dir, id, fork = false }) {
  if ((from || "main") === (to || "main")) throw new Error("That chat is already on that account.");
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
