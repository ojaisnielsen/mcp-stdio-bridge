#!/usr/bin/env node
// mcp-stdio-bridge: relay JSON-RPC messages between a stdio MCP client (e.g. Claude
// Desktop, which only launches local command servers) and a Streamable HTTP MCP
// server reachable on a private network, with an optional bearer token.
//
// It is a pure message relay built on the official MCP SDK transports: no OAuth, no
// token storage, no message rewriting. Configuration comes from the environment so
// the token never appears on a command line:
//   MCP_URL           required, e.g. http://outlook-mcp:3000/mcp
//   MCP_BEARER_TOKEN  optional; sent as "Authorization: Bearer <token>"
//   MCP_BRIDGE_DEBUG  optional; "1" logs every relayed message's method/id to stderr
//
// stdout carries the MCP protocol, so all logging goes to stderr.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const log = (...args) => console.error("[mcp-stdio-bridge]", ...args);
const debug = process.env.MCP_BRIDGE_DEBUG === "1" ? log : () => {};

function describe(msg) {
  if (msg && typeof msg === "object") {
    if ("method" in msg) return `${msg.method}${"id" in msg ? ` #${msg.id}` : ""}`;
    if ("id" in msg) return `${"error" in msg ? "error" : "result"} #${msg.id}`;
  }
  return "message";
}

export async function startBridge({
  url = process.env.MCP_URL,
  token = process.env.MCP_BEARER_TOKEN,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  if (!url) throw new Error("MCP_URL is not set");
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new Error(`MCP_URL is not a valid URL: ${url}`);
  }

  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const remote = new StreamableHTTPClientTransport(target, { requestInit: { headers } });
  const local = new StdioServerTransport(stdin, stdout);

  let closing = false;
  const shutdown = async (reason, code = 0) => {
    if (closing) return;
    closing = true;
    if (reason) log(reason);
    await Promise.allSettled([remote.close(), local.close()]);
    process.exitCode = code;
  };

  // Client -> server. When a request can't be delivered (server down, 401...), answer
  // it with a JSON-RPC error so the client reports a clear failure instead of hanging.
  local.onmessage = async (msg) => {
    debug("->", describe(msg));
    try {
      await remote.send(msg);
    } catch (err) {
      log(`forwarding ${describe(msg)} failed: ${err.message}`);
      if (msg && "id" in msg && "method" in msg) {
        await local
          .send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: `mcp-stdio-bridge: ${err.message}` } })
          .catch(() => {});
      }
    }
  };

  // Server -> client. Remember the negotiated protocol version so later HTTP requests
  // carry the MCP-Protocol-Version header, as the SDK's own Client would do.
  remote.onmessage = async (msg) => {
    debug("<-", describe(msg));
    const version = msg?.result?.protocolVersion;
    if (typeof version === "string" && typeof remote.setProtocolVersion === "function") {
      remote.setProtocolVersion(version);
    }
    try {
      await local.send(msg);
    } catch (err) {
      log(`delivering ${describe(msg)} to the client failed: ${err.message}`);
    }
  };

  remote.onerror = (err) => log(`remote error: ${err.message}`);
  local.onerror = (err) => log(`stdio error: ${err.message}`);
  // The client closing stdin is the normal way a stdio server is told to stop.
  local.onclose = () => shutdown("client closed stdin; exiting");
  stdin.on("end", () => shutdown("client closed stdin; exiting"));

  await remote.start();
  await local.start();
  log(`relaying stdio <-> ${target.origin}${target.pathname}${token ? " (bearer token set)" : ""}`);
  return { shutdown };
}

// Run when executed directly or through the npm bin symlink, not when imported (tests).
function isMain() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMain()) {
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
  startBridge().catch((err) => {
    log(err.message);
    process.exit(1);
  });
}
