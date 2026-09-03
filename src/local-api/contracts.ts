import { z } from "zod";
import {
  CandidateRiskTierSchema,
  CandidateStatusSchema,
  CandidateTypeSchema,
  ClaimStatusSchema,
  EvidenceStrengthSchema,
  SourceClassSchema,
  XbrlContextScopeSchema,
  XbrlDimensionSchema
} from "../domain/schemas.js";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const safeId = z.string().max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const safePointer = z.string().min(1).max(1_024).refine((value) => {
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(value)) return false;
  return value.split(/[\\/]/).every((segment) => segment !== ".." && segment !== ".");
}, "pointer must be project-relative and non-escaping");
const boundedReason = z.string().min(1).max(2_000);
const boundedText = z.string().max(2_000);
const boundedTimestamp = z.string().min(1).max(64);
const candidateCursor = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/);
const boundedDiagnosticCounts = z.record(safeId, z.number().int().positive()).refine((counts) => Object.keys(counts).length <= 100, "diagnostic code count exceeds limit");
const boundedClaimVersions = z.record(safeId, z.number().int().positive()).refine((versions) => Object.keys(versions).length <= 100, "Claim version count exceeds limit");

export const ReviewConsoleErrorCodeSchema = z.enum([
  "INVALID_INPUT",
  "NOT_FOUND",
  "REQUIRED_STATE_MISSING",
  "INVALID_PROJECT_STATE",
  "INTEGRITY_CHECK_FAILED",
  "RECOVERY_REQUIRED",
  "POINTER_ESCAPE",
  "UNSUPPORTED_STATE"
]);

export const CandidateListFilterSchema = z.object({
  status: CandidateStatusSchema.optional(),
  promoted: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: candidateCursor.optional()
}).strict();

export const PrimaryEntitySummarySchema = z.object({
  id: safeId,
  name: boundedText,
  type: z.enum(["company", "security", "product", "technology", "market", "policy_body"]),
  pointer: safePointer
}).strict();

export const ClaimSummarySchema = z.object({
  id: safeId,
  title: boundedText,
  statement: boundedText,
  status: ClaimStatusSchema,
  evidenceStrength: EvidenceStrengthSchema,
  version: z.number().int().positive(),
  currentHash: sha256,
  userConfirmedAt: boundedTimestamp.optional(),
  openQuestions: z.array(boundedText).max(100),
  invalidationConditions: z.array(boundedText).max(100),
  pointer: safePointer
}).strict();

export const BaselineCountsSchema = z.object({
  claims: z.number().int().nonnegative(),
  facts: z.number().int().nonnegative(),
  relationships: z.number().int().nonnegative(),
  watchpoints: z.number().int().nonnegative()
}).strict();

export const CandidateLifecycleCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  modified: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  deferred: z.number().int().nonnegative(),
  promoted: z.number().int().nonnegative()
}).strict();

export const DogfoodWindowSummarySchema = z.object({
  stage: z.enum(["pending_review", "ready_for_baseline", "baseline_awaiting_user_promotion", "baseline_complete", "update_pending_review", "delta_ready", "failure"]),
  sourceCoverage: z.object({ selected: z.number().int().nonnegative() }).strict(),
  parserCoverage: z.object({
    html: z.number().int().nonnegative(),
    xbrl: z.number().int().nonnegative(),
    pdf: z.number().int().nonnegative(),
    artifacts: z.number().int().nonnegative()
  }).strict(),
  parserVersions: z.object({ html: safeId, xbrl: safeId, pdf: safeId }).strict(),
  warningCount: z.number().int().nonnegative(),
  diagnosticCount: z.number().int().nonnegative(),
  diagnosticCounts: boundedDiagnosticCounts,
  nextRequiredAction: boundedText,
  diagnosticsPointer: safePointer
}).strict();

export const AuditTransitionSummarySchema = z.object({
  objectId: safeId,
  beforeStatus: z.string().min(1).max(64),
  afterStatus: z.string().min(1).max(64),
  beforeVersion: z.number().int().positive(),
  afterVersion: z.number().int().positive()
}).strict();

export const AuditEventSummarySchema = z.object({
  kind: z.enum(["candidate_review", "initial_baseline_approval"]),
  id: safeId,
  reviewer: z.string().min(1).max(128),
  reason: boundedReason,
  at: boundedTimestamp,
  candidateId: safeId,
  candidateHash: sha256,
  transitions: z.object({
    count: z.number().int().positive(),
    items: z.array(AuditTransitionSummarySchema).max(100)
  }).strict(),
  pointer: safePointer
}).strict();

