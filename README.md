# mcp-stdio-bridge

A minimal relay that lets a **stdio-only MCP client** (Claude Desktop's local
`claude_desktop_config.json` only launches command servers) use an **MCP server over
Streamable HTTP** on a private network, with an optional bearer token.

```
Claude Desktop ──stdio──▶ mcp-stdio-bridge ──HTTP + Bearer──▶ http://outlook-mcp:3000/mcp
```

It is a pure message relay built on the official MCP TypeScript SDK transports
(`StdioServerTransport` ↔ `StreamableHTTPClientTransport`). It has no OAuth, stores
no tokens and doesn't rewrite messages. The one thing it adds is recording the
negotiated protocol version, so follow-up requests carry `MCP-Protocol-Version`.
The whole thing is `bridge.js`, about 100 lines.

## Configuration (environment only, so the token never shows on a command line)

| Variable | |
|---|---|
| `MCP_URL` | required, e.g. `http://outlook-mcp:3000/mcp` |
| `MCP_BEARER_TOKEN` | optional, sent as `Authorization: Bearer …` |
| `MCP_BRIDGE_DEBUG` | `1` logs each relayed message's method and id to stderr |

Errors are logged to stderr. A request that can't be delivered (server down, 401)
gets a JSON-RPC error back right away, so the client shows a clear failure instead
of hanging.

## Install

```bash
npm install -g github:ojaisnielsen/mcp-stdio-bridge#v0.1.0   # pin a tag or commit
```

## Claude Desktop config

```json
{
  "mcpServers": {
    "outlook": {
      "command": "mcp-stdio-bridge",
      "env": {
        "MCP_URL": "http://outlook-mcp:3000/mcp",
        "MCP_BEARER_TOKEN": "<token>"
      }
    }
  }
}
```

The server's key (`outlook`) sets the tool names Claude sees, e.g.
`mcp__remote-devices__outlook__*` in cloud scheduled tasks that use this computer.

## Tests

`npm test` runs end-to-end tests. A real SDK client spawns the bridge over stdio
and talks through it to an in-process Streamable HTTP server that checks a bearer
token. The tests cover initialize, tools/list and tools/call, a wrong token, an
unreachable server and missing config.
