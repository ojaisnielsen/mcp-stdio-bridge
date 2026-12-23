// End-to-end tests: an MCP client spawns the bridge over stdio (as Claude Desktop does)
// and talks through it to a real Streamable HTTP MCP server started in-process.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const BRIDGE = fileURLToPath(new URL("../bridge.js", import.meta.url));
const TOKEN = "s3cret-token";
let server;
let url;
const seenProtocolHeaders = [];

function makeMcpServer() {
  const mcp = new McpServer({ name: "test-server", version: "1.0.0" });
  mcp.tool("echo", { text: z.string() }, async ({ text }) => ({
    content: [{ type: "text", text: `echo: ${text}` }],
  }));
  return mcp;
}

before(async () => {
  // Stateless Streamable HTTP server with bearer auth, like outlook-mcp's HTTP mode.
  server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" }).end('{"error":"unauthorized"}');
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    if (req.headers["mcp-protocol-version"]) seenProtocolHeaders.push(req.headers["mcp-protocol-version"]);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const mcp = makeMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/mcp`;
});

after(() => new Promise((r) => server.close(r)));

function connect(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BRIDGE],
    env: { PATH: process.env.PATH, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  return { client, transport };
}

test("relays initialize, tools/list and tools/call", async () => {
  const { client, transport } = connect({ MCP_URL: url, MCP_BEARER_TOKEN: TOKEN });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["echo"]);
  const result = await client.callTool({ name: "echo", arguments: { text: "hi" } });
  assert.equal(result.content[0].text, "echo: hi");
  // After initialize, follow-up HTTP requests carry the negotiated protocol version.
  assert.ok(seenProtocolHeaders.length > 0, "MCP-Protocol-Version header was never sent");
  await client.close();
});

test("a wrong token fails fast with a clear error instead of hanging", async () => {
  const { client, transport } = connect({ MCP_URL: url, MCP_BEARER_TOKEN: "wrong" });
  await assert.rejects(client.connect(transport), /mcp-stdio-bridge|401|nauthorized/i);
  await client.close().catch(() => {});
});

test("an unreachable server fails fast with a clear error", async () => {
  const { client, transport } = connect({ MCP_URL: "http://127.0.0.1:9/mcp", MCP_BEARER_TOKEN: TOKEN });
  await assert.rejects(client.connect(transport), /mcp-stdio-bridge|ECONNREFUSED|fetch failed/i);
  await client.close().catch(() => {});
});

test("exits with an error when MCP_URL is missing", async () => {
  const { client, transport } = connect({});
  await assert.rejects(client.connect(transport));
  await client.close().catch(() => {});
});
