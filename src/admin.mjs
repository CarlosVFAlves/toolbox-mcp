// Gateway side of administrator access (Windows). The agent never runs anything elevated itself: it writes a REQUEST file,
// starts the elevated helper's scheduled task, and waits. The helper (windows/admin/admin-helper.ps1) validates the request,
// shows the exact command in a dialog and only runs it after a human click. See SECURITY.md for the threat model.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ADMIN_PENDING, ADMIN_RESULTS } from "./paths.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

export const DECLARED_FIELDS = [
  ["impact", "what happens to the PC while it runs (can it freeze/pause/reboot? for how long?)"],
  ["worst_case", "the worst thing that can happen if something goes wrong"],
  ["undo", "how to undo it (or 'not reversible')"],
  ["writes", "how much it writes and where (or 'nothing')"],
];

export function isInstalled() { return fs.existsSync(ADMIN_PENDING) && fs.existsSync(ADMIN_RESULTS); }

function triggerHelper() {
  if (process.env.TOOLBOX_NO_TASK_TRIGGER) return; // tests drive the folder with a fake helper
  try { spawn("schtasks.exe", ["/run", "/tn", "ToolboxAdmin"], { stdio: "ignore", windowsHide: true }).on("error", () => {}); } catch {}
}

export function taskRegistered() {
  try { return spawnSync("schtasks.exe", ["/query", "/tn", "ToolboxAdmin"], { stdio: "ignore", windowsHide: true, timeout: 10000 }).status === 0; } catch { return false; }
}

function readResultFile(id) {
  try { return JSON.parse(fs.readFileSync(path.join(ADMIN_RESULTS, `${id}.json`), "utf8").replace(/^\uFEFF/, "")); } catch { return null; }
}

export function format(r) {
  switch (r.decision) {
    case "denied": return text(`DENIED: the human did not allow this command (request ${r.hash}). Nothing was executed. Do not repeat it or try to work around it: ask the human.`, true);
    case "expired": return text(`NO ANSWER: the human did not decide in time (request ${r.hash}). Nothing was executed.`, true);
    case "cancelled": return text(`CANCELLED: the request was withdrawn before a decision (request ${r.hash}). Nothing was executed.`, true);
    case "rate_limited": return text(`RATE LIMITED: ${r.output || "too many requests"}. Nothing was executed. Wait, and ask the human before retrying.`, true);
    case "invalid": return text(`REJECTED: ${r.output || "the request was not valid"}. Nothing was executed.`, true);
    case "error": return text(`The administrator helper failed: ${r.output || "no detail"}`, true);
    default: {
      const extra = r.aborted ? `, ABORTED by the helper: ${r.aborted}` : r.timedOut ? ", STOPPED by the time limit" : "";
      const head = `Executed as administrator (request ${r.hash}, exit code ${r.exitCode}${extra}, ${((r.durationMs || 0) / 1000).toFixed(1)} s).`;
      return text(`${head}\n--- output ---\n${r.output || "(empty)"}`, r.exitCode !== 0);
    }
  }
}

