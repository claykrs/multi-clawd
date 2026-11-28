<p align="center">
  <img src="docs/banner.svg" alt="claude-alts: several Claude accounts, side by side" width="100%">
</p>

<p align="center">
  <a href="https://github.com/claykrs/claude-alts/actions/workflows/ci.yml"><img src="https://github.com/claykrs/claude-alts/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Windows-first-0078D4?logo=windows&logoColor=white" alt="Windows first">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-supported-555" alt="macOS and Linux supported">
  <img src="https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white" alt="Node 20 or newer">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="No dependencies">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
</p>

<p align="center">
  Personal, work, a second Pro plan: give each Claude account its own <b>Claude Desktop</b> and <b>Claude Code</b>,<br>
  and run them at the same time. No more signing out of one to use another.
</p>

---

## Quick start

```powershell
npm install -g github:claykrs/claude-alts
claude-alts add work
```

<p align="center"><img src="docs/add.svg" alt="claude-alts add work"></p>

Sign in once in each app, and that's it. Your normal Claude is left exactly as it is.

## Pick an account, open it

Run `claude-alts` on its own for a picker. Choose with the arrow keys, then press **Enter** for Claude Code in this terminal, or **D** for Claude Desktop.

<p align="center"><img src="docs/picker.svg" alt="The claude-alts account picker"></p>

Or skip the picker. Every profile gets its own commands, and on Windows its own Start-menu entry:

| | Claude Code | Claude Desktop |
|---|---|---|
| **Terminal** | `claude-work` (takes every `claude` argument) | `claude-work-desktop` |
| **Start menu** | | **Claude WORK**, with Claude's icon and a coloured **W** badge. Right-click to pin it. |

The commands work in PowerShell, cmd and Git Bash on Windows, and in zsh and bash on macOS and Linux.

## What each profile gets

- 🔐 **Its own sign-in, chats and settings** in Claude Desktop and Claude Code, fully separate from every other account.
- 🧰 **A copy of your setup** to start from: settings, `CLAUDE.md`, skills, commands, agents, hooks, plugins and MCP servers, plus Claude Desktop's MCP servers. It never copies your sign-in, chats or history. Use `--fresh` to start empty.
- 🔄 **`sync` when your setup changes.** Added a skill or an MCP server to your normal Claude? `claude-alts sync work` copies them over again and keeps the profile signed in.
- 🩺 **`doctor` when something drifts.** It's covered below.

## See every account at once

<p align="center"><img src="docs/list.svg" alt="claude-alts list"></p>

## One account leads, the others are its agents

Start a lead in your project, and it can hand pieces of the work to your other accounts. They work in parallel, each on its own copy of the project and its own usage limit, while the lead reviews and merges their work.

```powershell
cd my-game
claude-alts lead                       # chat with the lead, like normal Claude Code
claude-alts lead --as work             # let another account lead
claude-alts lead --goal "add a shop with tests"   # no chat: it works until the goal is done
```

The lead gets a set of crew tools and instructions for using them well:

| Lead's tool | |
|---|---|
| `delegate` | Hand a task to an agent: the least busy account, or one you name. With `visible`, the agent opens in its own terminal tab so you can watch it. |
| `wait` | Wait for one or all tasks, then read their reports |
| `review` | The agent's report, commits and full diff |
| `reply` | Send fixes back. The agent continues in the same conversation and worktree. |
| `merge` / `discard` | Land the work (it stops on conflicts and changes nothing), or throw it away |
| `show` / `log` / `stop` / `tasks` / `accounts` | Watch, peek, stop, list |

- **Agents can't collide.** Every task gets its own git worktree and branch (`crew/<id>`), started from the lead's branch.
- **The lead merges on its own,** but only after reviewing the diff and running the tests. It sends work back with `reply` when something's wrong.
- **Usage limits hand off.** When an agent's account runs out, its work so far is committed and the task carries on with the next account that still has usage. Later tasks skip that account for a few hours.
- **Tasks outlive the lead.** Each agent runs under its own small supervisor, so closing the lead's chat doesn't stop them. `claude-alts crew` lists every task, and `claude-alts watch <id>` follows one live.

## Several accounts on one project

Two Claude Code sessions in the same folder edit the same files and undo each other's work. claude-alts gives each account its own **git worktree**: a second copy of the project on its own branch, sharing the same history. They can work at the same time, and each one uses its own account's usage limit.

```powershell
cd my-game
claude-alts team work alt      # a worktree each, opened in new terminal tabs
```