export const ProjectOverviewSchema = z.object({
  project: z.object({
    id: safeId,
    name: boundedText,
    status: z.enum(["active", "paused", "archived"]),
    acceptedBaselineId: safeId.optional(),
    primaryEntity: PrimaryEntitySummarySchema
  }).strict(),
  acceptedBaseline: z.object({
    id: safeId,
    acceptedAt: boundedTimestamp,
    counts: BaselineCountsSchema,
    pointer: safePointer
  }).strict().optional(),
  claims: z.array(ClaimSummarySchema).max(100),
  candidateLifecycle: CandidateLifecycleCountsSchema,
  dogfood: z.object({
    baseline: DogfoodWindowSummarySchema.optional(),
    update: DogfoodWindowSummarySchema.optional()
  }).strict(),
  recentAudit: AuditEventSummarySchema.optional()
}).strict();

export const CandidateSummarySchema = z.object({
  id: safeId,
  version: z.number().int().positive(),
  status: CandidateStatusSchema,
  candidateType: CandidateTypeSchema,
  riskTier: CandidateRiskTierSchema,
  predicate: boundedText,
  value: z.string().min(1).max(2_000),
  unit: boundedText.optional(),
  period: boundedText.optional(),
  subjectEntityId: safeId.optional(),
  sourceClass: SourceClassSchema,
  sourceDocumentId: safeId,
  parserVersion: safeId,
  promotedFactId: safeId.optional(),
  excerpt: z.string().min(1).max(600).optional(),
  expectedHash: sha256,
  currentHash: sha256,
  pointer: safePointer
}).strict();

const TextLocatorSchema = z.object({
  sourceHash: sha256,
  section: boundedText,
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().positive()
}).strict().refine((locator) => locator.charEnd > locator.charStart, "character range must be addressable");

const TableLocatorSchema = z.object({
  sourceHash: sha256,
  table: boundedText,
  row: boundedText,
  column: boundedText
}).strict();

const XbrlLocatorSchema = z.object({
  sourceHash: sha256,
  concept: boundedText,
  contextId: boundedText,
  occurrence: z.number().int().positive(),
  contextScope: XbrlContextScopeSchema,
  dimensions: z.array(XbrlDimensionSchema).max(100)
}).strict();

const PdfLocatorSchema = z.object({
  sourceHash: sha256,
  pageNumber: z.number().int().positive()
}).strict();

export const BoundedProvenanceLocatorSchema = z.union([
  TextLocatorSchema,
  TableLocatorSchema,
  XbrlLocatorSchema,
  PdfLocatorSchema
]);

export const CandidateDetailSchema = CandidateSummarySchema.safeExtend({
  artifactKind: z.enum(["text_block", "table_cell", "xbrl_fact", "pdf_page_text"]),
  source: z.object({
    id: safeId,
    title: boundedText,
    publisher: boundedText,
    sourceUrl: z.string().url().max(2_048).optional(),
    publishedAt: boundedTimestamp.optional(),
    observedAt: boundedTimestamp,
    effectivePeriod: boundedText.optional(),
    parseStatus: z.enum(["pending", "parsed", "partial", "failed"]),
    pointer: safePointer
  }).strict(),
  provenance: z.object({
    artifactId: safeId,
    sourceDocumentId: safeId,
    sourceHash: sha256,
    sourceClass: SourceClassSchema,
    parserName: boundedText,
    parserVersion: safeId,
    locator: BoundedProvenanceLocatorSchema,
    sourcePointer: safePointer
  }).strict()
}).strict();

export const BaselineCandidateSummarySchema = z.object({
  id: safeId,
  candidateHash: sha256,
  builtAt: boundedTimestamp,
  counts: BaselineCountsSchema,
  pointer: safePointer
}).strict();

export const BaselineClaimBindingSchema = z.object({
  claimId: safeId,
  candidateVersion: z.number().int().positive(),
  candidateHash: sha256,
  candidateCurrent: z.boolean().optional(),
  acceptedVersion: z.number().int().positive().optional(),
  acceptedSnapshot: z.object({
    title: boundedText,
    statement: boundedText,
    status: ClaimStatusSchema,
    evidenceStrength: EvidenceStrengthSchema,
    version: z.number().int().positive(),
    openQuestions: z.array(boundedText).max(100),
    invalidationConditions: z.array(boundedText).max(100),
    hash: sha256
  }).strict().optional(),
  currentVersion: z.number().int().positive(),
  currentHash: sha256,
  currentStatus: ClaimStatusSchema,
  evidenceStrength: EvidenceStrengthSchema,
  pointer: safePointer
}).strict();

function candidateBindingIsCurrent(binding: z.infer<typeof BaselineClaimBindingSchema>): boolean {
  return binding.candidateVersion === binding.currentVersion
    && binding.candidateHash === binding.currentHash
    && binding.currentStatus === "draft";
}

const AcceptedBaselineSummarySchema = z.object({
  id: safeId,
  acceptedAt: boundedTimestamp,
  claimVersions: boundedClaimVersions,
  counts: BaselineCountsSchema,
  pointer: safePointer
}).strict();

