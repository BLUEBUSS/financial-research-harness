import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { z as z3 } from "zod/v3";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  InitialBaselineApprovalRequestSchema,
  ResearchChangeSchema
} from "../../domain/schemas.js";
import { scanChanges } from "../../change/scanner.js";
import { prepareChangeRun } from "../../change/prepare-deltas.js";
import { buildBaselineCandidate, promoteBaselineCandidate } from "../../project/baseline-candidate.js";
import { approveInitialBaseline, type InitialBaselineApprovalResult } from "../../project/initial-baseline-approval.js";
import { parseManifest } from "../../project/manifest.js";
import { parseMarkdownObject } from "../../storage/markdown-object.js";
import { MarkdownObjectStore, assertSafeObjectId } from "../../storage/object-store.js";
import { absolutePathSchema, errorResult, successResult } from "../register-tools.js";

const InitialBaselineApprovalToolInputSchema = z3.object({
  projectRoot: z3.string().min(1).refine(
    (value) => /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/"),
    "path must be absolute"
  ),
  candidateId: z3.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).refine(
    (value) => !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value),
    "must not use a Windows reserved device name"
  ),
  expectedCandidateHash: z3.string().regex(/^[0-9a-f]{64}$/i),
  claimApprovals: z3.array(z3.object({
    claimId: z3.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).refine(
      (value) => !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value),
      "must not use a Windows reserved device name"
    ),
    expectedVersion: z3.number().int().positive(),
    expectedClaimHash: z3.string().regex(/^[0-9a-f]{64}$/i),
    expectedEvidenceStrength: z3.enum(["insufficient", "weak", "moderate", "strong", "conflicted"])
  }).strict()).min(1),
  reviewer: z3.string().trim().min(1),
  reason: z3.string().trim().min(1)
}).strict();

function initialBaselineApprovalSummary(result: InitialBaselineApprovalResult) {
  return {
    approvalId: result.approvalId,
    candidateId: result.audit.candidateId,
    candidateHash: result.audit.candidateHash,
    acceptedBaselineId: result.baseline.id,
    claimVersions: result.baseline.claimVersions,
    counts: {
      claims: Object.keys(result.baseline.claimVersions).length,
      facts: result.baseline.factIds.length,
      relationships: result.baseline.relationshipIds.length,
      watchpoints: result.baseline.watchpointIds.length
    },
    auditPointer: `.research/initial-baseline-approvals/audits/${result.approvalId}.json`,
    journalPointer: `.research/initial-baseline-approvals/journals/${result.approvalId}.json`
  };
}

function safeInitialBaselineApprovalError(error: unknown) {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const safeCode = code === "PROJECT_STATE_RECOVERY_REQUIRED" || code === "PROJECT_STATE_PARSE_FAILED"
    ? "INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED"
    : "INITIAL_BASELINE_APPROVAL_REJECTED";
  return errorResult(new Error(safeCode));
}

