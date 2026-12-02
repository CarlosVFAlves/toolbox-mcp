// A tiny stdio MCP server used by the tests: tools `echo` and `slow`.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "echo-fixture", version: "1.0.0" }, { capabilities: { tools: {} }, instructions: "Fixture server: echo and slow." });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "echo", description: "Returns the text you send.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "slow", description: "Waits `ms` milliseconds.", inputSchema: { type: "object", properties: { ms: { type: "number" } }, required: ["ms"] } },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: a = {} } = req.params;
  if (name === "echo") return { content: [{ type: "text", text: `echo:${a.text}` }] };
  if (name === "slow") { await new Promise((r) => setTimeout(r, Number(a.ms) || 0)); return { content: [{ type: "text", text: "done" }] }; }
  return { isError: true, content: [{ type: "text", text: "unknown tool" }] };
});
await server.connect(new StdioServerTransport());
