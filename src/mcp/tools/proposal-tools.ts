import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UpdateProposalSchema } from "../../domain/schemas.js";
import { ProposalStore } from "../../proposal/proposal-store.js";
import { absolutePathSchema, errorResult, successResult } from "../register-tools.js";

export function registerProposalTools(server: McpServer): void {
  server.registerTool(
    "research_proposal_create",
    {
      title: "Create update proposal",
      description: "Create a pending long-term research state proposal without mutating an active Claim.",
      inputSchema: { projectRoot: absolutePathSchema, projectId: z.string().min(1), proposal: z.record(z.string(), z.unknown()) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ projectRoot, projectId, proposal }) => {
      try {
        const created = await new ProposalStore({ root: projectRoot, projectId }).create(UpdateProposalSchema.parse(proposal));
        return successResult({ proposalId: created.id, status: created.status, targetObjectId: created.targetObjectId, pointer: `proposals/pending/${created.id}.md` });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_proposal_review",
    {
      title: "Review update proposal",
      description: "Accept, modify, reject, or defer a proposal through the confirmation-gated state machine.",
      inputSchema: {
        projectRoot: absolutePathSchema,
        projectId: z.string().min(1),
        proposalId: z.string().min(1),
        decision: z.enum(["accept", "modify", "reject", "defer"]),
        rationale: z.string().optional(),
        modifiedAfter: z.record(z.string(), z.unknown()).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ projectRoot, projectId, proposalId, decision, rationale, modifiedAfter }) => {
      try {
        const reviewed = await new ProposalStore({ root: projectRoot, projectId }).review(proposalId, decision, {
          rationale,
          modifiedAfter: modifiedAfter ? (await import("../../domain/schemas.js")).ClaimSchema.parse(modifiedAfter) : undefined
        });
        return successResult({ proposalId: reviewed.object.id, status: reviewed.object.status, targetObjectId: reviewed.object.targetObjectId, reviewedAt: reviewed.object.reviewedAt });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
