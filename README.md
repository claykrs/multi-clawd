# claude-alts

Run several Claude accounts side by side: personal, work, a second Pro plan. Each gets its own **Claude Desktop** and **Claude Code**, so you never sign out of one to use another.

Built for **Windows** first, where there was no tool for this. It also works on macOS and Linux.

```powershell
npm install -g github:claykrs/claude-alts
claude-alts add work
```

```
Created profile "work".
Copied from your normal setup: settings.json, skills, plugins, MCP servers, claude_desktop_config.json.

  Claude Code:     claude-work            (then /login once)
  Claude Desktop:  claude-work-desktop or Start menu > "Claude WORK"    (sign in once)
```

Sign in once in each, and that's it. Your normal Claude stays as it is.

## What a profile gets

- **Its own sign-in, chats, settings, MCP servers, skills and plugins**, in both apps.
- **A Start-menu shortcut** (Windows) with Claude's icon and a coloured letter badge, so you can tell `Claude WORK` from `Claude` at a glance. Right-click it to pin it to the taskbar or Start.
- **Terminal commands** that work in PowerShell, cmd and Git Bash (and zsh, bash on macOS and Linux):
  - `claude-work` starts Claude Code as that account. It takes every normal `claude` argument.
  - `claude-work-desktop` opens Claude Desktop as that account.
- **A copy of your setup** to start from: Claude Code's `settings.json`, `CLAUDE.md`, skills, commands, agents, hooks, plugins and user MCP servers, and Claude Desktop's `claude_desktop_config.json`. It never copies your sign-in, chats or history. Use `--fresh` to start empty.

## Commands

| | |
|---|---|
| `claude-alts add <name>` | New profile. `--code-only`, `--desktop-only`, `--fresh` |
| `claude-alts list` | Every profile and which account it's signed in as |
| `claude-alts open <name>` | Start Claude Desktop as that profile |
| `claude-alts run <name> [args]` | Start Claude Code as that profile |
| `claude-alts doctor [--fix]` | Find and repair what drifted |
| `claude-alts remove <name>` | Delete a profile (`--keep-data` keeps its files) |
| `claude-alts uninstall` | Remove all commands and shortcuts (`--delete-data` too) |

## `doctor`

Claude updates itself and installs move around, so `claude-alts doctor` checks:

- shortcuts and commands that are missing or point at an old Claude (`--fix` rebuilds them)
- the commands folder dropping off your `PATH` (`--fix` adds it back)
- **a profile signed in to the same account as your main Claude or another profile**, the usual "why am I on the wrong account" mix-up
- a profile that is now signed in to a different account than before
- profiles that aren't signed in yet

## How it works

There's no hack involved. Each profile is a separate data folder:

- **Claude Desktop** is an Electron app, and it runs with Electron's `--user-data-dir` flag pointing at the profile's folder. On Windows it's started through the Store app's `claude-desktop.exe` alias, which keeps working across Claude updates. The older per-user installer is supported too.
- **Claude Code** gets `CLAUDE_CONFIG_DIR` pointing at the profile's folder.

Profiles live in `%LOCALAPPDATA%\claude-alts` (Windows), `~/Library/Application Support/claude-alts` (macOS) or `~/.local/share/claude-alts` (Linux). The commands live in its `bin` folder, which `add` puts on your user `PATH`.

## Good to know

- This is an unofficial community tool. `--user-data-dir` is a standard Electron flag, and `CLAUDE_CONFIG_DIR` is a stable but undocumented Claude Code variable. If Claude changes how either works, this tool will need an update.
- On Windows, every Claude Desktop window shares one taskbar button, because Windows groups them by the app they came from. The windows themselves are separate accounts.
- Claude Desktop isn't available on Linux, so Linux profiles are Claude Code only.
- On macOS, Claude Code keeps sign-ins in the Keychain. `list` and `doctor` read the account from the profile's `.claude.json`.

## Development

```sh
npm test   # runs against a fake Claude install; no accounts needed
```

MIT