- **`team`** makes `../my-game.work` on branch `alts/work`, and the same for `alt`, starting from the branch you're on. Then it opens each one in its own Windows Terminal tab (a Terminal window on macOS) with that account already running. Leave out the names to bring in every account.
- **`status`** shows what each account has done so far, and which ones are working right now:

  <p align="center"><img src="docs/status.svg" alt="claude-alts status"></p>

- **`merge alt`** brings `alt`'s commits into your branch. If its changes clash with yours, it stops and lists the files, and nothing is changed. It won't merge work that `alt` hasn't committed yet. Add `--remove` to delete the worktree and branch afterwards.
- **A warning when two accounts collide.** Open a second account in a folder another one is already working in, from `claude-<name>`, the picker or `claude-alts run`, and claude-alts stops to ask. It offers to move the new one into its own worktree, or to share the folder anyway.

Your project's `CLAUDE.md` is in every worktree, so all the accounts follow the same instructions.

## `doctor` catches the mix-ups

Claude updates itself and installs move around, so `claude-alts doctor` checks for:

- shortcuts and commands that are missing or point at an old Claude
- the commands folder dropping off your `PATH`
- **a profile signed in to the same account as your main Claude or another profile** (the usual "why am I on the wrong account?")
- a profile that's now signed in to a different account than before
- profiles that aren't signed in yet

`claude-alts doctor --fix` repairs everything it safely can.

<p align="center"><img src="docs/doctor.svg" alt="claude-alts doctor"></p>

## All commands

| Command | |
|---|---|
| `claude-alts` | Pick an account and open Claude Code or Claude Desktop |
| `claude-alts add <name>` | New profile. Options: `--code-only`, `--desktop-only`, `--fresh` |
| `claude-alts list` | Every profile and which account it's signed in as |
| `claude-alts open <name>` | Start Claude Desktop as that profile |
| `claude-alts run <name> [args]` | Start Claude Code as that profile |
| `claude-alts sync <name>` | Copy your current setup into the profile again |
| `claude-alts team [names]` | Give each account its own worktree of this repo and open it (`--no-open` to just make them) |
| `claude-alts status` | What each account has done in this repo |
| `claude-alts merge <name>` | Bring an account's work into your branch (`--remove` to clean up after) |
| `claude-alts lead` | Chat with a lead that hands tasks to your other accounts (`--as <name>`, `--goal "..."`) |
| `claude-alts crew` | Every task the lead has handed out, and how it's going |
| `claude-alts watch <id>` | Follow one agent's work live |
| `claude-alts doctor [--fix]` | Find and repair what drifted |
| `claude-alts remove <name>` | Delete a profile (`--keep-data` keeps its files) |
| `claude-alts uninstall` | Remove every command and shortcut (`--delete-data` too) |

<details>
<summary><b>How it works</b></summary>

<br>

It doesn't patch or hack anything. Each profile is just a separate data folder:

- **Claude Desktop** is an Electron app, so it gets Electron's standard `--user-data-dir` flag pointing at the profile's folder. On Windows it's started through the Store app's `claude-desktop.exe` alias, which keeps working across Claude updates. The older per-user installer is supported too.
- **Claude Code** gets `CLAUDE_CONFIG_DIR` pointing at the profile's folder.

Profiles live in `%LOCALAPPDATA%\claude-alts` (Windows), `~/Library/Application Support/claude-alts` (macOS) or `~/.local/share/claude-alts` (Linux). The commands live in its `bin` folder, which `add` puts on your user `PATH`.

</details>

<details>
<summary><b>Good to know</b></summary>

<br>

- This is an unofficial community tool. `--user-data-dir` is a standard Electron flag, and `CLAUDE_CONFIG_DIR` is a stable but undocumented Claude Code variable. If Claude changes how either works, claude-alts will need an update.
- On Windows, every Claude Desktop window shares one taskbar button, because Windows groups windows by the app they came from. The windows themselves are separate accounts.
- Claude Desktop isn't available on Linux, so Linux profiles are Claude Code only.
- On macOS, Claude Code keeps sign-ins in the Keychain. `list` and `doctor` read the account from the profile's `.claude.json`.
- Set `NO_COLOR=1` for plain output.

</details>

## Development

```sh
npm test                      # runs against a fake Claude install; no accounts needed
node scripts/render-docs.mjs  # redraws the terminal pictures in docs/ from real output
```

<p align="center"><sub>MIT · not affiliated with Anthropic</sub></p>
