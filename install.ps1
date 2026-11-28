# Installs multi-clawd on Windows:
#   irm https://raw.githubusercontent.com/claykrs/multi-clawd/main/install.ps1 | iex
#
# Needs Node.js 20 or newer. If it's missing, this offers to install it with
# winget (Windows' own package manager), then installs multi-clawd with npm
# and sets up /multi-clawd in Claude Code.
$ErrorActionPreference = 'Stop'

function Write-Step($text) { Write-Host "  $text" -ForegroundColor DarkGray }
function Get-NodeMajor {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { return 0 }
    $version = (& node --version) -replace '^v', ''
    return [int]($version.Split('.')[0])
}

Write-Host ''
Write-Host '  multi-clawd' -ForegroundColor DarkYellow -NoNewline
Write-Host ' installer'
Write-Host ''

if ((Get-NodeMajor) -lt 20) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Write-Host '  multi-clawd needs Node.js 20 or newer. Install it from https://nodejs.org, then run this again.' -ForegroundColor Yellow
        return
    }
    $answer = Read-Host '  multi-clawd needs Node.js 20 or newer. Install Node.js LTS with winget now? [Y/n]'
    if ($answer -and $answer -notmatch '^(y|yes)$') {
        Write-Host '  Nothing installed. Install Node.js from https://nodejs.org, then run this again.'
        return
    }
    Write-Step 'Installing Node.js LTS...'
    winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-package-agreements --accept-source-agreements
    # pick up the new PATH without opening a new terminal
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    if ((Get-NodeMajor) -lt 20) {
        Write-Host '  Node.js was installed, but this window cannot see it yet. Open a new terminal and run this again.' -ForegroundColor Yellow
        return
    }
}

Write-Step 'Installing multi-clawd...'
& npm install -g github:claykrs/multi-clawd --no-fund --no-audit --loglevel=error
if ($LASTEXITCODE -ne 0) { throw 'npm could not install multi-clawd.' }

Write-Step 'Setting up /multi-clawd in Claude Code...'
& multi-clawd doctor --fix | Out-Null

Write-Host ''
Write-Host '  Done.' -ForegroundColor Green
Write-Host '  In any Claude Code chat, run /multi-clawd (or say "use my team") to lead a crew of agents.'
Write-Host '  Add another Claude account with: ' -NoNewline
Write-Host 'multi-clawd add work' -ForegroundColor Cyan
Write-Host ''
