// Locations used by every part of toolbox-mcp. Nothing user-specific lives in the repository: all personal data
// (config, approvals, caches, logs) is under HOME (default ~/.toolbox, override with TOOLBOX_HOME).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HOME = process.env.TOOLBOX_HOME || path.join(os.homedir(), ".toolbox");

export const DIRS = {
  state: path.join(HOME, "state"), // one file per running toolbox process (one per agent conversation)
  control: path.join(HOME, "control"), // commands to a running process (panel / tray -> toggle a server)
  logs: path.join(HOME, "logs"),
  cache: path.join(HOME, "cache"), // tool lists of each server, so some clients can see tools before the server runs
  proposals: path.join(HOME, "proposals"), // changes an agent proposed; a human approves them
};

export const FILES = {
  config: path.join(HOME, "toolbox.json"),
  approvals: path.join(HOME, "approvals.json"),
  usage: path.join(HOME, "usage.jsonl"),
  ui: path.join(HOME, "ui.json"),
  trayPid: path.join(HOME, "tray.pid"),
};

/** Folder shared with the elevated administrator helper (Windows). Override with TOOLBOX_ADMIN_DIR for tests. */
export const ADMIN_DIR = process.env.TOOLBOX_ADMIN_DIR || path.join(process.env.ProgramData || "C:\\ProgramData", "ToolboxAdmin");
export const ADMIN_PENDING = path.join(ADMIN_DIR, "pending");
export const ADMIN_RESULTS = path.join(ADMIN_DIR, "results");

export function ensureDirs() {
  for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });
}

export const log = (...a) => process.stderr.write(`[toolbox ${process.pid}] ${a.join(" ")}\n`);
