// Entry point: start the MCP server over stdio.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createServer } from "./server.js";

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Never write to stdout — it is the transport. Startup log goes to stderr.
  console.error("[tickertape-mcp] server ready on stdio");
}

main().catch((err) => {
  console.error("[tickertape-mcp] fatal:", err);
  process.exit(1);
});
