// Approvals pin a server definition to a human decision.
//
// A server may only be started if its current fingerprint (command, args, cwd, url, env KEY names) matches an approval.
// Editing toolbox.json by hand therefore does not make a new program runnable by itself, and an agent's proposal does not take
// effect until a person approves it in the panel.
//
// Honest limit: approvals.json is a normal file owned by the same user as the agent. This stops mistakes and shallow prompt
// injection, not a malicious program that can write arbitrary files as you (see SECURITY.md).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DIRS, FILES, ensureDirs } from "./paths.mjs";
import { fingerprint } from "./config.mjs";

export function readApprovals() {
  try { return JSON.parse(fs.readFileSync(FILES.approvals, "utf8").replace(/^\uFEFF/, "")).servers ?? {}; } catch { return {}; }
}

function writeApprovals(servers) {
  ensureDirs();
  const tmp = `${FILES.approvals}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, servers }, null, 2));
  fs.renameSync(tmp, FILES.approvals);
}

export function isApproved(name, def) {
  const a = readApprovals()[name];
  return !!a && a.hash === fingerprint(def);
}

/** by: "human" (panel) or "free-mode" (the agent mode was set to free by a human). */
export function approve(name, def, by) {
  const all = readApprovals();
  all[name] = { hash: fingerprint(def), approvedAt: Date.now(), by };
  writeApprovals(all);
}

export function dropApproval(name) {
  const all = readApprovals();
  if (name in all) { delete all[name]; writeApprovals(all); }
}

// ---------- proposals (changes an agent asked for) ----------
const PROPOSAL_TTL_MS = 7 * 24 * 3600 * 1000;

export function createProposal({ client, action, name, definition, note }) {
  ensureDirs();
  const id = crypto.randomUUID();
  const p = { id, createdAt: Date.now(), client: client || "agent", action, name, definition, note: note ? String(note).slice(0, 400) : "" };
  fs.writeFileSync(path.join(DIRS.proposals, `${id}.json`), JSON.stringify(p));
  return id;
}

export function listProposals() {
  let names = [];
  try { names = fs.readdirSync(DIRS.proposals).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const n of names) {
    const f = `${DIRS.proposals}/${n}`;
    try {
      const p = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
      if (Date.now() - p.createdAt > PROPOSAL_TTL_MS) { fs.unlinkSync(f); continue; }
      if (typeof p.id === "string" && p.definition && typeof p.name === "string") out.push(p);
    } catch {}
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export function getProposal(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  return listProposals().find((p) => p.id === id) ?? null;
}

export function deleteProposal(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return;
  try { fs.unlinkSync(`${DIRS.proposals}/${id}.json`); } catch {}
}
