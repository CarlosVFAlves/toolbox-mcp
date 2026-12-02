#!/usr/bin/env node
// Control panel server. Serves ui/public and a small JSON API. It runs on demand (tray menu or `toolbox_configure open_panel`),
// listens ONLY on 127.0.0.1, requires a random token, and exits by itself after a while without use.
//
// Security model (this panel can approve programs that will run on this computer, so it is treated like an admin surface):
//   * loopback only; every /api request needs the token (header X-Toolbox-Token, constant-time compare);
//   * the Host header must be 127.0.0.1:<port> or localhost:<port> (blocks DNS rebinding);
//   * POSTs must be application/json and, if an Origin is sent, it must be this origin (blocks cross-site requests);
//   * strict CSP, no CORS headers, no cookies;
//   * secrets (env/header VALUES) never leave this process;
//   * an approval is pinned to the exact proposal the person saw (`rev`);
//   * the panel can NOT change what a server runs: it can only approve or reject what an agent proposed.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ROOT, FILES, ensureDirs, log } from "../src/paths.mjs";
import { loadConfig, describeForUi, analyzeDefinition, UserError } from "../src/config.mjs";
import { isApproved, listProposals } from "../src/approvals.mjs";
import * as ops from "../src/ops.mjs";
import { readCache, refreshCache } from "../src/child.mjs";
import { readSessions, sendControl } from "../src/state.mjs";
import { recentEvents, serverStats } from "../src/usage.mjs";
import * as admin from "../src/admin.mjs";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
import { VERSION } from "../src/version.mjs";
const IDLE_EXIT_MS = 20 * 60 * 1000;
ensureDirs();

// ---------- is a panel already running? ----------
function readRunning() {
  try {
    const u = JSON.parse(fs.readFileSync(FILES.ui, "utf8"));
    process.kill(u.pid, 0);
    return u;
  } catch { return null; }
}

function pageUrl(u) { return `http://127.0.0.1:${u.port}/?t=${u.token}`; }

// ---------- open an app-style window ----------
function openWindow(url) {
  if (process.platform === "win32") {
    const candidates = [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ];
    const browser = candidates.find((p) => fs.existsSync(p));
    if (browser) {
      const profile = path.join(path.dirname(FILES.config), "ui-profile");
      const child = spawn(browser, [`--app=${url}`, `--user-data-dir=${profile}`, "--window-size=1180,820", "--no-first-run", "--no-default-browser-check", "--disable-extensions"], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
      return;
    }
    spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } else {
    spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  }
}

const wantsOpen = process.argv.includes("--open");
const existing = readRunning();
if (existing) {
  if (wantsOpen) openWindow(pageUrl(existing));
  console.log(`panel already running on port ${existing.port}`);
  process.exit(0);
}

// ---------- helpers for the API ----------
const stripBom = (s) => s.replace(/^\uFEFF/, "");
const shapeOf = (def) => def && ({ kind: def.url ? "http" : "stdio", command: def.command ?? null, args: def.args ?? [], url: def.url ?? null, cwd: def.cwd ?? null, envKeys: Object.keys(def.env ?? {}) });
const revOf = (p) => crypto.createHash("sha256").update(JSON.stringify([p.id, p.action, p.name, p.definition])).digest("hex").slice(0, 24);

let taskCache = { at: 0, value: false };
function installedNow() {
  if (!admin.isInstalled()) return false;
  if (Date.now() - taskCache.at > 15000) taskCache = { at: Date.now(), value: process.platform === "win32" ? admin.taskRegistered() : true };
  return taskCache.value;
}

const DECISIONS = { permitted: "permitted", denied: "denied", expired: "expired", cancelled: "cancelled" };

function buildState() {
  const { config, error } = loadConfig();
  const stats = serverStats();
  const servers = Object.entries(config.servers).map(([name, def]) => ({
    ...describeForUi(name, def),
    approved: isApproved(name, def),
    toolCount: readCache(name)?.length ?? null,
    lastUsed: stats[name]?.lastUsed ?? null,
    callsToday: stats[name]?.callsToday ?? 0,
    totalCalls: stats[name]?.totalCalls ?? 0,
  }));
  const sessions = readSessions().live.map((s) => ({
    pid: s.pid, client: s.client, version: s.version, cwd: s.cwd, startedAt: s.startedAt, lastActivity: s.lastActivity,
    calls: s.calls, adminPending: !!s.adminPending, servers: s.servers ?? {},
  }));
  const proposals = listProposals().map((p) => ({
    id: p.id, rev: revOf(p), createdAt: p.createdAt, client: p.client, action: p.action, name: p.name,
    description: p.definition.description ?? "",
    currentDescription: config.servers[p.name]?.description ?? null,
    current: shapeOf(config.servers[p.name]) ?? null, proposed: shapeOf(p.definition), warnings: analyzeDefinition(p.definition, config.servers[p.name] ?? null),
  }));
  const recent = admin.recentResults(10).map((r) => ({
    id: r.id, hash: String(r.hash ?? "").slice(0, 8), decision: DECISIONS[r.decision] ?? (r.decision === "permitted" ? "permitted" : "error"),
    exitCode: r.exitCode ?? null, aborted: r.aborted || null, client: r.client ?? "", summary: r.summary ?? "", when: Date.parse(r.when) || r._t,
  }));
  return {
    version: VERSION, now: Date.now(), language: config.language, configError: error,
    agentConfig: { mode: config.agentConfig.mode },
    servers, profiles: config.profiles, sessions, proposals,
    admin: {
      enabled: config.admin.enabled, installed: installedNow(), install: installHelp(),
      pending: admin.pendingRequests().map((p) => ({ id: p.id, hash: "", client: p.client, summary: p.summary, createdAt: p.createdAt })),
      recent,
    },
    usage: recentEvents(300),
  };
}

const fail = (message) => { const e = new Error(message); e.userFacing = true; return e; };

// The panel deliberately has NO button that runs the installer: the installer is a script in a folder an agent may be able to edit,
// and an elevated run is exactly what an attacker would want. The human runs it themselves from an elevated PowerShell after
// checking its hash against the published one (SHA256SUMS in the release notes / repository). The panel only shows the facts.
function sha256File(file) {
  try { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"); } catch { return null; }
}
function installHelp() {
  const dir = path.join(ROOT, "windows", "admin");
  const script = path.join(dir, "install-admin.ps1");
  return {
    command: `powershell -NoProfile -ExecutionPolicy Bypass -File "${script}"`,
    installerSha256: sha256File(script),
    helperSha256: sha256File(path.join(dir, "admin-helper.ps1")),
  };
}

async function route(method, url, body) {
  const p = url.pathname;
  if (method === "GET" && p === "/api/state") return buildState();
  if (method !== "POST") throw fail("not found");
  switch (p) {
    case "/api/session/server": {
      const s = readSessions().live.find((x) => x.pid === body.pid);
      if (!s) throw fail("that conversation is no longer connected");
      const { config } = loadConfig();
      const def = config.servers[body.name];
      if (!def) throw fail("unknown server");
      if (body.enabled && !isApproved(body.name, def)) throw fail("this server is not approved yet (Approvals tab)");
      sendControl(s.pid, body.enabled ? "enable" : "disable", body.name);
      return {};
    }
    case "/api/profile": ops.setProfile({ profileClient: body.client, alwaysVisible: body.alwaysVisible, actor: "human", client: "human" }); return {};
    case "/api/server": { // harmless fields only: the panel never edits how a server is launched
      const def = {};
      for (const k of ["description", "autostart", "idleMinutes"]) if (k in body) def[k] = body[k];
      ops.setServer({ name: body.name, definition: def, actor: "human", client: "human" });
      return {};
    }
    case "/api/admin": ops.setAdminEnabled(body.enabled === true); return {};
    case "/api/agent-config": ops.setAgentMode(body.mode); return {};
    case "/api/language": ops.setLanguage({ language: body.language ?? null, actor: "human", client: "human" }); return {};
    case "/api/cache/refresh": {
      const { config } = loadConfig();
      const def = config.servers[body.name];
      if (!def) throw fail("unknown server");
      if (!isApproved(body.name, def)) throw fail("approve the server first");
      await refreshCache(body.name, def);
      return {};
    }
    case "/api/proposal": {
      const cur = listProposals().find((x) => x.id === body.id);
      if (!cur) throw fail("that proposal no longer exists (already decided or expired)");
      if (body.rev !== revOf(cur)) throw fail("this proposal changed after you opened it. Review the new version and decide again.");
      if (body.decision === "approve") ops.approveProposal(body.id);
      else if (body.decision === "reject") ops.rejectProposal(body.id);
      else throw fail("decision must be approve or reject");
      return {};
    }
  }
  throw fail("not found");
}

// ---------- HTTP ----------
const token = crypto.randomBytes(32).toString("hex");
let port = 0;
let lastRequest = Date.now();

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": CSP,
    "Cross-Origin-Resource-Policy": "same-origin", ...headers,
  });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { "Content-Type": "application/json; charset=utf-8" });

