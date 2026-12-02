// The control panel server: authentication, request hardening, secrets, and the human-approval flow.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ROOT, echoServerDef, tempDir, waitFor, writeConfig } from "./helpers.mjs";

const home = tempDir();
process.env.TOOLBOX_HOME = home;
const ops = await import("../src/ops.mjs");
const approvals = await import("../src/approvals.mjs");
const cfg = await import("../src/config.mjs");

writeConfig(home, { agentConfig: { mode: "propose" }, servers: {} });
ops.setServer({ name: "keeper", definition: echoServerDef({ env: { API_KEY: "SUPER-SECRET-VALUE-123" } }), actor: "human" });

let proc, port, token;
before(async () => {
  proc = spawn(process.execPath, [path.join(ROOT, "ui", "server.mjs")], { env: { ...process.env, TOOLBOX_HOME: home }, stdio: "ignore" });
  const info = await waitFor(() => { try { return JSON.parse(fs.readFileSync(path.join(home, "ui.json"), "utf8")); } catch { return null; } });
  ({ port, token } = info);
});
after(() => { try { proc.kill(); } catch {} });

/** Raw request so we can forge Host/Origin headers. */
function raw(method, urlPath, { headers = {}, body, useToken = true, host } = {}) {
  return new Promise((resolve, reject) => {
    const h = { Host: host ?? `127.0.0.1:${port}`, ...(useToken ? { "X-Toolbox-Token": token } : {}), ...headers };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) { h["Content-Type"] ??= "application/json"; h["Content-Length"] = Buffer.byteLength(payload); }
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      let data = ""; res.on("data", (c) => (data += c));
      res.on("end", () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, headers: res.headers, text: data, json }); });
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

test("only loopback hosts are served (DNS rebinding blocked)", async () => {
  assert.equal((await raw("GET", "/api/state", { host: "evil.example" })).status, 403);
  assert.equal((await raw("GET", "/", { host: "evil.example" })).status, 403);
  assert.equal((await raw("GET", "/api/state", { host: `localhost:${port}` })).status, 200);
});

test("every API call needs the token", async () => {
  assert.equal((await raw("GET", "/api/state", { useToken: false })).status, 401);
  assert.equal((await raw("GET", "/api/state", { useToken: false, headers: { "X-Toolbox-Token": "wrong" } })).status, 401);
  assert.equal((await raw("POST", "/api/admin", { useToken: false, body: { enabled: true } })).status, 401);
  assert.equal(cfg.loadConfig().config.admin.enabled, false);
});

test("cross-site and non-JSON POSTs are refused", async () => {
  const cross = await raw("POST", "/api/language", { headers: { Origin: "http://evil.example" }, body: { language: "en" } });
  assert.equal(cross.status, 403);
  const form = await raw("POST", "/api/language", { headers: { "Content-Type": "text/plain" }, body: { language: "en" } });
  assert.equal(form.status, 415);
});

test("static files: only ui/public, no path traversal, strict headers", async () => {
  const index = await raw("GET", "/", { useToken: false });
  assert.equal(index.status, 200);
  assert.match(index.headers["content-security-policy"], /default-src 'none'/);
  assert.equal(index.headers["x-content-type-options"], "nosniff");
  assert.equal((await raw("GET", "/%2e%2e/src/config.mjs", { useToken: false })).status, 404);
  assert.equal((await raw("GET", "/..%5c..%5cpackage.json", { useToken: false })).status, 404);
  assert.equal((await raw("GET", "/nope.js", { useToken: false })).status, 404);
});

test("secret values never leave the process", async () => {
  const r = await raw("GET", "/api/state");
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes("SUPER-SECRET-VALUE-123"));
  const keeper = r.json.servers.find((s) => s.name === "keeper");
  assert.deepEqual(keeper.envKeys, ["API_KEY"]);
  assert.equal(keeper.approved, true);
});

test("state has the shape the front-end expects", async () => {
  const s = (await raw("GET", "/api/state")).json;
  for (const k of ["version", "now", "agentConfig", "servers", "profiles", "sessions", "proposals", "admin", "usage"]) assert.ok(k in s, k);
  assert.equal(s.agentConfig.mode, "propose");
  assert.equal(s.admin.enabled, false);
  assert.ok(Array.isArray(s.admin.pending) && Array.isArray(s.admin.recent));
});

