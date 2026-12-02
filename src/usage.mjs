// Usage log: an append-only JSON-lines file that answers "what was used, by whom, and when".
// Tool ARGUMENTS and RESULTS are never logged, only the names and timings.
import fs from "node:fs";
import { FILES, ensureDirs } from "./paths.mjs";

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP_LINES = 3000;

/** event: { type, client?, pid?, server?, tool?, ms?, ok?, detail? } where type is
 *  connected | disconnected | enabled | disabled | call | admin | config */
export function logEvent(event) {
  try {
    ensureDirs();
    const line = JSON.stringify({ ts: Date.now(), pid: process.pid, ...event }) + "\n";
    fs.appendFileSync(FILES.usage, line);
    if (fs.statSync(FILES.usage).size > MAX_BYTES) rotate();
  } catch {}
}

function rotate() {
  try {
    const lines = fs.readFileSync(FILES.usage, "utf8").split("\n").filter(Boolean);
    fs.writeFileSync(FILES.usage, lines.slice(-KEEP_LINES).join("\n") + "\n");
  } catch {}
}

function readAll() {
  try {
    return fs.readFileSync(FILES.usage, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

/** Newest first. */
export function recentEvents(limit = 300) {
  return readAll().slice(-limit).reverse();
}

/** Per-server numbers for the panel: last use, calls today, total calls (within the retained log). */
export function serverStats() {
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const stats = {};
  for (const e of readAll()) {
    if (e.type !== "call" || !e.server) continue;
    const s = (stats[e.server] ??= { lastUsed: null, callsToday: 0, totalCalls: 0 });
    s.totalCalls++;
    if (e.ts >= startOfDay.getTime()) s.callsToday++;
    if (!s.lastUsed || e.ts > s.lastUsed) s.lastUsed = e.ts;
  }
  return stats;
}
