// Start-menu shortcuts with their own icons, for Claude Desktop profiles on Windows.
import fs from "node:fs";
import path from "node:path";
import { desktopDir, exists, iconDir, startMenuDir } from "./paths.js";
import { powershell } from "./powershell.js";

// Claude's own icon with a coloured badge and the profile's first letter.
const ICON_SCRIPT = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($env:CA_PNG)
$color = [System.Drawing.ColorTranslator]::FromHtml($env:CA_COLOR)
$sizes = @(256, 64, 48, 32, 24, 16)
$pngs = New-Object System.Collections.ArrayList
foreach ($s in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  $g.DrawImage($src, 0, 0, $s, $s)
  $d = [int][Math]::Round($s * 0.56)
  $x = $s - $d
  $brush = New-Object System.Drawing.SolidBrush $color
  $g.FillEllipse($brush, $x, $x, $d - 1, $d - 1)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ([float][Math]::Max(1, $s / 32))
  $g.DrawEllipse($pen, $x, $x, $d - 1, $d - 1)
  if ($s -ge 24) {
    $font = New-Object System.Drawing.Font 'Segoe UI', ([float]($d * 0.6)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $format = New-Object System.Drawing.StringFormat
    $format.Alignment = 'Center'
    $format.LineAlignment = 'Center'
    $rect = New-Object System.Drawing.RectangleF ([float]$x), ([float]($x + $d * 0.03)), ([float]$d), ([float]$d)
    $g.DrawString($env:CA_LETTER, $font, [System.Drawing.Brushes]::White, $rect, $format)
  }
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  [void]$pngs.Add($ms.ToArray())
  $bmp.Dispose()
}
$src.Dispose()
$fs = [System.IO.File]::Create($env:CA_ICO)
$w = New-Object System.IO.BinaryWriter $fs
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]
  $dim = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([UInt16]1); $w.Write([UInt16]32)
  $w.Write([UInt32]$pngs[$i].Length); $w.Write([UInt32]$offset)
  $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write([byte[]]$p) }
$w.Close()
'ok'
`;

const SHORTCUT_SCRIPT = `
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($env:CA_LNK)
$link.TargetPath = $env:CA_EXE
$link.Arguments = $env:CA_ARGS
$link.IconLocation = $env:CA_ICON
$link.Description = $env:CA_DESC
$link.WorkingDirectory = $env:USERPROFILE
$link.Save()
'ok'
`;

const READ_SHORTCUT_SCRIPT = `
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CA_LNK)
$link.TargetPath + '|' + $link.Arguments
`;

export const shortcutPath = (label) => path.join(startMenuDir(), `Claude ${label}.lnk`);
export const label = (name) => name.toUpperCase();
const args = (name) => `--user-data-dir="${desktopDir(name)}"`;

const STORE_ICON_SCRIPT = `
$pkg = Get-AppxPackage -Name Claude | Sort-Object Version | Select-Object -Last 1
if ($pkg) { Join-Path $pkg.InstallLocation 'assets\\Square44x44Logo.targetsize-256_altform-unplated.png' }
`;

function sourceIcon(desktop) {
  if (desktop?.iconPng) return desktop.iconPng;
  if (desktop?.kind !== "store") return null;
  const png = powershell(STORE_ICON_SCRIPT);
  return png && exists(png) ? png : null;
}

export function makeIcon(name, profile, desktop) {
  const png = sourceIcon(desktop);
  if (!png) return null;
  fs.mkdirSync(iconDir(), { recursive: true });
  const ico = path.join(iconDir(), `${name}.ico`);
  powershell(ICON_SCRIPT, {
    CA_PNG: png,
    CA_ICO: ico,
    CA_COLOR: profile.color,
    CA_LETTER: name[0].toUpperCase(),
  });
  return ico;
}

export function makeShortcut(name, profile, desktop) {
  fs.mkdirSync(startMenuDir(), { recursive: true });
  const ico = makeIcon(name, profile, desktop);
  const lnk = shortcutPath(label(name));
  powershell(SHORTCUT_SCRIPT, {
    CA_LNK: lnk,
    CA_EXE: desktop.exe,
    CA_ARGS: args(name),
    CA_ICON: `${ico || desktop.exe},0`,
    CA_DESC: `Claude Desktop, ${name} profile (multi-clawd)`,
  });
  return lnk;
}

// null when the shortcut is fine, otherwise what's wrong with it
export function shortcutProblem(name, desktop) {
  const lnk = shortcutPath(label(name));
  if (!fs.existsSync(lnk)) return "Start-menu shortcut is missing";
  const [target, argLine] = powershell(READ_SHORTCUT_SCRIPT, { CA_LNK: lnk }).split("|");
  if (argLine !== args(name)) return "Start-menu shortcut points at the wrong data folder";
  // the Store alias is a reparse point that WScript may resolve; accept either form
  if (desktop && target.toLowerCase() !== desktop.exe.toLowerCase() && !/claude/i.test(target)) {
    return "Start-menu shortcut points at the wrong program";
  }
  if (target && !exists(target)) return "Start-menu shortcut points at a Claude that no longer exists";
  if (sourceIcon(desktop) && !exists(path.join(iconDir(), `${name}.ico`))) return "Start-menu icon is missing";
  return null;
}

export function removeShortcut(name) {
  fs.rmSync(shortcutPath(label(name)), { force: true });
  fs.rmSync(path.join(iconDir(), `${name}.ico`), { force: true });
  try {
    if (fs.readdirSync(startMenuDir()).length === 0) fs.rmdirSync(startMenuDir());
  } catch {}
}
