import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { z as z3 } from "zod/v3";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  InitialBaselineApprovalRequestSchema,
  InitialBaselineApprovalFieldsSchema,
  ResearchChangeSchema
} from "../../domain/schemas.js";
import { scanChanges } from "../../change/scanner.js";
import { prepareChangeRun } from "../../change/prepare-deltas.js";
import { buildBaselineCandidate, promoteBaselineCandidate } from "../../project/baseline-candidate.js";
import { approveInitialBaseline } from "../../project/initial-baseline-approval.js";
import {
  assembleInitialBaselineApprovalSummary,
  initialBaselineApprovalFailureCode,
  readInitialBaselineApprovalProjectId
} from "../../project/initial-baseline-approval-adapter.js";
import { parseMarkdownObject } from "../../storage/markdown-object.js";
import { MarkdownObjectStore, assertSafeObjectId } from "../../storage/object-store.js";
import { absolutePathSchema, errorResult, successResult } from "../register-tools.js";

const INVALID_TRANSPORT_VALUE = Object.freeze({ kind: "invalid_initial_baseline_approval_transport_value" });

function boundedTransportField<T extends z3.ZodTypeAny>(schema: T) {
  const caught = schema.catch(INVALID_TRANSPORT_VALUE as unknown as z3.output<T>);
  // zod-to-json-schema uses isOptional() for discovery. The catch is a transport
  // sanitizer, not an optional/default contract: missing values must remain listed
  // as required while the sanitized marker reaches the handler's strict schema.
  Object.defineProperty(caught, "isOptional", { value: () => false });
  return caught;
}

function transportSafeIdentifierSchema() {
  return z3.string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
}

function transportHashSchema() {
  return z3.string().length(64).regex(/^[0-9a-f]{64}$/i);
}

const InitialBaselineClaimApprovalTransportSchema = z3.object({
  claimId: boundedTransportField(transportSafeIdentifierSchema()),
  expectedVersion: boundedTransportField(z3.number().int().min(1)),
  expectedClaimHash: boundedTransportField(transportHashSchema()),
  expectedEvidenceStrength: boundedTransportField(z3.enum(["insufficient", "weak", "moderate", "strong", "conflicted"]))
}).passthrough().catch(INVALID_TRANSPORT_VALUE as unknown as {
  claimId: string;
  expectedVersion: number;
  expectedClaimHash: string;
  expectedEvidenceStrength: "insufficient" | "weak" | "moderate" | "strong" | "conflicted";
});
const InitialBaselineApprovalTransportEnvelopeSchema = z3.object({
  projectRoot: boundedTransportField(z3.string().min(1).max(4096)),
  candidateId: boundedTransportField(transportSafeIdentifierSchema()),
  expectedCandidateHash: boundedTransportField(transportHashSchema()),
  claimApprovals: boundedTransportField(z3.array(InitialBaselineClaimApprovalTransportSchema).min(1).max(100)),
  reviewer: boundedTransportField(z3.string().trim().min(1).max(128)),
  reason: boundedTransportField(z3.string().trim().min(1).max(2000))
}).passthrough();

function parseInitialBaselineApprovalToolInput(input: unknown) {
  return z.object({
    projectRoot: absolutePathSchema.refine((value) => value.length <= 4096, "project root must be at most 4096 characters"),
    ...InitialBaselineApprovalFieldsSchema.shape
  }).strict().parse(input);
}

function safeInitialBaselineApprovalError(error: unknown) {
  return errorResult(new Error(initialBaselineApprovalFailureCode(error)));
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
      inputSchema: InitialBaselineApprovalTransportEnvelopeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async (input) => {
      try {
        const parsedInput = parseInitialBaselineApprovalToolInput(input);
        const { projectRoot, ...approvalFields } = parsedInput;
        const projectId = await readInitialBaselineApprovalProjectId(projectRoot);
        const request = InitialBaselineApprovalRequestSchema.parse({
          kind: "initial_baseline_approval_request",
          projectId,
          ...approvalFields
        });
        return successResult(assembleInitialBaselineApprovalSummary(projectRoot, await approveInitialBaseline({ projectRoot, candidateId: parsedInput.candidateId, request })));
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
