// Shared helpers for the tests: isolated HOME folders and a real MCP client talking to a real toolbox process.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
const src = (f) => pathToFileURL(path.join(ROOT, "src", f)).href;
export const ECHO_SERVER = path.join(here, "fixtures", "echo-server.mjs");

export function tempDir(prefix = "toolbox-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Writes a toolbox.json and, unless { approve: false }, approves its servers (as a human would in the panel).
 * The approval runs in a child process so that this helper never imports modules bound to the data folder.
 */
export function writeConfig(home, config, { approve = true } = {}) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "toolbox.json"), JSON.stringify(config, null, 2));
  if (!approve || !Object.keys(config.servers ?? {}).length) return;
  const code = `const { loadConfig } = await import(${JSON.stringify(src("config.mjs"))});
    const a = await import(${JSON.stringify(src("approvals.mjs"))});
    for (const [n, d] of Object.entries(loadConfig().config.servers)) a.approve(n, d, "human");`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TOOLBOX_HOME: home }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`could not approve the test servers: ${r.stderr}`);
}

export const echoServerDef = (extra = {}) => ({ description: "Fixture server", command: process.execPath, args: [ECHO_SERVER], ...extra });

/** Starts a toolbox process. Returns { client, changes(), close() }. */
export async function startToolbox({ home, clientName = "claude-code-test", env = {} }) {
  const client = new Client({ name: clientName, version: "0" });
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes++; });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, "toolbox.mjs")],
    env: { ...process.env, TOOLBOX_HOME: home, TOOLBOX_NO_TRAY: "1", TOOLBOX_NO_TASK_TRIGGER: "1", ...env },
    stderr: "pipe",
  }));
  return {
    client,
    changes: () => changes,
    tools: async () => (await client.listTools()).tools.map((t) => t.name),
    call: async (name, args = {}, opts) => client.callTool({ name, arguments: args }, undefined, { timeout: 60000, ...opts }),
    close: async () => { try { await client.close(); } catch {} },
  };
}

export const textOf = (r) => r.content.map((c) => c.text).join("\n");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, ms = 8000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); }
  throw new Error("waitFor timed out");
}
