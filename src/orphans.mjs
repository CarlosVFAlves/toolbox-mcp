// If a toolbox process is killed hard, the MCP servers it started can keep running. Each toolbox records its children's
// PIDs in its state file; the next toolbox to start looks for state files of dead processes and stops those children,
// after checking that the PID still belongs to the process we started (PIDs are reused by Windows).
import { spawnSync } from "node:child_process";
import { readSessions, removeState } from "./state.mjs";
import { log } from "./paths.mjs";

function creationTimeMs(pid) {
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }`],
    { encoding: "utf8", windowsHide: true, timeout: 15000 },
  );
  const n = Number(String(r.stdout).trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function cleanupOrphans() {
  if (process.platform !== "win32") return;
  const { dead } = readSessions();
  for (const s of dead) {
    for (const c of s.children ?? []) {
      if (!c.pid || !c.spawnedAt) continue;
      const created = creationTimeMs(c.pid);
      if (created && created >= c.spawnedAt - 2000 && created <= c.spawnedAt + 15000) {
        spawnSync("taskkill.exe", ["/PID", String(c.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        log(`stopped orphaned server "${c.name}" (pid ${c.pid}) left by a dead toolbox process`);
      }
    }
    removeState(s.pid);
  }
}