export function recentResults(limit = 10) {
  let names = [];
  try { names = fs.readdirSync(ADMIN_RESULTS).filter((n) => /^[0-9a-f-]{36}\.json$/i.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    try {
      const f = path.join(ADMIN_RESULTS, n);
      const r = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
      out.push({ ...r, _t: fs.statSync(f).mtimeMs });
    } catch {}
  }
  return out.sort((a, b) => b._t - a._t).slice(0, limit);
}

/** Requests waiting for a human decision (for the panel). Contents come from an untrusted file: truncated, text only. */
export function pendingRequests() {
  let names = [];
  try { names = fs.readdirSync(ADMIN_PENDING).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const n of names.slice(0, 20)) {
    try {
      const f = path.join(ADMIN_PENDING, n);
      const r = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
      out.push({ id: String(r.id).slice(0, 36), client: String(r.client ?? "").slice(0, 40), summary: String(r.command ?? "").replace(/\s+/g, " ").slice(0, 100), createdAt: fs.statSync(f).birthtimeMs });
    } catch {}
  }
  return out;
}

export function result({ id } = {}) {
  const key = String(id ?? "").trim().toLowerCase();
  const all = recentResults(50);
  if (key) {
    const r = all.find((x) => String(x.id).toLowerCase().startsWith(key) || String(x.hash).toLowerCase().startsWith(key));
    return r ? format(r) : text(`No result with id/code "${key}" (results are kept for 24 hours).`, true);
  }
  if (!all.length) return text("No stored results.");
  return text(all.slice(0, 10).map((r) => `${r.when || "?"}  id=${r.id}  request=${r.hash}  ${r.decision}${r.exitCode !== undefined ? ` (exit ${r.exitCode})` : ""}  [${r.client || "?"}]  ${r.summary || ""}`).join("\n"));
}

/** args: { command, reason, impact, worst_case, undo, writes, write_limit_gb?, shell?, timeout_sec? } */
export async function run(args, { signal, client } = {}) {
  const command = String(args.command ?? "");
  const reason = String(args.reason ?? "").trim();
  const shell = args.shell === "cmd" ? "cmd" : "powershell";
  const timeoutSec = Math.min(Math.max(Number(args.timeout_sec) || 120, 5), 600);
  const writeLimitGb = Math.min(Math.max(Number(args.write_limit_gb) || 2, 0.05), 100);
  if (!command.trim()) return text("The command is missing.", true);
  if (command.length > 8000) return text("The command is too long (max 8000 characters). Split it into smaller requests.", true);
  if (reason.length < 10) return text("Explain in `reason` (1-2 sentences) what you want to do and why it needs administrator rights: the human reads it before deciding.", true);
  const declared = {};
  const missing = [];
  for (const [field, help] of DECLARED_FIELDS) {
    const v = String(args[field] ?? "").trim();
    if (v.length < 3) missing.push(`${field}: ${help}`); else declared[field === "worst_case" ? "worstCase" : field] = v.slice(0, 600);
  }
  if (missing.length) {
    return text(`Request refused: required fields are missing. The human decides based on what you declare, so describe the REAL worst case (never "read-only" if it can freeze the PC, write GBs or reboot) and warn the human in the chat before asking.\n${missing.map((m) => `- ${m}`).join("\n")}`, true);
  }
  if (!isInstalled()) {
    return text("Administrator access is not installed on this computer. The human must install it (see the project's SECURITY.md and README, section \"Administrator access\"). Do not ask them to run scripts you modified.", true);
  }
  const id = crypto.randomUUID();
  const request = { id, command, reason, declared, writeLimitGb, shell, timeoutSec, client: client || "Claude", createdAt: Date.now() };
  const target = path.join(ADMIN_PENDING, `${id}.json`);
  try {
    fs.writeFileSync(`${target}.tmp`, JSON.stringify(request));
    fs.renameSync(`${target}.tmp`, target);
  } catch (e) {
    return text(`Could not create the request: ${e.message}`, true);
  }
  try {
    triggerHelper();
    let lastTrigger = Date.now();
    const limit = Date.now() + (Number(process.env.TOOLBOX_ADMIN_WAIT_SEC) || 140 + timeoutSec + 30) * 1000; // 120 s dialog + measuring + execution + margin
    while (Date.now() < limit) {
      await sleep(500);
      const r = readResultFile(id);
      if (r) return format(r);
      if (signal?.aborted) {
        try { fs.unlinkSync(target); } catch {} // withdraws the request: an open dialog closes by itself
        return text(`Call cancelled (request id ${id}). If the human had already allowed it, the command may have run: use admin_result.`, true);
      }
      // the helper has not picked it up yet (task not running): start it again
      if (!fs.existsSync(path.join(ADMIN_RESULTS, `${id}.seen`)) && Date.now() - lastTrigger > 6000) { triggerHelper(); lastTrigger = Date.now(); }
    }
    const running = fs.existsSync(path.join(ADMIN_RESULTS, `${id}.running`));
    return text(
      running
        ? `UNKNOWN STATE: the command was allowed and may STILL BE RUNNING (request id ${id}). Do NOT repeat it. Check with admin_result later.`
        : `No answer from the administrator helper in time (request id ${id}). Nothing is known to have run; check admin_result before retrying.`,
      true,
    );
  } finally {
    for (const f of [target, `${target}.tmp`]) { try { fs.unlinkSync(f); } catch {} }
  }
}
