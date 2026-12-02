// Gateway side of administrator access, driven by a FAKE helper (no Windows, no elevation, no dialogs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sleep, startToolbox, tempDir, textOf, waitFor, writeConfig } from "./helpers.mjs";

function setup() {
  const home = tempDir();
  const adminDir = tempDir("toolbox-admin-");
  fs.mkdirSync(path.join(adminDir, "pending")); fs.mkdirSync(path.join(adminDir, "results"));
  writeConfig(home, { admin: { enabled: true }, servers: {} });
  return { home, adminDir, pending: path.join(adminDir, "pending"), results: path.join(adminDir, "results") };
}

const goodArgs = (extra = {}) => ({
  command: "whoami", reason: "Test: print the user name to check the plumbing.",
  impact: "none, instant", worst_case: "none", undo: "nothing to undo", writes: "nothing", ...extra,
});

/** A fake helper: answers every request in `pending` with `answer(request)` (or leaves it unanswered). */
function fakeHelper(dirs, answer) {
  const seen = new Set();
  const timer = setInterval(() => {
    for (const f of fs.readdirSync(dirs.pending).filter((n) => n.endsWith(".json"))) {
      if (seen.has(f)) continue;
      seen.add(f);
      const req = JSON.parse(fs.readFileSync(path.join(dirs.pending, f), "utf8"));
      fs.writeFileSync(path.join(dirs.results, `${req.id}.seen`), "");
      const res = answer(req, dirs);
      if (res) fs.writeFileSync(path.join(dirs.results, `${req.id}.json`), JSON.stringify({ id: req.id, hash: "abcd1234abcd1234", ...res }));
    }
  }, 100);
  return () => clearInterval(timer);
}

test("admin tools are absent unless a human enabled them", async () => {
  const home = tempDir();
  writeConfig(home, { servers: {} });
  const tb = await startToolbox({ home });
  try {
    assert.ok(!(await tb.tools()).some((n) => n.startsWith("admin_")));
    const r = await tb.call("admin_run", goodArgs());
    assert.equal(!!r.isError, true);
    assert.match(textOf(r), /switched off/);
  } finally { await tb.close(); }
});

test("declared impact fields are mandatory and the real worst case must be described", async () => {
  const d = setup();
  const tb = await startToolbox({ home: d.home, env: { TOOLBOX_ADMIN_DIR: d.adminDir } });
  try {
    assert.ok((await tb.tools()).includes("admin_run"));
    const r = await tb.call("admin_run", { command: "whoami", reason: "A perfectly fine reason here." });
    assert.equal(!!r.isError, true);
    assert.match(textOf(r), /required fields are missing/);
    assert.match(textOf(r), /worst_case/);
    assert.equal(fs.readdirSync(d.pending).length, 0, "an invalid request must not even reach the helper");
    const short = await tb.call("admin_run", goodArgs({ impact: "-" }));
    assert.match(textOf(short), /required fields are missing/);
  } finally { await tb.close(); }
});

test("permitted: the output comes back; denied: nothing runs and the agent is told not to retry", async () => {
  const d = setup();
  const stop = fakeHelper(d, (req) => req.command === "whoami"
    ? { decision: "permitted", exitCode: 0, output: "test-user\n", durationMs: 120 }
    : { decision: "denied" });
  const tb = await startToolbox({ home: d.home, env: { TOOLBOX_ADMIN_DIR: d.adminDir } });
  try {
    const ok = await tb.call("admin_run", goodArgs());
    assert.match(textOf(ok), /Executed as administrator/);
    assert.match(textOf(ok), /test-user/);
    const no = await tb.call("admin_run", goodArgs({ command: "bcdedit /enum" }));
    assert.equal(!!no.isError, true);
    assert.match(textOf(no), /DENIED/);
    assert.match(textOf(no), /do not repeat|Do not repeat/i);
    const list = await tb.call("admin_result");
    assert.match(textOf(list), /permitted/);
    assert.match(textOf(list), /denied/);
  } finally { stop(); await tb.close(); }
});

test("the request carries what the helper needs and nothing is left behind", async () => {
  const d = setup();
  let captured;
  const stop = fakeHelper(d, (req) => { captured = req; return { decision: "permitted", exitCode: 0, output: "ok" }; });
  const tb = await startToolbox({ home: d.home, clientName: "codex-mcp-client", env: { TOOLBOX_ADMIN_DIR: d.adminDir } });
  try {
    await tb.call("admin_run", goodArgs({ write_limit_gb: 0.5, shell: "cmd", timeout_sec: 30 }));
    assert.equal(captured.client, "Codex");
    assert.equal(captured.shell, "cmd");
    assert.equal(captured.writeLimitGb, 0.5);
    assert.equal(captured.timeoutSec, 30);
    assert.equal(captured.declared.worstCase, "none");
    assert.equal(captured.cwd, undefined, "no working directory is ever sent: the helper always runs in System32");
    assert.deepEqual(fs.readdirSync(d.pending), [], "the request file is removed afterwards");
  } finally { stop(); await tb.close(); }
});

test("cancelling a call withdraws the pending request (the dialog closes by itself)", async () => {
  const d = setup();
  const tb = await startToolbox({ home: d.home, env: { TOOLBOX_ADMIN_DIR: d.adminDir } });
  try {
    const ac = new AbortController();
    const p = tb.call("admin_run", goodArgs(), { signal: ac.signal }).catch((e) => e);
    await waitFor(() => fs.readdirSync(d.pending).some((n) => n.endsWith(".json")));
    ac.abort();
    await p;
    await waitFor(() => fs.readdirSync(d.pending).filter((n) => n.endsWith(".json")).length === 0, 5000);
  } finally { await tb.close(); }
});

test("if the answer is late but the command was allowed, the agent is told NOT to repeat it", async () => {
  const d = setup();
  const stop = fakeHelper(d, (req, dirs) => { fs.writeFileSync(path.join(dirs.results, `${req.id}.running`), ""); return null; });
  const tb = await startToolbox({ home: d.home, env: { TOOLBOX_ADMIN_DIR: d.adminDir, TOOLBOX_ADMIN_WAIT_SEC: "2" } });
  try {
    const r = await tb.call("admin_run", goodArgs());
    assert.equal(!!r.isError, true);
    assert.match(textOf(r), /UNKNOWN STATE/);
    assert.match(textOf(r), /Do NOT repeat/);
  } finally { stop(); await tb.close(); }
});

test("without the helper installed the agent gets a clear message", async () => {
  const home = tempDir();
  writeConfig(home, { admin: { enabled: true }, servers: {} });
  const tb = await startToolbox({ home, env: { TOOLBOX_ADMIN_DIR: path.join(tempDir(), "missing") } });
  try {
    const r = await tb.call("admin_run", goodArgs());
    assert.match(textOf(r), /not installed/);
  } finally { await tb.close(); }
});
