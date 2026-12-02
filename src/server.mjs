#!/usr/bin/env node
// toolbox-mcp gateway: ONE MCP server (stdio) that agents see instead of many. It starts and stops the real MCP servers on demand.
// Claude-style clients can enable a server mid-conversation (tools/list_changed); clients that freeze their tool list (Codex) see
// the tools of "alwaysVisible" servers from a cache, and the real server starts on the first call.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { FILES, ROOT, ensureDirs, log } from "./paths.mjs";
import { loadConfig, commandLine, describeForUi } from "./config.mjs";
import { isApproved, listProposals } from "./approvals.mjs";
import * as ops from "./ops.mjs";
import { connectChild, exposedName, listAllTools, readCache, refreshCache, writeCache } from "./child.mjs";
import { discoverCandidates, getCandidateDefinition, redactArgs, redactText } from "./importer.mjs";
import { logEvent } from "./usage.mjs";
import { removeState, takeControl, writeState } from "./state.mjs";
import { cleanupOrphans } from "./orphans.mjs";
import * as admin from "./admin.mjs";

import { VERSION } from "./version.mjs";

if (process.argv.includes("--version")) { console.log(VERSION); process.exit(0); } // no side effects: before anything touches the data folder

ensureDirs();

// ---------- configuration (hot reloaded) ----------
let cfg, cfgError = null, cfgStamp = "";
function stampOf() { try { const s = fs.statSync(FILES.config); return `${s.mtimeMs}:${s.size}`; } catch { return "none"; } }
function reloadConfig(force = false) {
  const stamp = stampOf();
  if (!force && stamp === cfgStamp) return false;
  cfgStamp = stamp;
  const r = loadConfig();
  if (r.error) { cfgError = r.error; if (!cfg) cfg = r.config; return true; } // keep the last good config while the file is broken
  cfgError = null;
  cfg = r.config;
  return true;
}
reloadConfig(true);
const servers = () => cfg.servers;

// ---------- who is on the other end ----------
function clientKind() {
  const n = (server.getClientVersion?.()?.name || "").toLowerCase();
  return n.includes("codex") ? "codex" : n.includes("claude") ? "claude" : "other";
}
function clientName() {
  const k = clientKind();
  return k === "claude" ? "Claude" : k === "codex" ? "Codex" : server.getClientVersion?.()?.name || "Agent";
}
const alwaysVisible = () => new Set(cfg.profiles?.[clientKind()]?.alwaysVisible ?? []);
const idleMinutesOf = (name) => servers()[name]?.idleMinutes ?? (alwaysVisible().has(name) ? 10 : 0);

// ---------- running servers ----------
/** name -> { client, transport, tools, instructions, pid, spawnedAt, lastUse, inflight } */
const running = new Map();
const starting = new Map();

async function enable(name, by = "agent") {
  const def = servers()[name];
  if (!def) throw new Error(`unknown server "${name}". Available: ${Object.keys(servers()).join(", ") || "(none configured)"}`);
  if (running.has(name)) return running.get(name);
  if (starting.has(name)) return starting.get(name);
  if (!isApproved(name, def)) {
    throw new Error(`server "${name}" is not approved (it is new or its launch definition changed). A human must approve it in the toolbox panel before it can run.`);
  }
  const p = (async () => {
    const c = await connectChild(name, def);
    const entry = { ...c, lastUse: Date.now(), inflight: 0 };
    c.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      try { entry.tools = await listAllTools(c.client, name); writeCache(name, entry.tools); announceChange(); } catch (e) { log("refresh failed", name, e.message); }
    });
    c.transport.onclose = () => {
      if (running.get(name) === entry) { running.delete(name); log(`${name} stopped on its own`); logEvent({ type: "disabled", client: clientName(), server: name, detail: "stopped on its own" }); announceChange(); }
    };
    writeCache(name, entry.tools);
    running.set(name, entry);
    logEvent({ type: "enabled", client: clientName(), server: name, detail: by });
    announceChange();
    return entry;
  })().finally(() => starting.delete(name));
  starting.set(name, p);
  return p;
}

async function disable(name, by = "agent") {
  const e = running.get(name);
  if (!e) return false;
  running.delete(name);
  logEvent({ type: "disabled", client: clientName(), server: name, detail: by });
  announceChange();
  try { await e.client.close(); } catch {}
  return true;
}

