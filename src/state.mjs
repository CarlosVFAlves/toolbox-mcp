// Per-process session state. Every toolbox process (one per agent conversation) writes <state>/<pid>.json so the tray and
// the panel can show who is connected, what is running and what was used. Control files let them flip a server remotely.
import fs from "node:fs";
import path from "node:path";
import { DIRS, ensureDirs } from "./paths.mjs";

export function stateFile(pid = process.pid) { return path.join(DIRS.state, `${pid}.json`); }
export function controlFile(pid = process.pid) { return path.join(DIRS.control, `${pid}.json`); }

export function writeState(state) {
  try { ensureDirs(); fs.writeFileSync(stateFile(state.pid), JSON.stringify(state)); } catch {}
}

export function removeState(pid = process.pid) {
  for (const f of [stateFile(pid), controlFile(pid)]) { try { fs.unlinkSync(f); } catch {} }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

/** Live sessions. Files of dead processes are returned separately so their orphaned children can be cleaned up. */
export function readSessions() {
  const live = [], dead = [];
  let names = [];
  try { names = fs.readdirSync(DIRS.state).filter((n) => n.endsWith(".json")); } catch { return { live, dead }; }
  for (const n of names) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(DIRS.state, n), "utf8"));
      (alive(s.pid) ? live : dead).push(s);
    } catch {}
  }
  return { live, dead };
}

/** Ask a running toolbox process to enable/disable a server (applied within ~1 s). */
export function sendControl(pid, action, name) {
  ensureDirs();
  fs.writeFileSync(controlFile(pid), JSON.stringify({ action, name }));
}

export function takeControl() {
  const f = controlFile();
  try {
    if (!fs.existsSync(f)) return null;
    const cmd = JSON.parse(fs.readFileSync(f, "utf8"));
    fs.unlinkSync(f);
    return cmd;
  } catch { return null; }
}
