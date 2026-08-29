import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerProjectTools } from "./tools/project-tools.js";
import { registerSourceTools } from "./tools/source-tools.js";
import { registerChangeTools } from "./tools/change-tools.js";
import { registerProposalTools } from "./tools/proposal-tools.js";
import { registerContextAndCorrectionTools } from "./tools/context-tools.js";

export const absolutePathSchema = z.string().min(1).refine(
  (value) => /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/"),
  "path must be absolute"
);

export function registerResearchTools(server: McpServer): void {
  registerProjectTools(server);
  registerSourceTools(server);
  registerChangeTools(server);
  registerProposalTools(server);
  registerContextAndCorrectionTools(server);
}

export function successResult<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data
  };
}

export function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : "unexpected research tool error";
  return {
    isError: true,
    content: [{ type: "text" as const, text: `Error: ${message}` }]
  };
}