// ---------- MCP server exposed to the agent ----------
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const firstLine = (d) => (d || "").split("\n")[0].slice(0, 160);
// a description is only trusted once a human approved the server it belongs to
const shownDescription = (name, d) => (isApproved(name, d) ? d.description || "(no description)" : "(not approved yet)");

function instructions() {
  const entries = Object.entries(servers());
  const list = entries.length
    ? entries.map(([n, d]) => `- ${n}: ${shownDescription(n, d)}`).join("\n")
    : '- (none configured yet) Call toolbox_configure with action "guide" to learn how to set the toolbox up.';
  return [
    "Toolbox: keeps many MCP servers switched off to save memory. Call toolbox_list to see them.",
    "To use one, call toolbox_enable with its name; its tools appear in this same conversation as <server>__<tool> (the enable result lists them). When you are done, call toolbox_disable to free the memory, unless the human wants it kept on.",
    "To change the toolbox itself (add servers, profiles...) use toolbox_configure. Anything that changes what gets executed is only PROPOSED: a human approves it in the panel. Never try to work around that.",
    ...(cfg.admin.enabled ? ["For a command that needs ADMINISTRATOR rights use admin_run. A human reads the request in a dialog and decides. Be honest about impact and worst case (never say read-only if it can freeze the PC, write GBs or reboot), tell the human in the chat BEFORE asking, and never work around a denial."] : []),
    "Available servers:",
    list,
  ].join("\n");
}

const server = new Server({ name: "toolbox", version: VERSION }, { capabilities: { tools: { listChanged: true } }, instructions: instructions() });

const BASE_TOOLS = [
  {
    name: "toolbox_list",
    description: "Lists the MCP servers managed by the toolbox and whether each is running. With `name`, shows that server's full description and tool names without starting it.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Optional: details of one server" } } },
  },
  {
    name: "toolbox_enable",
    description: "Starts a managed MCP server. Its tools become available in this conversation as <server>__<tool>.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Server name (see toolbox_list)" } }, required: ["name"] },
  },
  {
    name: "toolbox_disable",
    description: "Stops a managed MCP server and frees its memory.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "toolbox_configure",
    description: [
      "Configure the toolbox itself. Actions: view | guide | import_candidates | import_server | add_server | update_server | remove_server | set_profile | refresh_cache | open_panel | set_language.",
      "Start with action \"guide\" (the setup guide for agents) and \"import_candidates\" (servers already configured in other clients; secrets are never shown to you).",
      "Adding a server, or changing how it is LAUNCHED or described (command, args, cwd, url, env keys AND values, description), is only PROPOSED: a human approves it in the panel (action \"open_panel\"). Autostart, idle time and profiles apply immediately.",
      "You cannot change the agent-configuration mode or administrator access: those are human decisions.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["view", "guide", "import_candidates", "import_server", "add_server", "update_server", "remove_server", "set_profile", "refresh_cache", "open_panel", "set_language"] },
        name: { type: "string", description: "Server name (lowercase letters, digits, - or _)." },
        candidate_id: { type: "string", description: "For import_server: the id from import_candidates. Secrets are copied by the toolbox, not through you." },
        description: { type: "string", description: "For import_server: what agents will read about this server (what it does, WHEN to use it, cost/risk). Part of what the human approves." },
        definition: {
          type: "object",
          description: "For add_server / update_server. Give `command` (+ `args`, `cwd`, `env`) for a local stdio server, or `url` (+ `headers`) for an HTTP server. Optional: `description` (agents read it, so it is part of what the human approves), `autostart`, `idleMinutes`. Prefer pinned versions (pkg@1.2.3) over npx @latest.",
          properties: {
            command: { type: "string" }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" },
            env: { type: "object", additionalProperties: { type: "string" } }, url: { type: "string" }, headers: { type: "object", additionalProperties: { type: "string" } },
            description: { type: "string" }, autostart: { type: "boolean" }, idleMinutes: { type: "number" },
          },
        },
        client: { type: "string", enum: ["claude", "codex"], description: "For set_profile." },
        always_visible: { type: "array", items: { type: "string" }, description: "For set_profile: servers whose tools this client sees from the start (cached; the server starts on first use). Needed for clients that cannot see tools added mid-conversation, like Codex." },
        language: { type: "string", enum: ["en", "pt-BR"], description: "For set_language (human-facing windows)." },
      },
      required: ["action"],
    },
  },
];

