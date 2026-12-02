// The minimal TOML reader used to import Codex's [mcp_servers.*] tables.
import test from "node:test";
import assert from "node:assert/strict";
import { parseCodexServers, redactArgs, redactText } from "../src/importer.mjs";

const sample = `
model = "gpt-x"   # not a server

[mcp_servers.alpha]
command = 'C:\\Tools\\alpha.exe'
args = ["--stdio", "--flag=a b"]
enabled = true
env = { TOKEN = "s3cret", OTHER = "x" }   # inline table

[mcp_servers."beta one"]
url = "http://127.0.0.1:47821/mcp"

[mcp_servers.gamma]
command = "node"
args = [
  "server.js",
  "--port", "8080",
]

[mcp_servers.gamma.env]
KEY = "value with # hash"

[other_table]
x = 1
`;

test("parses commands, literal strings, arrays, inline tables, sub-tables and comments", () => {
  const s = parseCodexServers(sample);
  assert.deepEqual(Object.keys(s).sort(), ["alpha", "beta one", "gamma"]);
  assert.equal(s.alpha.command, "C:\\Tools\\alpha.exe");
  assert.deepEqual(s.alpha.args, ["--stdio", "--flag=a b"]);
  assert.deepEqual(s.alpha.env, { TOKEN: "s3cret", OTHER: "x" });
  assert.equal(s["beta one"].url, "http://127.0.0.1:47821/mcp");
  assert.deepEqual(s.gamma.args, ["server.js", "--port", "8080"]);
  assert.equal(s.gamma.env.KEY, "value with # hash");
});

test("secrets hiding in arguments and URLs are masked before an agent sees them", () => {
  assert.deepEqual(redactArgs(["--port", "8080", "--api-key=SUPERSECRETVALUE", "--token", "abc123", "--name", "ok"]), ["--port", "8080", "--api-key=***", "--token", "***", "--name", "ok"]);
  assert.equal(redactText("https://user:pa55@example.com/mcp?api_key=SECRET&x=1"), "https://***@example.com/mcp?api_key=***&x=1");
  assert.equal(redactText("Authorization: Bearer abcdefghijklmnop"), "Authorization: Bearer ***");
  assert.equal(redactText("0123456789abcdef0123456789abcdef01234567"), "***");
  assert.equal(redactText("plain text and C:\\path\\to\\server.js"), "plain text and C:\\path\\to\\server.js");
});
