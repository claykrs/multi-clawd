<p align="center">
  <img src="docs/banner.svg" alt="multi-clawd: your Claude Code chat leads a crew of agents, in parallel on your other Claude accounts" width="100%">
</p>

<p align="center">
  <a href="https://github.com/claykrs/multi-clawd/actions/workflows/ci.yml"><img src="https://github.com/claykrs/multi-clawd/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Windows-first-0078D4?logo=windows&logoColor=white" alt="Windows first">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-supported-555" alt="macOS and Linux supported">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="No dependencies">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
</p>

<p align="center">
  <b>Multi-Claude for Claude Code.</b> Type <b>/multi-clawd</b> in any Claude Code chat and it becomes a <b>lead</b>: it hands work to <b>agents</b> that run in parallel, reviews what they did and merges it. Add a second Claude account, and the agents run on that account's usage, so the work gets done faster without draining yours.
</p>

---

## Install

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/claykrs/multi-clawd/main/install.ps1 | iex
```

**macOS / Linux:**

```sh
curl -fsSL https://raw.githubusercontent.com/claykrs/multi-clawd/main/install.sh | sh
```

Already have Node.js 20 or newer? `npm install -g github:claykrs/multi-clawd` does the same. The Windows installer offers to install Node.js for you if it's missing.

**Only want the crew?** Install the Claude Code plugin from inside Claude Code; it needs Node.js but nothing else:

```
/plugin install multi-clawd --marketplace claykrs/multi-clawd
```

The plugin gives you `/multi-clawd` and the crew tools, with agents on your own account. Install the program as well to add more accounts.

## Use it

In any Claude Code chat inside a git repo (the terminal or the desktop app's Code tab), run:

```
/multi-clawd add tags and a Markdown export to this notes app, one agent each, with tests
```

or just say **"use my team"**. That chat is the lead for the rest of the conversation. It plans the work, starts agents for the parts that can run at the same time, waits for their reports, reviews their diffs, and merges what passes. The first time, Claude asks whether it may use the crew tools; choose to always allow them.

Here's a real run, unedited apart from trimming local folder paths. Both agents changed `cli.js`, so the second merge conflicted; the lead sent that agent back to rebase, then merged it. All 12 tests passed:

<p align="center"><img src="docs/chat.svg" alt="A real Claude Code chat: the lead starts two agents on haiku, waits, reviews, merges one, has the other rebase after a conflict, merges it, and reports that all 12 tests pass"></p>

Each agent is a full Claude Code session, the same as the agents Claude Code starts on its own:

- **Delegated like the Agent tool.** The lead gives each agent a short description, a prompt, and optionally an **agent type** (your own, from `~/.claude/agents` or the project's `.claude/agents`, like a reviewer or tester) and a **model** (a fast one for simple work, the strongest for hard work).
- **On another account first.** Agents run on your other Claude accounts, so the lead's usage lasts. With just one account, they share it.
- **Tested before it lands.** Agents run the project's tests and say what passed; the lead doesn't merge work whose tests didn't pass, and sends it back to fix instead.
- **Never in each other's way.** Every agent works in its own git worktree and branch (`crew/<id>`), started from the lead's branch. Agents can use their own subagents, but they can't start crews of their own.
- **Usage limits hand off.** When an agent's account runs out, its work so far is committed and its conversation moves to the next account with usage left, which carries on where it stopped. When every account is out, it waits for the reset time Claude Code states and carries on then.
- **Everyone knows the plan.** The lead keeps a short **handoff note** (the goal, decisions, what's next). Every agent gets it with its task, and a new chat, or another account after a limit, picks up where the last lead stopped. Agents keep running if you close the chat.
- **Ready to run.** Files git ignores but agents need, like `.env`, come along if the project lists them in `.worktreeinclude` (the same file Claude Code's own worktrees use).

You get a desktop notification when an agent finishes, so you can leave the crew working and come back when there's something to review (`MULTI_CLAWD_NOTIFY=0` turns them off). `multi-clawd crew` lists every task and how long it took, `multi-clawd watch <id>` follows one live, and `multi-clawd clean` removes finished agents' worktrees and branches.

<p align="center"><img src="docs/crew.svg" alt="multi-clawd crew: one task merged, one waiting for review, one running, and the lead's handoff note"></p>

For work you don't want to babysit, skip the chat:

```powershell
multi-clawd goal "add a shop with tests"
```

## Add a second account

```powershell
multi-clawd add work
```

<p align="center"><img src="docs/add.svg" alt="multi-clawd add work"></p>

`add` offers to sign the new account in right away: your browser opens, you sign in with the other account, and the crew starts using it. If the browser signs you in as an account you already use, it says so (`multi-clawd login work` tries again). Each account is a **profile**: its own sign-in, chats and settings for Claude Code and Claude Desktop, fully separate from your normal Claude, which is left exactly as it is.

- **Your setup comes along.** A profile starts with your settings, `CLAUDE.md`, skills, commands, agents, hooks, plugins and MCP servers, and picks up your changes each time it opens. Never your sign-in or chats. `--fresh` starts empty.
- **Open any account anywhere.** `claude-work` for Claude Code, `claude-work-desktop` for Claude Desktop, and on Windows a **Claude WORK** Start-menu entry with a coloured badge. Run `multi-clawd` on its own for a picker:

  <p align="center"><img src="docs/picker.svg" alt="The multi-clawd account picker"></p>

- **Hit a limit mid-chat?** `multi-clawd move work` copies the folder's latest chat into the `work` account and continues it there.
- **Know where you are.** Claude Code's status line shows which account you're on and how the crew is doing (unless you already have your own status line).

<p align="center"><img src="docs/list.svg" alt="multi-clawd list"></p>

## One Claude

`multi-clawd one on` makes `claude` itself start Claude Code on whichever account has the most usage left (lowest 5-hour %, then lowest weekly %, skipping accounts at their limit). When the session hits its usage limit, it ends and carries on in the same terminal on the other account (`--resume` of the same conversation), or counts down to the first reset when every account is out. Name accounts with `multi-clawd label main john` to get `claude-john`, which starts on that account. Inside a Claude Code session, `claude` stays on that session's account. `multi-clawd one off` puts plain `claude` back.

- **`/switch <name>`** in any chat started with `claude` or `claude-<name>`: the session ends and goes on, same conversation, as that account, in the same window.
- **Each account can look different.** An `account-settings.json` in an account's config folder (`~/.claude` for main) is applied on top of the shared settings when it starts, for example `{"theme": "custom:vivid-blue"}` so you can tell accounts apart at a glance.

## Usage plan

An optional `plan.json` in multi-clawd's folder (or the file `MULTI_CLAWD_PLAN` names) says how far each account's usage may go. Without one, everything works as above.

```json
{"reserve": 25, "fiveHourStop": 85, "spendDownReserve": 10, "spendDownHours": 24,
 "you": ["main", "alt"], "background": ["alt"],
 "models": {"chat": "opus", "crew": "sonnet", "never": ["fable"]}}
