import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { recordCorrection } from "../../corrections/store.js";
import { absolutePathSchema, errorResult, successResult } from "../register-tools.js";

export function registerContextAndCorrectionTools(server: McpServer): void {
  server.registerTool(
    "research_correction_record",
    {
      title: "Record project correction",
      description: "Persist a user reject/modify correction as a project rule and regression case.",
      inputSchema: {
        projectRoot: absolutePathSchema,
        action: z.enum(["reject", "modify"]),
        objectId: z.string().min(1),
        originalOutput: z.string().min(1),
        userChange: z.string().optional(),
        errorType: z.string().min(1),
        rootCauseCandidate: z.string().min(1),
        rationale: z.string().min(1)
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async (input) => {
      try {
        await recordCorrection({ ...input, createdAt: new Date().toISOString() });
        return successResult({ recorded: true, scope: "project", objectId: input.objectId });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