const ADMIN_TOOLS = [
  {
    name: "admin_run",
    description: [
      "Runs ONE command as Windows ADMINISTRATOR, but only after a human reads the request in a dialog and clicks Allow.",
      "Use it only when the command truly needs administrator rights. One goal per request, the shortest command possible.",
      "HONESTY IS REQUIRED: the human decides from what you write. NEVER say 'read-only' or 'changes nothing' if the command can pause/freeze the PC, write many MB/GB, reboot, change boot/disk/services/registry or take long. Describe the real WORST CASE.",
      "BEFORE calling, tell the human IN THE CHAT the worst case (so they can save their work) and, for heavy commands, check free disk space and disk load. The fields impact, worst_case, undo and writes are mandatory; the dialog shows them as 'declared, not verified' next to facts the helper measures itself.",
      "If denied, do not repeat or work around it: ask the human. If the call drops, the result stays available through admin_result.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The exact command (up to 8000 characters, plain visible characters only)." },
        reason: { type: "string", description: "1-2 sentences: what you want to do and why it needs administrator rights." },
        impact: { type: "string", description: "What happens to the PC while it runs: can it freeze/pause/reboot? for how long? Say 'none' only if true." },
        worst_case: { type: "string", description: "The worst that can happen if something goes wrong (honest, concrete)." },
        undo: { type: "string", description: "How to undo it, or 'not reversible'." },
        writes: { type: "string", description: "How much it writes and where (or 'nothing')." },
        write_limit_gb: { type: "number", description: "Write limit in GB; the helper aborts the command if the disks lose more (0.05 to 100, default 2)." },
        shell: { type: "string", enum: ["powershell", "cmd"], description: "Default: powershell." },
        timeout_sec: { type: "number", description: "Time limit in seconds (5 to 600, default 120)." },
      },
      required: ["command", "reason", "impact", "worst_case", "undo", "writes"],
    },
  },
  {
    name: "admin_result",
    description: "Looks up results of administrator requests that were already decided (kept for 24 hours), useful if an admin_run call dropped. Without `id`: lists the latest requests. With `id` (or the request code): the full result.",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  },
];

function visibleCachedTools() {
  const out = [];
  for (const name of alwaysVisible()) {
    if (running.has(name) || !servers()[name]) continue;
    for (const t of readCache(name) ?? []) out.push({ ...t.def, name: exposedName(name, t.original), description: `[${name}] ${t.def.description || ""}` });
  }
  return out;
}

server.setRequestHandler(ListToolsRequestSchema, async () => {
  reloadConfig();
  const live = [];
  for (const [name, e] of running) for (const t of e.tools) live.push({ ...t.def, name: t.exposed, description: `[${name}] ${t.def.description || ""}` });
  return { tools: [...BASE_TOOLS, ...(cfg.admin.enabled ? ADMIN_TOOLS : []), ...live, ...visibleCachedTools()] };
});

// ---------- tool: toolbox_configure ----------
const maskedCommandLine = (d) => commandLine({ ...d, args: redactArgs(d.args ?? []), url: d.url ? redactText(d.url) : undefined });

function viewConfig() {
  const lines = [`Toolbox ${VERSION}. Agent configuration mode: ${cfg.agentConfig.mode}. Administrator access: ${cfg.admin.enabled ? "enabled" : "disabled"}.`];
  if (cfgError) lines.push(`WARNING: ${cfgError} (using the last good configuration).`);
  const names = Object.keys(servers());
  lines.push(names.length ? "Servers:" : "No servers configured.");
  for (const n of names) {
    const d = describeForUi(n, servers()[n]);
    lines.push(`- ${n} [${d.kind}${isApproved(n, servers()[n]) ? "" : ", NOT APPROVED"}${running.has(n) ? ", running" : ""}] ${maskedCommandLine(servers()[n])}${d.envKeys.length ? `  env keys: ${d.envKeys.join(", ")}` : ""}`);
  }
  const prof = Object.entries(cfg.profiles).map(([k, v]) => `${k}: ${(v.alwaysVisible ?? []).join(", ") || "(none)"}`);
  lines.push(`Always-visible profiles: ${prof.length ? prof.join(" | ") : "(none)"}`);
  const pending = listProposals();
  if (pending.length) lines.push(`${pending.length} proposal(s) waiting for a human: ${pending.map((p) => `${p.action} ${p.name}`).join(", ")}.`);
  return lines.join("\n");
}