export function registerChangeTools(server: McpServer): void {
  server.registerTool(
    "research_baseline_build",
    {
      title: "Build baseline candidate",
      description: "Build a concise candidate from current user-readable claim files; activation still requires review.",
      inputSchema: { projectRoot: absolutePathSchema, baselineId: z.string().min(1).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ projectRoot, baselineId }) => {
      try {
        const candidate = await buildBaselineCandidate({ projectRoot, candidateId: baselineId });
        return successResult({ ...candidate, requiresConfirmation: true });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_baseline_promote",
    {
      title: "Promote baseline candidate",
      description: "Promote a fresh candidate only when its complete Claim snapshot is already non-draft; this legacy command never performs initial Claim activation.",
      inputSchema: { projectRoot: absolutePathSchema, candidateId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot, candidateId }) => {
      try {
        return successResult(await promoteBaselineCandidate({ projectRoot, candidateId }));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_initial_baseline_approve",
    {
      title: "Approve initial research baseline",
      description: "Atomically activate the complete reviewed draft Claim set without changing evidence strength, accept the bound Baseline, and persist bounded audit pointers.",
      inputSchema: InitialBaselineApprovalToolInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot, candidateId, expectedCandidateHash, claimApprovals, reviewer, reason }) => {
      try {
        const projectId = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8")).id;
        const request = InitialBaselineApprovalRequestSchema.parse({
          kind: "initial_baseline_approval_request",
          projectId,
          candidateId,
          expectedCandidateHash,
          claimApprovals,
          reviewer,
          reason
        });
        return successResult(initialBaselineApprovalSummary(await approveInitialBaseline({ projectRoot, candidateId, request })));
      } catch (error) {
        return safeInitialBaselineApprovalError(error);
      }
    }
  );

  server.registerTool(
    "research_change_prepare",
    {
      title: "Prepare research change deltas",
      description: "Prepare bounded deterministic deltas and unresolved pointers from the accepted baseline without classifying impact.",
      inputSchema: { projectRoot: absolutePathSchema, runId: z.string().min(1), baselineId: z.string().min(1).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async (input) => {
      try {
        return successResult({ ...(await prepareChangeRun(input)) });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_change_commit",
    {
      title: "Commit validated research changes",
      description: "Commit deterministic B-first matches or validated bounded assessments; invalid assessments remain unresolved and cannot mutate Claims.",
      inputSchema: {
        projectRoot: absolutePathSchema,
        runId: z.string().min(1),
        baselineId: z.string().min(1).optional(),
        assessments: z.array(z.record(z.string(), z.unknown())).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ projectRoot, runId, baselineId, assessments }) => {
      try {
        const result = await scanChanges({ projectRoot, runId, baselineId, assessments });
        return successResult({ changes: result.changes, unresolved: result.unresolved, diagnosticsPath: result.diagnosticsPath });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_context_get",
    {
      title: "Get bounded research context",
      description: "Assemble question-relevant project context with selected and excluded pointers under a character budget.",
      inputSchema: { projectRoot: absolutePathSchema, question: z.string().min(1), maxCharacters: z.number().int().positive().optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot, question, maxCharacters }) => {
      try {
        const { assembleContext } = await import("../../context/assemble-context.js");
        return successResult({ ...(await assembleContext({ projectRoot, question, maxCharacters })) });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_change_scan",
    {
      title: "Scan research changes",
      description: "Compare extracted facts with the latest accepted baseline and save grouped inbox changes plus diagnostics.",
      inputSchema: { projectRoot: absolutePathSchema, baselineId: z.string().min(1).optional(), runId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async (input) => {
      try {
        const result = await scanChanges(input);
        return successResult({ changes: result.changes, unresolved: result.unresolved, diagnosticsPath: result.diagnosticsPath });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_change_list",
    {
      title: "List research changes",
      description: "List inbox changes with bounded pagination and concise pointers.",
      inputSchema: { projectRoot: absolutePathSchema, limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).default(0) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot, limit, offset }) => {
      try {
        const root = join(projectRoot, "changes", "inbox");
        const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
        const items = [];
        for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md")).sort((a, b) => a.name.localeCompare(b.name))) {
          const parsed = parseMarkdownObject(await readFile(join(root, entry.name), "utf8"), ResearchChangeSchema).object;
          items.push({ id: parsed.id, classification: parsed.classification, materiality: parsed.materiality, affectedClaimIds: parsed.affectedClaimIds });
        }
        const page = items.slice(offset, offset + limit);
        return successResult({ total: items.length, count: page.length, offset, items: page, hasMore: offset + page.length < items.length, nextOffset: offset + page.length < items.length ? offset + page.length : undefined });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_change_get",
    {
      title: "Get research change",
      description: "Read one change with evidence and impact pointers without loading the full source document.",
      inputSchema: { projectRoot: absolutePathSchema, changeId: z.string().min(1) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot, changeId }) => {
      try {
        const change = await new MarkdownObjectStore({ root: projectRoot, directory: "changes/inbox", schema: ResearchChangeSchema }).read(assertSafeObjectId(changeId));
        return successResult({ change: change.object, body: change.body });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_claim_list",
    {
      title: "List research claims",
      description: "List current claims with evidence strength, conviction, version, and file pointers.",
      inputSchema: { projectRoot: absolutePathSchema },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot }) => {
      try {
        const root = join(projectRoot, "research", "claims");
        const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
        const claims = [];
        for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md")).sort((a, b) => a.name.localeCompare(b.name))) {
          const claim = parseMarkdownObject(await readFile(join(root, entry.name), "utf8"), (await import("../../domain/schemas.js")).ClaimSchema).object;
          claims.push({ id: claim.id, title: claim.title, status: claim.status, evidenceStrength: claim.evidenceStrength, userConviction: claim.userConviction, version: claim.version, pointer: `research/claims/${entry.name}` });
        }
        return successResult({ total: claims.length, claims });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