function tokenOk(req) {
  const got = Buffer.from(String(req.headers["x-toolbox-token"] ?? ""));
  const want = Buffer.from(token);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > 65536) { reject(fail("request too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(fail("invalid JSON")); } });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  lastRequest = Date.now();
  const host = String(req.headers.host ?? "");
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, "bad host");
  const url = new URL(req.url, `http://${host}`);

  if (url.pathname === "/api/ping") return sendJson(res, 200, { ok: true, app: "toolbox-mcp" }); // no data: lets a second launcher detect us
  if (url.pathname.startsWith("/api/")) {
    if (!tokenOk(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" });
    if (req.method === "POST") {
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return sendJson(res, 403, { ok: false, error: "bad origin" });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return sendJson(res, 415, { ok: false, error: "JSON only" });
    }
    try {
      const body = req.method === "POST" ? await readBody(req) : {};
      const out = await route(req.method, url, body);
      return sendJson(res, 200, req.method === "GET" ? out : { ok: true, ...out });
    } catch (e) {
      const shown = e.userFacing || e instanceof UserError;
      if (!shown) log("panel error:", e.message);
      return sendJson(res, shown ? 400 : 500, { ok: false, error: shown ? e.message : "internal error" });
    }
  }

  if (req.method !== "GET") return send(res, 405, "method not allowed");
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, "bad request"); } // a malformed %-sequence must not crash the server
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, "not found");
  send(res, 200, fs.readFileSync(file), { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
});

server.listen(0, "127.0.0.1", () => {
  port = server.address().port;
  fs.writeFileSync(FILES.ui, JSON.stringify({ port, token, pid: process.pid, startedAt: Date.now() }));
  console.log(`panel on http://127.0.0.1:${port}/`);
  if (wantsOpen) openWindow(pageUrl({ port, token }));
});

const bye = () => { try { const u = JSON.parse(fs.readFileSync(FILES.ui, "utf8")); if (u.pid === process.pid) fs.unlinkSync(FILES.ui); } catch {} process.exit(0); };
process.on("SIGINT", bye); process.on("SIGTERM", bye);
setInterval(() => { if (Date.now() - lastRequest > IDLE_EXIT_MS) bye(); }, 30000).unref();