const ApprovalSummarySchema = z.object({
  id: safeId,
  reviewer: z.string().min(1).max(128),
  reason: boundedReason,
  approvedAt: boundedTimestamp,
  auditPointer: safePointer,
  journalPointer: safePointer
}).strict();

export const BaselineCandidateViewSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("none"),
    claimBindings: z.array(BaselineClaimBindingSchema).max(100)
  }).strict(),
  z.object({
    state: z.literal("candidate"),
    candidate: BaselineCandidateSummarySchema,
    approvable: z.boolean(),
    claimBindings: z.array(BaselineClaimBindingSchema).max(100)
  }).strict(),
  z.object({
    state: z.literal("accepted"),
    candidate: BaselineCandidateSummarySchema,
    accepted: AcceptedBaselineSummarySchema,
    approval: ApprovalSummarySchema,
    claimBindings: z.array(BaselineClaimBindingSchema).max(100)
  }).strict()
]).superRefine((view, context) => {
  const bindings = view.claimBindings;
  const bindingIds = bindings.map((binding) => binding.claimId);
  if (new Set(bindingIds).size !== bindingIds.length) {
    context.addIssue({ code: "custom", path: ["claimBindings"], message: "Baseline Claim bindings must be unique" });
  }
  if (view.state === "none") {
    if (bindings.length !== 0) context.addIssue({ code: "custom", path: ["claimBindings"], message: "empty Baseline state cannot bind Claims" });
    return;
  }
  if (view.candidate.counts.claims !== bindings.length) {
    context.addIssue({ code: "custom", path: ["candidate", "counts", "claims"], message: "Baseline Claim count must match bindings" });
  }
  if (view.state === "candidate") {
    const expectedApprovable = bindings.every(candidateBindingIsCurrent);
    if (view.approvable !== expectedApprovable) {
      context.addIssue({ code: "custom", path: ["approvable"], message: "candidate approvable flag must match Claim bindings" });
    }
    for (const [index, binding] of bindings.entries()) {
      const expectedCurrent = candidateBindingIsCurrent(binding);
      if (binding.candidateCurrent !== expectedCurrent
        || binding.acceptedVersion !== undefined
        || binding.acceptedSnapshot !== undefined) {
        context.addIssue({ code: "custom", path: ["claimBindings", index], message: "pending Claim binding versions are inconsistent" });
      }
    }
    return;
  }
  if (view.accepted.id !== view.candidate.id) {
    context.addIssue({ code: "custom", path: ["accepted", "id"], message: "accepted Baseline must match candidate identity" });
  }
  if (view.accepted.counts.claims !== view.candidate.counts.claims
    || view.accepted.counts.facts !== view.candidate.counts.facts
    || view.accepted.counts.relationships !== view.candidate.counts.relationships
    || view.accepted.counts.watchpoints !== view.candidate.counts.watchpoints) {
    context.addIssue({ code: "custom", path: ["accepted", "counts"], message: "accepted Baseline counts must match candidate counts" });
  }
  const versionIds = Object.keys(view.accepted.claimVersions).sort();
  const sortedBindingIds = [...bindingIds].sort();
  if (versionIds.join(",") !== sortedBindingIds.join(",")) {
    context.addIssue({ code: "custom", path: ["accepted", "claimVersions"], message: "accepted Claim versions must match bindings" });
  }
  for (const [index, binding] of bindings.entries()) {
    const acceptedVersion = view.accepted.claimVersions[binding.claimId];
    const snapshot = binding.acceptedSnapshot;
    if (binding.candidateCurrent !== undefined
      || binding.acceptedVersion === undefined
      || snapshot === undefined
      || acceptedVersion !== binding.acceptedVersion
      || binding.acceptedVersion !== binding.candidateVersion + 1
      || snapshot.version !== binding.acceptedVersion
      || snapshot.status !== "active"
      || snapshot.hash === binding.candidateHash
      || binding.currentVersion < binding.acceptedVersion
      || (binding.currentVersion === binding.acceptedVersion && (binding.currentHash !== snapshot.hash
        || binding.currentStatus !== snapshot.status
        || binding.evidenceStrength !== snapshot.evidenceStrength))) {
      context.addIssue({ code: "custom", path: ["claimBindings", index], message: "accepted Claim binding versions are inconsistent" });
    }
  }
});

export const CandidatePageSchema = z.object({
  items: z.array(CandidateSummarySchema).max(100),
  nextCursor: candidateCursor.optional()
}).strict();

export type ProjectOverview = z.infer<typeof ProjectOverviewSchema>;
export type CandidateSummary = z.infer<typeof CandidateSummarySchema>;
export type CandidatePage = z.infer<typeof CandidatePageSchema>;
export type CandidateDetail = z.infer<typeof CandidateDetailSchema>;
export type BaselineCandidateView = z.infer<typeof BaselineCandidateViewSchema>;
export type AuditEventSummary = z.infer<typeof AuditEventSummarySchema>;