function sanitizeName(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 32) || "server";
}

let lastPanelOpen = 0;
function openPanel() {
  if (Date.now() - lastPanelOpen < 30000) return 'The panel was opened a moment ago: look for the window titled "Toolbox".';
  lastPanelOpen = Date.now();
  const script = path.join(ROOT, "ui", "server.mjs");
  if (!fs.existsSync(script)) return "The panel is not available in this installation.";
  const child = spawn(process.execPath, [script, "--open"], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
  return "Opening the toolbox panel (a window titled \"Toolbox\"). Humans approve proposals there.";
}

async function configure(args) {
  reloadConfig();
  const client = clientName();
  const asText = (r) => text(`${r.message}${r.warnings?.length ? `\nWarnings: ${r.warnings.join("; ")}` : ""}${r.proposalId ? `\nProposal id: ${r.proposalId}` : ""}`);
  switch (args.action) {
    case "view": return text(viewConfig());
    case "guide": {
      const f = path.join(ROOT, "docs", "AGENT-SETUP.md");
      return text(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "The setup guide is missing from this installation.");
    }
    case "import_candidates": {
      const c = discoverCandidates();
      return text(c.length
        ? `Servers found in other clients (secret VALUES are hidden; ask to import by id):\n${JSON.stringify(c, null, 2)}`
        : "No MCP servers found in the known client configuration files (Claude Code, Claude Desktop, Codex).");
    }
    case "import_server": {
      const cand = getCandidateDefinition(String(args.candidate_id ?? ""));
      if (!cand) return text("Unknown candidate_id. Call import_candidates first.", true);
      const name = sanitizeName(args.name || cand.name);
      const definition = { ...cand.def };
      if (typeof args.description === "string" && args.description.trim()) definition.description = args.description; // part of what the human approves
      return asText(ops.setServer({ name, definition, actor: "agent", client }));
    }
    case "add_server": case "update_server": {
      if (!args.name) return text("`name` is required.", true);
      if (args.action === "update_server" && !servers()[args.name]) return text(`unknown server "${args.name}"`, true);
      if (args.action === "add_server" && servers()[args.name]) return text(`"${args.name}" already exists: use update_server.`, true);
      return asText(ops.setServer({ name: args.name, definition: args.definition ?? {}, actor: "agent", client }));
    }
    case "remove_server": {
      const r = ops.removeServer({ name: args.name, actor: "agent", client });
      await disable(args.name, "removed");
      return asText(r);
    }
    case "set_profile": return asText(ops.setProfile({ profileClient: args.client, alwaysVisible: args.always_visible ?? [], actor: "agent", client }));
    case "set_language": return asText(ops.setLanguage({ language: args.language ?? null, actor: "agent", client }));
    case "refresh_cache": {
      const def = servers()[args.name];
      if (!def) return text(`unknown server "${args.name}"`, true);
      if (!isApproved(args.name, def)) return text(`"${args.name}" is not approved yet: a human must approve it in the panel first.`, true);
      const n = running.has(args.name) ? (writeCache(args.name, running.get(args.name).tools), running.get(args.name).tools.length) : await refreshCache(args.name, def);
      return text(`Cache for ${args.name}: ${n} tools.`);
    }
    case "open_panel": return text(openPanel());
    default: return text(`unknown action "${args.action}"`, true);
  }
}

// ---------- request handler ----------
let calls = 0, lastActivity = Date.now(), adminPending = 0;
const startedAt = Date.now();

server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  let { name, arguments: args = {} } = req.params;
  reloadConfig();
  try {
    switch (name) {
      case "toolbox_list": {
        if (args.name) {
          const d = servers()[args.name];
          if (!d) return text(`unknown server "${args.name}". Available: ${Object.keys(servers()).join(", ") || "(none)"}`, true);
          const tools = running.get(args.name)?.tools.map((t) => t.exposed) ?? (readCache(args.name) ?? []).map((t) => exposedName(args.name, t.original));
          return text([`${args.name}: ${running.has(args.name) ? "RUNNING" : "off"}${isApproved(args.name, d) ? "" : " (NOT APPROVED yet)"}`, shownDescription(args.name, d), "", tools.length ? `Tools (${tools.length}):\n${tools.join(", ")}` : "Tools: not cached yet (enable it once, or use toolbox_configure refresh_cache)."].join("\n"));
        }
        const lines = Object.entries(servers()).map(([n, d]) => `${n}: ${running.has(n) ? `RUNNING (${running.get(n).tools.length} tools)` : "off"}${isApproved(n, d) ? "" : " (NOT APPROVED yet)"} - ${shownDescription(n, d)}`);
        return text(`${cfgError ? `WARNING: ${cfgError}\n` : ""}${lines.join("\n") || 'No servers configured. Call toolbox_configure with action "guide".'}`);
      }
      case "toolbox_enable": {
        const was = running.has(args.name);
        const e = await enable(args.name);
        const parts = [`${args.name} ${was ? "was already running" : "started"}. Tools:`, ...e.tools.map((t) => `- ${t.exposed}: ${firstLine(t.def.description)}`)];
        if (e.instructions) parts.push("", `Instructions from ${args.name}:`, e.instructions);
        return text(parts.join("\n"));
      }
      case "toolbox_disable": return text((await disable(args.name)) ? `${args.name} stopped.` : `${args.name} was not running.`);
      case "toolbox_configure": return await configure(args);
      case "admin_run": case "admin_result": {
        if (!cfg.admin.enabled) return text("Administrator access is switched off in this toolbox. Only a human can turn it on (panel > Admin).", true);
        if (name === "admin_result") return admin.result(args);
        adminPending++; touch(false);
        logEvent({ type: "admin", client: clientName(), detail: "administrator request" }); // the command text lives only in the admin audit log
        try {
          const r = await admin.run(args, { signal: extra?.signal, client: clientName() });
          logEvent({ type: "admin", client: clientName(), ok: !r.isError, detail: r.content[0].text.split("\n")[0].slice(0, 120) });
          return r;
        } finally { adminPending--; touch(false); }
      }
    }
    return await callChild(name, args, extra, req);
  } catch (e) {
    return text(String(e.message || e), true);
  }
});