```

- **Your chats** (`claude`) start on an account under its 5-hour stop: the first one `you` lists, else the one with the most usage left. They may use the reserve. When every account is past the stop, they pick as without a plan. With no `--model`, they run on `models.chat`.
- **Background work** (crew agents and `goal`) only uses an account under its 5-hour stop, with more of the week left than `reserve` %, and listed in `background` (when that is set). When an account's week resets within `spendDownHours`, the reserve drops to `spendDownReserve`, so usage that would expire anyway gets used. Agents run on `models.crew` unless the lead names a model. Naming an account outright skips the plan.
- `you` and `background` take account names (`main`, `alt`, `sam`) or labels (`john`, `ben`, `kelly`). An account with no usage figures doesn't count for background work, and chats put it after accounts that have figures. Agent types keep their own model; `models.crew` applies only when the lead names neither a model nor an agent type. A task that waited out a usage limit keeps waiting (up to 12 hours) until the plan lets an account in.
- A model in `models.never` is refused everywhere, also as `--fallback-model`.

The figures come from the usage cache the hub and status line keep.

## `doctor` catches the mix-ups

`multi-clawd doctor` checks for shortcuts and commands pointing at an old Claude, the commands folder dropping off your `PATH`, `/multi-clawd` going missing, **a profile signed in to the same account as another** (the usual "why am I on the wrong account?"), and profiles not signed in yet. `--fix` repairs what it safely can.

<p align="center"><img src="docs/doctor.svg" alt="multi-clawd doctor"></p>

## All commands

| Command | |
|---|---|
| `/multi-clawd` (in a chat) | That chat leads a crew. Or say "use my team". |
| `multi-clawd goal "..."` | No chat: a lead works on the goal until it's done (`--as <account>`) |
| `multi-clawd crew` | Every task, how it's going, and the lead's handoff note |
| `multi-clawd watch <id>` | Follow one agent live |
| `multi-clawd clean` | Remove finished agents' worktrees and branches (`--all` for every one) |
| `multi-clawd add <name>` | New account profile, then sign it in (`--code-only`, `--desktop-only`, `--fresh`) |
| `multi-clawd login <name>` | Sign a profile in to Claude Code |
| `multi-clawd` | Pick an account and open Claude Code or Claude Desktop |
| `multi-clawd list` | Every account and who it's signed in as |
| `multi-clawd open <name>` | Claude Desktop as that account |
| `multi-clawd run <name> [args]` | Claude Code as that account (same as `claude-<name>`) |
| `multi-clawd one on\|off` | `claude` = Claude Code on the account with the most usage left, moving at a limit |
| `multi-clawd label <account> <name>` | call an account `<name>`, with a `claude-<name>` command |
| `multi-clawd move <name>` | Continue this folder's latest chat on another account (`--from <name>`) |
| `/switch <name>` (in a chat) | This chat goes on as that account, in the same window |
| `multi-clawd doctor [--fix]` | Find and repair what drifted |
| `multi-clawd remove <name>` | Delete a profile (`--keep-data` keeps its files) |
| `multi-clawd uninstall` | Remove every command, shortcut and `/multi-clawd` (`--delete-data` too) |

<details>
<summary><b>How it works</b></summary>

<br>

It doesn't patch or hack anything.

- **The crew** is a small MCP server (`multi-clawd mcp`) plus a `/multi-clawd` skill, set up in each of your Claude Code configs. Each agent is `claude -p` run by a detached supervisor in its own worktree, with `--agent` and `--model` when the lead picks them. Tasks live in the repo's `.git/multi-clawd` folder.
- **Profiles** are separate data folders. Claude Code gets `CLAUDE_CONFIG_DIR`; Claude Desktop, an Electron app, gets Electron's `--user-data-dir`. On Windows it's started through the Store app's `claude-desktop.exe` alias, which keeps working across updates.

Profiles live in `%LOCALAPPDATA%\multi-clawd` (Windows), `~/Library/Application Support/multi-clawd` (macOS) or `~/.local/share/multi-clawd` (Linux).

</details>

<details>
<summary><b>Good to know</b></summary>

<br>

- This is an unofficial community tool. `--user-data-dir` is a standard Electron flag, and `CLAUDE_CONFIG_DIR` is a stable but undocumented Claude Code variable. If Claude changes how either works, multi-clawd will need an update.
- On Windows, every Claude Desktop window shares one taskbar button. The windows themselves are separate accounts.
- Claude Desktop isn't available on Linux, so Linux profiles are Claude Code only.
- Set `NO_COLOR=1` for plain output.

</details>

## Development

```sh
npm test                      # runs against a stand-in Claude; no accounts needed
node scripts/render-docs.mjs  # redraws the terminal pictures in docs/ from real output
node scripts/render-chat.mjs run.jsonl   # draws docs/chat.svg and the banner from a real run's transcript
python scripts/icon.py        # draws docs/icon.svg
```

<p align="center"><img src="docs/icon.svg" alt="" width="40"><br><sub>MIT · not affiliated with Anthropic</sub></p>
