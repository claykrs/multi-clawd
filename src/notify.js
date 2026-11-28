// A desktop notification when an agent finishes, so you can leave a crew
// working and come back when there's something to review. Never throws:
// a notification that can't be shown is just skipped.
// Turn off with MULTI_CLAWD_NOTIFY=0.
import { spawnSync } from "node:child_process";
import { isMac, isWindows } from "./paths.js";
import { powershell } from "./powershell.js";

// Windows shows toasts only for a registered app; PowerShell's own ID is.
const WINDOWS = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$template = '<toast><visual><binding template="ToastGeneric"><text></text><text></text></binding></visual></toast>'
$xml.LoadXml($template)
$texts = $xml.GetElementsByTagName('text')
$texts.Item(0).AppendChild($xml.CreateTextNode($env:MC_TITLE)) | Out-Null
$texts.Item(1).AppendChild($xml.CreateTextNode($env:MC_BODY)) | Out-Null
$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;

export function notify(title, body) {
  if (process.env.MULTI_CLAWD_NOTIFY === "0") return false;
  try {
    if (isWindows) {
      powershell(WINDOWS, { MC_TITLE: title, MC_BODY: body });
    } else if (isMac) {
      const q = (s) => JSON.stringify(String(s));
      spawnSync("osascript", ["-e", `display notification ${q(body)} with title ${q(title)}`], { stdio: "ignore" });
    } else {
      spawnSync("notify-send", [title, body], { stdio: "ignore" });
    }
    return true;
  } catch {
    return false;
  }
}

// What to say when a task finishes.
export function finished(task) {
  const who = task.agentType ? `${task.agentType} on ${task.account}` : task.account;
  if (task.status === "done") return { title: "Agent finished: ready for review", body: `${task.title} (${who})` };
  return { title: `Agent ${task.status}`, body: `${task.title} (${who})${task.error ? `: ${task.error.slice(0, 120)}` : ""}` };
}
