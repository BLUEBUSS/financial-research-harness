import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerResearchTools } from "./register-tools.js";

export function createResearchServer(): McpServer {
  const server = new McpServer({ name: "research-core-mcp-server", version: "0.1.0" });
  registerResearchTools(server);
  return server;
}

export async function runResearchServer(): Promise<void> {
  const server = createResearchServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("research-core MCP server running via stdio");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runResearchServer();
}