async function callChild(toolName, args, extra, req) {
  let target = null, entry = null;
  for (const [srv, e] of running) { const t = e.tools.find((x) => x.exposed === toolName); if (t) { target = { srv, t }; entry = e; break; } }
  if (!target) { // an "always visible" server that is not running yet: start it, then forward
    for (const srv of alwaysVisible()) {
      if (running.has(srv) || !servers()[srv]) continue;
      const cached = (readCache(srv) ?? []).find((x) => exposedName(srv, x.original) === toolName);
      if (!cached) continue;
      entry = await enable(srv, "first call");
      target = { srv, t: { original: cached.original } };
      break;
    }
  }
  if (!target) return text(`Unknown tool or the server is off: ${toolName}. Use toolbox_enable.`, true);
  entry.inflight++; entry.lastUse = Date.now(); touch(true);
  const t0 = Date.now();
  const progressToken = req.params._meta?.progressToken;
  try {
    const r = await entry.client.callTool({ name: target.t.original, arguments: args }, undefined, {
      timeout: 600000, resetTimeoutOnProgress: true, signal: extra?.signal,
      onprogress: progressToken !== undefined ? (p) => { extra.sendNotification({ method: "notifications/progress", params: { progressToken, ...p } }).catch(() => {}); } : undefined,
    });
    logEvent({ type: "call", client: clientName(), server: target.srv, tool: target.t.original, ms: Date.now() - t0, ok: !r.isError });
    return r;
  } catch (e) {
    logEvent({ type: "call", client: clientName(), server: target.srv, tool: target.t.original, ms: Date.now() - t0, ok: false, detail: String(e.message).slice(0, 120) });
    throw e;
  } finally { entry.inflight--; entry.lastUse = Date.now(); }
}