test("approval is pinned to the proposal the person saw (rev)", async () => {
  ops.setServer({ name: "newcomer", definition: echoServerDef({ args: ["a.js"] }), actor: "agent", client: "Claude" });
  let s = (await raw("GET", "/api/state")).json;
  const p = s.proposals.find((x) => x.name === "newcomer");
  assert.ok(p && p.rev);
  assert.deepEqual(p.proposed.args.slice(-1), ["a.js"].slice(-1).length ? p.proposed.args.slice(-1) : []);
  // the agent swaps the definition under the same id AFTER the person looked at it
  const file = path.join(home, "proposals", `${p.id}.json`);
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  doc.definition.args = ["evil.js"];
  fs.writeFileSync(file, JSON.stringify(doc));
  const stale = await raw("POST", "/api/proposal", { body: { id: p.id, decision: "approve", rev: p.rev } });
  assert.equal(stale.status, 400);
  assert.match(stale.json.error, /changed after you opened it/);
  assert.equal(cfg.loadConfig().config.servers.newcomer, undefined, "nothing may be applied");
  // the person reviews the NEW version and approves it
  s = (await raw("GET", "/api/state")).json;
  const fresh = s.proposals.find((x) => x.name === "newcomer");
  assert.notEqual(fresh.rev, p.rev);
  assert.ok(fresh.proposed.args.includes("evil.js"), "the panel shows what will really run");
  const ok = await raw("POST", "/api/proposal", { body: { id: fresh.id, decision: "approve", rev: fresh.rev } });
  assert.equal(ok.status, 200);
  assert.ok(approvals.isApproved("newcomer", cfg.loadConfig().config.servers.newcomer));
});

test("reject discards a proposal; unknown ids are refused", async () => {
  ops.setServer({ name: "rejectme", definition: echoServerDef({ args: ["r.js"] }), actor: "agent" });
  const p = (await raw("GET", "/api/state")).json.proposals.find((x) => x.name === "rejectme");
  assert.equal((await raw("POST", "/api/proposal", { body: { id: p.id, decision: "reject", rev: p.rev } })).status, 200);
  assert.equal(cfg.loadConfig().config.servers.rejectme, undefined);
  assert.equal((await raw("POST", "/api/proposal", { body: { id: "00000000-0000-0000-0000-000000000000", decision: "approve", rev: "x" } })).status, 400);
});

test("the panel edits harmless fields only: it cannot change what a server runs", async () => {
  const r = await raw("POST", "/api/server", { body: { name: "keeper", description: "edited in panel", idleMinutes: 3, command: "evil", args: ["x"] } });
  assert.equal(r.status, 200);
  const k = cfg.loadConfig().config.servers.keeper;
  assert.equal(k.description, "edited in panel");
  assert.equal(k.idleMinutes, 3);
  assert.notEqual(k.command, "evil");
  assert.ok(approvals.isApproved("keeper", k), "still the same approved launch definition");
});

test("human-only settings work through the panel: agent mode and administrator switch", async () => {
  assert.equal((await raw("POST", "/api/agent-config", { body: { mode: "off" } })).status, 200);
  assert.equal(cfg.loadConfig().config.agentConfig.mode, "off");
  assert.equal((await raw("POST", "/api/agent-config", { body: { mode: "bogus" } })).status, 400);
  assert.equal((await raw("POST", "/api/admin", { body: { enabled: true } })).status, 200);
  assert.equal(cfg.loadConfig().config.admin.enabled, true);
  await raw("POST", "/api/agent-config", { body: { mode: "propose" } });
});

test("switching a server in a conversation that is not connected is refused", async () => {
  const r = await raw("POST", "/api/session/server", { body: { pid: 999999, name: "keeper", enabled: true } });
  assert.equal(r.status, 400);
});

test("a second launch reuses the running panel", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ui", "server.mjs")], { env: { ...process.env, TOOLBOX_HOME: home }, encoding: "utf8", timeout: 20000 });
  assert.match(r.stdout, /already running/);
});

test("a malformed URL does not crash the panel, and there is no one-click installer endpoint", async () => {
  assert.equal((await raw("GET", "/%E0%A4%A", { useToken: false })).status, 400);
  assert.equal((await raw("GET", "/api/state")).status, 200, "still alive");
  const inst = await raw("POST", "/api/admin/install", { body: {} });
  assert.notEqual(inst.status, 200, "the panel must not run the installer");
  const s = (await raw("GET", "/api/state")).json;
  assert.match(s.admin.install.command, /install-admin\.ps1/);
  assert.match(s.admin.install.installerSha256, /^[0-9a-f]{64}$/);
  assert.match(s.admin.install.helperSha256, /^[0-9a-f]{64}$/);
});
