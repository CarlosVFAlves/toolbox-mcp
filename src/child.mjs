// Connecting to the real MCP servers the toolbox manages (stdio or HTTP), their tool lists and the on-disk tool cache.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DIRS, ensureDirs } from "./paths.mjs";
import { VERSION } from "./version.mjs";

const MAX_LOG_BYTES = 1024 * 1024;

/** Public name of a child's tool: <server>__<tool>, at most 50 chars (the API limit is 64 including the "mcp__toolbox__" prefix). */
export function exposedName(server, tool) {
  const base = tool.startsWith(`${server}_`) ? tool.slice(server.length + 1) : tool;
  let name = `${server}__${base}`.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (name.length > 50) name = `${name.slice(0, 43)}_${crypto.createHash("sha1").update(name).digest("hex").slice(0, 6)}`;
  return name;
}

async function listAllTools(client, server) {
  const out = [];
  let cursor;
  do {
    const r = await client.listTools(cursor ? { cursor } : undefined);
    for (const t of r.tools) out.push({ exposed: exposedName(server, t.name), original: t.name, def: t });
    cursor = r.nextCursor;
  } while (cursor);
  return out;
}

/** Starts the server and returns { client, transport, tools, instructions, pid, spawnedAt }. The caller decides if it is approved. */
export async function connectChild(name, def) {
  ensureDirs();
  const spawnedAt = Date.now();
  const transport = def.url
    ? new StreamableHTTPClientTransport(new URL(def.url), def.headers ? { requestInit: { headers: def.headers } } : undefined)
    : new StdioClientTransport({ command: def.command, args: def.args ?? [], env: def.env, cwd: def.cwd, stderr: "pipe" });
  const client = new Client({ name: "toolbox", version: VERSION });
  try {
    await client.connect(transport, { timeout: 60000 });
    if (transport.stderr) {
      const logFile = path.join(DIRS.logs, `${name}.log`);
      try { if (fs.statSync(logFile).size > MAX_LOG_BYTES) fs.truncateSync(logFile, 0); } catch {}
      transport.stderr.pipe(fs.createWriteStream(logFile, { flags: "a" }));
    }
    const tools = await listAllTools(client, name);
    return { client, transport, tools, instructions: client.getInstructions() || "", pid: transport.pid ?? null, spawnedAt };
  } catch (e) {
    try { await client.close(); } catch {}
    throw new Error(`could not start "${name}": ${e.message}`);
  }
}

export { listAllTools };

// ---------- tool cache (lets clients that freeze their tool list, like Codex, see tools before the server runs) ----------
const cacheFile = (name) => path.join(DIRS.cache, `${name}.json`);

export function writeCache(name, tools) {
  try { ensureDirs(); fs.writeFileSync(cacheFile(name), JSON.stringify(tools.map((t) => ({ original: t.original, def: t.def })))); } catch {}
}

export function readCache(name) {
  try { return JSON.parse(fs.readFileSync(cacheFile(name), "utf8")); } catch { return null; }
}

/** Start the server once, store its tool list, stop it. Returns the tool count. */
export async function refreshCache(name, def) {
  const c = await connectChild(name, def);
  try { writeCache(name, c.tools); return c.tools.length; } finally { try { await c.client.close(); } catch {} }
}
