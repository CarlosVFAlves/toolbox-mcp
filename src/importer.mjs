// Finds MCP servers already configured in other clients so an agent can import them into the toolbox.
// Secrets are never returned to the agent: candidates list env KEY names only; `getCandidateDefinition` (used server-side by
// the import action) copies the real values straight into the toolbox config without showing them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = os.homedir();
const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");

export const CLIENT_FILES = {
  "claude-code": path.join(home, ".claude.json"),
  "claude-desktop": path.join(appData, "Claude", "claude_desktop_config.json"),
  codex: path.join(home, ".codex", "config.toml"),
};

// ---------- minimal TOML reader (only what Codex's [mcp_servers.*] tables need) ----------
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

function splitTop(s, sep) {
  const out = []; let depth = 0, q = null, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === "\\" && q === '"') { cur += s[++i] ?? ""; } else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === "[" || c === "{") depth++;
    if (c === "]" || c === "}") depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ""; } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function parseKey(k) { k = k.trim(); return k.startsWith('"') || k.startsWith("'") ? k.slice(1, -1) : k; }

function parseValue(v) {
  v = v.trim();
  if (v.startsWith('"')) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  if (v.startsWith("'")) return v.slice(1, -1);
  if (v.startsWith("[")) return splitTop(v.slice(1, -1), ",").map(parseValue);
  if (v.startsWith("{")) {
    const o = {};
    for (const part of splitTop(v.slice(1, -1), ",")) { const i = part.indexOf("="); if (i > 0) o[parseKey(part.slice(0, i))] = parseValue(part.slice(i + 1)); }
    return o;
  }
  if (v === "true") return true;
  if (v === "false") return false;
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
}

function splitDotted(s) {
  const out = []; let cur = "", q = null;
  for (const c of s) {
    if (q) { if (c === q) q = null; else cur += c; }
    else if (c === '"' || c === "'") q = c;
    else if (c === ".") { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

export function parseCodexServers(text) {
  const servers = {};
  let cur = null, sub = null;
  const lines = text.split(/\r?\n/).map(stripComment);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line) continue;
    const header = line.match(/^\[([^\[\]].*)\]$/);
    if (header) {
      const parts = splitDotted(header[1]);
      cur = null; sub = null;
      if (parts[0] === "mcp_servers" && parts.length >= 2) { cur = servers[parts[1]] ??= {}; sub = parts[2] ?? null; }
      continue;
    }
    if (!cur) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    let value = line.slice(eq + 1).trim();
    while (/^[\[{]/.test(value) && !balanced(value) && i + 1 < lines.length) value += " " + lines[++i].trim(); // multi-line arrays/tables
    const key = parseKey(line.slice(0, eq));
    if (sub) (cur[sub] ??= {})[key] = parseValue(value); else cur[key] = parseValue(value);
  }
  return servers;
}

function balanced(s) {
  let d = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === "[" || c === "{") d++;
    else if (c === "]" || c === "}") d--;
  }
  return d === 0;
}

// ---------- readers ----------
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { return null; }
}

function fromJsonServer(s) {
  const def = {};
  if (s.url) { def.url = s.url; if (s.headers && typeof s.headers === "object") def.headers = s.headers; }
  else if (s.command) {
    def.command = s.command;
    if (Array.isArray(s.args)) def.args = s.args.map(String);
    if (s.cwd) def.cwd = s.cwd;
  } else return null;
  if (s.env && typeof s.env === "object") def.env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, String(v)]));
  return def;
}

function fromCodexServer(s) {
  const def = {};
  if (s.url) { def.url = s.url; const h = s.http_headers ?? s.headers; if (h && typeof h === "object") def.headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k, String(v)])); }
  else if (s.command) { def.command = s.command; if (Array.isArray(s.args)) def.args = s.args.map(String); if (s.cwd) def.cwd = s.cwd; }
  else return null;
  if (s.env && typeof s.env === "object") def.env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, String(v)]));
  return def;
}

/** Every importable server, keyed by an id "<source>|<scope>|<name>". Values are the full definitions (with secrets). */
function collect() {
  const found = [];
  const cc = readJson(CLIENT_FILES["claude-code"]);
  if (cc) {
    for (const [name, s] of Object.entries(cc.mcpServers ?? {})) { const d = fromJsonServer(s); if (d) found.push({ source: "claude-code", scope: "user", name, def: d }); }
    for (const [proj, v] of Object.entries(cc.projects ?? {})) {
      for (const [name, s] of Object.entries(v?.mcpServers ?? {})) { const d = fromJsonServer(s); if (d) found.push({ source: "claude-code", scope: `project:${proj}`, name, def: d }); }
    }
  }
  const cd = readJson(CLIENT_FILES["claude-desktop"]);
  if (cd) for (const [name, s] of Object.entries(cd.mcpServers ?? {})) { const d = fromJsonServer(s); if (d) found.push({ source: "claude-desktop", scope: "user", name, def: d }); }
  try {
    const toml = parseCodexServers(fs.readFileSync(CLIENT_FILES.codex, "utf8"));
    for (const [name, s] of Object.entries(toml)) { const d = fromCodexServer(s); if (d) found.push({ source: "codex", scope: "user", name, def: d, disabled: s.enabled === false }); }
  } catch {}
  return found.filter((f) => f.name !== "toolbox");
}

const idOf = (f) => `${f.source}|${f.scope}|${f.name}`;

// ---------- redaction: secrets can hide in arguments and URLs, not only in env ----------
const SENSITIVE_NAME = /(key|token|secret|passw(or)?d|passwd|auth|credential|bearer|signature|sig)/i;

/** Masks values that look like secrets in an argument list: `--api-key=VALUE`, `--token VALUE`, long opaque tokens. */
export function redactArgs(args) {
  const out = [];
  let maskNext = false;
  for (const a of args) {
    if (maskNext) { out.push("***"); maskNext = false; continue; }
    const m = a.match(/^(-{1,2}[\w.-]+)=(.*)$/s);
    if (m) { out.push(SENSITIVE_NAME.test(m[1]) ? `${m[1]}=***` : redactText(a)); continue; }
    if (/^-{1,2}[\w.-]+$/.test(a) && SENSITIVE_NAME.test(a)) { out.push(a); maskNext = true; continue; }
    out.push(redactText(a));
  }
  return out;
}

/** Masks userinfo and sensitive query values in URLs, "Bearer x" and long hex/base64-looking tokens inside free text. */
export function redactText(s) {
  return String(s)
    .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(/([?&;][^=&\s]*?(?:key|token|secret|passw(?:or)?d|auth|sig|signature|credential)[^=&\s]*=)[^&\s]*/gi, "$1***")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer ***")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "***")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "***");
}

/** Safe to show to the agent: no env/header VALUES, and secret-looking parts of args/urls are masked. */
export function discoverCandidates() {
  return collect().map((f) => ({
    id: idOf(f),
    source: f.source,
    scope: f.scope,
    name: f.name,
    kind: f.def.url ? "http" : "stdio",
    command: f.def.command ?? null,
    args: redactArgs(f.def.args ?? []),
    url: f.def.url ? redactText(f.def.url) : null,
    cwd: f.def.cwd ?? null,
    envKeys: Object.keys(f.def.env ?? {}),
    headerKeys: Object.keys(f.def.headers ?? {}),
    disabledInClient: f.disabled === true,
  }));
}

/** Full definition including secrets, for server-side copying only. */
export function getCandidateDefinition(id) {
  const f = collect().find((x) => idOf(x) === id);
  return f ? { name: f.name, def: f.def } : null;
}
