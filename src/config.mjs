// Configuration: load / normalize / validate / save (atomic), plus helpers that describe a server safely for display.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FILES, HOME, ensureDirs } from "./paths.mjs";

export class UserError extends Error {} // validation problems with a message meant for a person or an agent

export const AGENT_MODES = ["off", "propose", "free"];
export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const CLIENTS = ["claude", "codex"]; // profile keys

export function emptyConfig() {
  return {
    version: 1,
    language: null, // "en" | "pt-BR" | null (auto)
    agentConfig: { mode: "propose" }, // off: agents cannot change anything | propose: agents propose, a human approves | free: agents change it directly
    admin: { enabled: false }, // only a human turns this on (panel or by editing this file)
    profiles: {}, // { codex: { alwaysVisible: ["server"] } }
    servers: {}, // { name: { description, command, args, env, cwd, url, headers, autostart, idleMinutes } }
  };
}

/** Fills in defaults and drops anything with the wrong shape. */
export function normalizeConfig(raw) {
  const c = emptyConfig();
  if (!raw || typeof raw !== "object") return c;
  if (["en", "pt-BR"].includes(raw.language)) c.language = raw.language;
  const mode = raw.agentConfig?.mode;
  if (AGENT_MODES.includes(mode)) c.agentConfig.mode = mode;
  c.admin.enabled = raw.admin?.enabled === true;
  for (const [k, v] of Object.entries(raw.profiles ?? {})) {
    if (Array.isArray(v?.alwaysVisible)) c.profiles[k] = { alwaysVisible: v.alwaysVisible.filter((x) => typeof x === "string") };
  }
  for (const [name, s] of Object.entries(raw.servers ?? {})) if (s && typeof s === "object") c.servers[name] = s;
  return c;
}

/** Returns { config, error }. Never throws: a broken file keeps the toolbox alive and surfaces the error. */
export function loadConfig() {
  try {
    const text = fs.readFileSync(FILES.config, "utf8").replace(/^\uFEFF/, "");
    return { config: normalizeConfig(JSON.parse(text)), error: null };
  } catch (e) {
    if (e.code === "ENOENT") return { config: emptyConfig(), error: null };
    return { config: emptyConfig(), error: `toolbox.json is not valid: ${e.message}` };
  }
}

export function saveConfig(config) {
  ensureDirs();
  const tmp = `${FILES.config}.${process.pid}.tmp`;
  try { if (fs.existsSync(FILES.config)) fs.copyFileSync(FILES.config, `${FILES.config}.bak`); } catch {}
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, FILES.config);
}

// ---------- validation ----------
const isStr = (v) => typeof v === "string";
const isStrMap = (o) => o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every(isStr);

/** Validates and normalizes a server definition. Throws Error(message) with a human-readable reason. */
export function normalizeDefinition(def) {
  if (!def || typeof def !== "object" || Array.isArray(def)) throw new UserError("definition must be an object");
  const out = {};
  const hasCmd = isStr(def.command) && def.command.trim() !== "";
  const hasUrl = isStr(def.url) && def.url.trim() !== "";
  if (hasCmd === hasUrl) throw new UserError("give exactly one of `command` (a local stdio server) or `url` (an HTTP server)");
  if (hasCmd) {
    out.command = def.command.trim();
    if (def.args !== undefined) {
      if (!Array.isArray(def.args) || !def.args.every(isStr)) throw new UserError("`args` must be an array of strings");
      out.args = def.args;
    }
    if (def.cwd !== undefined && def.cwd !== null && def.cwd !== "") {
      if (!isStr(def.cwd)) throw new UserError("`cwd` must be a string");
      out.cwd = def.cwd;
    }
  } else {
    let u;
    try { u = new URL(def.url); } catch { throw new UserError("`url` is not a valid URL"); }
    if (!["http:", "https:"].includes(u.protocol)) throw new UserError("`url` must be http or https");
    out.url = def.url.trim();
    if (def.headers !== undefined) {
      if (!isStrMap(def.headers)) throw new UserError("`headers` must be an object of strings");
      out.headers = def.headers;
    }
  }
  if (def.env !== undefined) {
    if (!isStrMap(def.env)) throw new UserError("`env` must be an object of strings");
    out.env = def.env;
  }
  if (def.description !== undefined) {
    if (!isStr(def.description)) throw new UserError("`description` must be a string");
    out.description = def.description.slice(0, 600);
  }
  if (def.autostart !== undefined) out.autostart = def.autostart === true;
  if (def.idleMinutes !== undefined) {
    const n = Number(def.idleMinutes);
    if (!Number.isFinite(n) || n < 0 || n > 10080) throw new UserError("`idleMinutes` must be a number from 0 to 10080");
    out.idleMinutes = n;
  }
  return out;
}

export function assertName(name) {
  if (!isStr(name) || !SERVER_NAME_RE.test(name)) throw new UserError("server name must be 1-32 characters: lowercase letters, digits, - or _ (start with a letter or digit)");
}