// ---------- session state, panel/tray control, idle shutdown ----------
function touch(isCall) { if (isCall) calls++; lastActivity = Date.now(); publishState(); }

function publishState() {
  const info = server.getClientVersion?.() || {};
  writeState({
    pid: process.pid, client: clientName(), version: info.version || "", cwd: process.cwd(), startedAt, lastActivity, calls,
    adminPending: adminPending > 0,
    servers: Object.fromEntries(Object.keys(servers()).map((n) => [n, running.has(n)])),
    children: [...running].filter(([, e]) => e.pid).map(([name, e]) => ({ name, pid: e.pid, spawnedAt: e.spawnedAt })),
  });
}

let lastVisibleKey = "";
function visibleKey() { return JSON.stringify([cfg.admin.enabled, [...alwaysVisible()].sort(), Object.keys(servers()).sort(), [...running.keys()].sort()]); }
function announceChange() { lastVisibleKey = visibleKey(); server.sendToolListChanged().catch(() => {}); publishState(); }

setInterval(async () => {
  if (reloadConfig() || visibleKey() !== lastVisibleKey) {
    for (const n of [...running.keys()]) if (!servers()[n]) await disable(n, "removed from config");
    announceChange();
  }
  const cmd = takeControl();
  if (cmd?.action === "enable") await enable(cmd.name, "panel").catch((e) => log(e.message));
  if (cmd?.action === "disable") await disable(cmd.name, "panel");
  const now = Date.now();
  for (const [n, e] of running) {
    const min = idleMinutesOf(n);
    if (min > 0 && e.inflight === 0 && now - e.lastUse > min * 60000) { log(`${n} idle for ${min} min, stopping`); await disable(n, "idle"); }
  }
  for (const [n, d] of Object.entries(servers())) {
    if (d.autostart && !running.has(n) && !starting.has(n) && isApproved(n, d) && !autostartTried.has(n)) { autostartTried.add(n); enable(n, "autostart").catch((e) => log(e.message)); }
  }
}, 1000).unref();
const autostartTried = new Set();

function ensureTray() {
  if (process.platform !== "win32" || process.env.TOOLBOX_NO_TRAY) return;
  try { const pid = Number(fs.readFileSync(FILES.trayPid, "utf8")); if (pid) { process.kill(pid, 0); return; } } catch {}
  const script = path.join(ROOT, "windows", "tray.ps1");
  const launcher = path.join(ROOT, "windows", "tray-launch.vbs");
  if (!fs.existsSync(script) || !fs.existsSync(launcher)) return;
  // wscript + WMI: the tray process is born outside this process tree (survives it) and without flashing a window
  const child = spawn("wscript.exe", ["//B", "//Nologo", launcher, script, path.dirname(FILES.config), ROOT, process.execPath], { stdio: "ignore", windowsHide: true });
  child.on("error", (e) => log("tray failed:", e.message));
  child.unref();
}

let leaving = false;
async function shutdown() {
  if (leaving) return; leaving = true;
  logEvent({ type: "disconnected", client: clientName() });
  await Promise.allSettled([...running.keys()].map((n) => disable(n, "conversation ended")));
  removeState();
  process.exit(0);
}
process.on("SIGINT", shutdown); process.on("SIGTERM", shutdown);
process.stdin.on("end", shutdown); process.stdin.on("close", shutdown);

// ---------- command line helpers ----------
if (process.argv.includes("--refresh-cache")) {
  const only = process.argv.slice(process.argv.indexOf("--refresh-cache") + 1).filter((a) => !a.startsWith("--"));
  for (const n of only.length ? only : Object.keys(servers())) {
    try {
      if (!isApproved(n, servers()[n])) { console.log(`${n}: skipped (not approved)`); continue; }
      console.log(`${n}: ${await refreshCache(n, servers()[n])} tools cached`);
    } catch (e) { console.log(`${n}: FAILED - ${e.message}`); }
  }
  process.exit(0);
}

server.oninitialized = () => { logEvent({ type: "connected", client: clientName() }); publishState(); ensureTray(); setTimeout(cleanupOrphans, 2000).unref(); };
server.onclose = shutdown;
await server.connect(new StdioServerTransport());
lastVisibleKey = visibleKey();
