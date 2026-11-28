#!/bin/sh
# Installs multi-clawd on macOS and Linux:
#   curl -fsSL https://raw.githubusercontent.com/claykrs/multi-clawd/main/install.sh | sh
#
# Needs Node.js 20 or newer (https://nodejs.org). Installs multi-clawd with npm
# and sets up /multi-clawd in Claude Code.
set -e

major=0
if command -v node >/dev/null 2>&1; then
  major=$(node --version | sed 's/^v//; s/\..*//')
fi
if [ "$major" -lt 20 ]; then
  echo "multi-clawd needs Node.js 20 or newer. Install it from https://nodejs.org (or: brew install node), then run this again."
  exit 1
fi

echo "Installing multi-clawd..."
npm install -g github:claykrs/multi-clawd --no-fund --no-audit --loglevel=error
multi-clawd doctor --fix >/dev/null || true

echo
echo "Done. In any Claude Code chat, run /multi-clawd (or say \"use my team\") to lead a crew of agents."
echo "Add another Claude account with: multi-clawd add work"
