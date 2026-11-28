// Run a PowerShell script on Windows. Values go in through environment
// variables and the script through -EncodedCommand, so nothing needs quoting.
import { spawnSync } from "node:child_process";

export function powershell(script, env = {}) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { env: { ...process.env, ...env }, encoding: "utf8", windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`PowerShell failed: ${(result.stderr || result.stdout || "").trim().slice(0, 500)}`);
  }
  return (result.stdout || "").trim();
}