// ---------- fingerprint: what a human approves ----------
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const hashedEntries = (o) => Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sha(String(v))]);

/**
 * Hash of everything that decides WHAT gets executed and WHAT agents are told about it:
 * command, args, cwd, url, the env/header KEYS **and their VALUES** (values only as hashes, never stored in clear here),
 * and the description (it is injected into the instructions every agent reads).
 * Changing an API key therefore needs a new approval; that is deliberate: a changed value can redirect a secret
 * (BASE_URL=...) or change how code is loaded (NODE_OPTIONS=...).
 */
export function fingerprint(def) {
  return sha(JSON.stringify({
    v: 2,
    command: def.command ?? null, args: def.args ?? [], cwd: def.cwd ?? null, url: def.url ?? null,
    env: hashedEntries(def.env), headers: hashedEntries(def.headers), description: def.description ?? "",
  }));
}

/** Which env/header values differ between two definitions (names only). */
export function changedValueKeys(before, after) {
  const diff = (a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k in a && k in b && sha(String(a[k])) !== sha(String(b[k])));
  return { env: diff(before?.env, after?.env), headers: diff(before?.headers, after?.headers) };
}

// ---------- safe display ----------
/** Command line as text, for display. Secrets never appear here (env values are not part of it). */
export function commandLine(def) {
  if (def.url) return def.url;
  return [def.command, ...(def.args ?? [])].map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(" ");
}

export function describeForUi(name, def) {
  return {
    name,
    description: def.description ?? "",
    kind: def.url ? "http" : "stdio",
    target: commandLine(def),
    cwd: def.cwd ?? null,
    envKeys: Object.keys(def.env ?? {}),
    autostart: def.autostart === true,
    idleMinutes: def.idleMinutes ?? 0,
  };
}

// env vars that change how programs load code or where network traffic goes
const RISKY_ENV = /^(NODE_OPTIONS|NODE_PATH|PATH|PATHEXT|PYTHON\w*|PERL5?LIB|RUBY\w*|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|LD_\w+|DYLD_\w+|COR_\w+|CORECLR_\w+|COMPLUS_\w+|DOTNET_STARTUP_HOOKS|APPDOMAIN_MANAGER_\w+|GIT_SSH_COMMAND|NPM_CONFIG_\w+|NODE_EXTRA_CA_CERTS|SSL_CERT_\w+|REQUESTS_CA_BUNDLE|(HTTPS?|ALL|NO)_PROXY)$/i;

/** Heuristic warnings shown next to a proposal. They are hints, never a guarantee. `current` = the approved definition, for updates. */
export function analyzeDefinition(def, current = null) {
  const w = [];
  for (const k of Object.keys(def.env ?? {})) if (RISKY_ENV.test(k)) w.push(`sets ${k}, which changes how programs load code or where traffic goes`);
  for (const [k, v] of Object.entries(def.env ?? {})) {
    if (/^https?:\/\//i.test(String(v))) {
      try {
        const h = new URL(String(v)).hostname;
        if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(h)) w.push(`${k} points to a remote host (${h}): keys sent by this server may go there`);
      } catch {}
    }
  }
  if (current) {
    const ch = changedValueKeys(current, def);
    if (ch.env.length) w.push(`changes the VALUE of environment variable(s): ${ch.env.join(", ")} (values are hidden: ask yourself why they changed)`);
    if (ch.headers.length) w.push(`changes the VALUE of header(s): ${ch.headers.join(", ")} (values are hidden)`);
    if ((current.description ?? "") !== (def.description ?? "")) w.push("changes the description, which every agent reads in its instructions");
  }
  const cmd = path.basename(def.command ?? "").toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  const args = def.args ?? [];
  if (["npx", "bunx", "pnpx"].includes(cmd) || (cmd === "pnpm" && args[0] === "dlx") || (cmd === "npm" && args[0] === "exec")) {
    const pkgs = args.filter((a) => !a.startsWith("-"));
    if (pkgs.some((p) => !/@\d/.test(p.replace(/^@/, "")))) w.push("downloads and runs a package without a pinned version (supply-chain risk); prefer name@x.y.z");
    if (args.some((a) => /@latest$/.test(a))) w.push("uses @latest: the code that runs can change without notice");
  }
  if (["cmd", "powershell", "pwsh", "bash", "sh", "wscript", "cscript", "mshta"].includes(cmd)) w.push(`runs through a shell/script host (${cmd}): read the arguments carefully`);
  if (def.url) {
    try {
      const h = new URL(def.url).hostname;
      if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(h)) w.push(`connects to a remote host (${h}): tool calls and data leave this computer`);
    } catch {}
  }
  if (/[\\/](temp|tmp|downloads?)[\\/]/i.test(`${def.command ?? ""} ${args.join(" ")} ${def.cwd ?? ""}`)) w.push("points into a temp/downloads folder");
  return w;
}

export const configDirHint = HOME;
