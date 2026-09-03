import { z } from "zod";

const safeId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const boundedText = z.string().max(2_000);
const boundedTimestamp = z.string().min(1).max(64);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const candidateCursor = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/);
const safePointer = z.string().min(1).max(1_024).refine((value) => {
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(value)) return false;
  return value.split(/[\\/]/).every((segment) => segment !== ".." && segment !== ".");
}, "pointer must be project-relative");

const BaselineCountsSchema = z.object({
  claims: z.number().int().nonnegative(),
  facts: z.number().int().nonnegative(),
  relationships: z.number().int().nonnegative(),
  watchpoints: z.number().int().nonnegative()
}).strict();

const PrimaryEntitySchema = z.object({
  id: safeId,
  name: boundedText,
  type: z.enum(["company", "security", "product", "technology", "market", "policy_body"]),
  pointer: safePointer
}).strict();

const ClaimSummarySchema = z.object({
  id: safeId,
  title: boundedText,
  statement: boundedText,
  status: z.enum(["draft", "active", "challenged", "invalidated", "archived"]),
  evidenceStrength: z.enum(["insufficient", "weak", "moderate", "strong", "conflicted"]),
  version: z.number().int().positive(),
  currentHash: sha256,
  userConfirmedAt: boundedTimestamp.optional(),
  openQuestions: z.array(boundedText).max(100),
  invalidationConditions: z.array(boundedText).max(100),
  pointer: safePointer
}).strict();

const CandidateLifecycleSchema = z.object({
  total: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  modified: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  deferred: z.number().int().nonnegative(),
  promoted: z.number().int().nonnegative()
}).strict();

const DiagnosticCountsSchema = z.record(safeId, z.number().int().positive()).refine(
  (counts) => Object.keys(counts).length <= 100,
  "diagnostic code count exceeds limit"
);

const DogfoodWindowSchema = z.object({
  stage: z.enum([
    "pending_review",
    "ready_for_baseline",
    "baseline_awaiting_user_promotion",
    "baseline_complete",
    "update_pending_review",
    "delta_ready",
    "failure"
  ]),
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
  diagnosticCounts: DiagnosticCountsSchema,
  nextRequiredAction: boundedText,
  diagnosticsPointer: safePointer
}).strict();

const AuditTransitionSchema = z.object({
  objectId: safeId,
  beforeStatus: z.string().min(1).max(64),
  afterStatus: z.string().min(1).max(64),
  beforeVersion: z.number().int().positive(),
  afterVersion: z.number().int().positive()
}).strict();

const AuditEventSchema = z.object({
  kind: z.enum(["candidate_review", "initial_baseline_approval"]),
  id: safeId,
  reviewer: z.string().min(1).max(128),
  reason: z.string().min(1).max(2_000),
  at: boundedTimestamp,
  candidateId: safeId,
  candidateHash: sha256,
  transitions: z.object({
    count: z.number().int().positive(),
    items: z.array(AuditTransitionSchema).max(100)
  }).strict(),
  pointer: safePointer
}).strict();

const ErrorCodeSchema = z.enum([
  "INVALID_INPUT",
  "SESSION_REQUIRED",
  "SESSION_INVALID",
  "ORIGIN_FORBIDDEN",
  "METHOD_NOT_ALLOWED",
  "NOT_FOUND",
  "STALE_STATE",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "DOMAIN_REJECTED",
  "REQUEST_TIMEOUT",
  "RECOVERY_REQUIRED",
  "INTEGRITY_CHECK_FAILED",
  "INTERNAL_ERROR"
]);

export const ProjectOverviewSchema = z.object({
  project: z.object({
    id: safeId,
    name: boundedText,
    status: z.enum(["active", "paused", "archived"]),
    acceptedBaselineId: safeId.optional(),
    primaryEntity: PrimaryEntitySchema
  }).strict(),
  acceptedBaseline: z.object({
    id: safeId,
    acceptedAt: boundedTimestamp,
    counts: BaselineCountsSchema,
    pointer: safePointer
  }).strict().optional(),
  claims: z.array(ClaimSummarySchema).max(100),
  candidateLifecycle: CandidateLifecycleSchema,
  dogfood: z.object({
    baseline: DogfoodWindowSchema.optional(),
    update: DogfoodWindowSchema.optional()
  }).strict(),
  recentAudit: AuditEventSchema.optional()
}).strict();

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string().min(1).max(2_000),
    action: z.enum(["refresh", "recover"]).optional(),
    pointer: safePointer.optional()
  }).strict()
}).strict();

const CandidateStatusSchema = z.enum(["pending_review", "accepted", "modified", "rejected", "deferred"]);
const CandidateRiskTierSchema = z.enum(["low", "medium", "high"]);
const CandidateTypeSchema = z.enum(["structured", "narrative"]);
const SourceClassSchema = z.enum(["primary", "verified_external", "external_signal", "user_material"]);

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

export const CandidatePageSchema = z.object({
  items: z.array(CandidateSummarySchema).max(100),
  nextCursor: candidateCursor.optional()
}).strict().superRefine((page, context) => {
  if (new Set(page.items.map((item) => item.id)).size !== page.items.length) {
    context.addIssue({ code: "custom", path: ["items"], message: "candidate IDs must be unique within a page" });
  }
});

const TextLocatorSchema = z.object({
  sourceHash: sha256,
  section: boundedText,
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().positive()
}).strict().refine((value) => value.charEnd > value.charStart, "character range must be addressable");

const TableLocatorSchema = z.object({ sourceHash: sha256, table: boundedText, row: boundedText, column: boundedText }).strict();
const XbrlDimensionSchema = z.object({
  kind: z.enum(["explicit", "typed"]),
  dimension: z.string().min(1).max(200),
  member: z.string().min(1).max(500)
}).strict();
const XbrlLocatorSchema = z.object({
  sourceHash: sha256,
  concept: boundedText,
  contextId: boundedText,
  occurrence: z.number().int().positive(),
  contextScope: z.enum(["consolidated", "dimensional", "other"]),
  dimensions: z.array(XbrlDimensionSchema).max(100)
}).strict();
const PdfLocatorSchema = z.object({ sourceHash: sha256, pageNumber: z.number().int().positive() }).strict();

const CandidateSourceSchema = z.object({
  id: safeId,
  title: boundedText,
  publisher: boundedText,
  sourceUrl: z.string().url().max(2_048).optional(),
  publishedAt: boundedTimestamp.optional(),
  observedAt: boundedTimestamp,
  effectivePeriod: boundedText.optional(),
  parseStatus: z.enum(["pending", "parsed", "partial", "failed"]),
  pointer: safePointer
}).strict();

const provenanceBase = {
  artifactId: safeId,
  sourceDocumentId: safeId,
  sourceHash: sha256,
  sourceClass: SourceClassSchema,
  parserName: boundedText,
  parserVersion: safeId,
  sourcePointer: safePointer
};

export const CandidateDetailSchema = z.discriminatedUnion("artifactKind", [
  CandidateSummarySchema.extend({
    artifactKind: z.literal("text_block"),
    source: CandidateSourceSchema,
    provenance: z.object({ ...provenanceBase, locator: TextLocatorSchema }).strict()
  }).strict(),
  CandidateSummarySchema.extend({
    artifactKind: z.literal("table_cell"),
    source: CandidateSourceSchema,
    provenance: z.object({ ...provenanceBase, locator: TableLocatorSchema }).strict()
  }).strict(),
  CandidateSummarySchema.extend({
    artifactKind: z.literal("xbrl_fact"),
    source: CandidateSourceSchema,
    provenance: z.object({ ...provenanceBase, locator: XbrlLocatorSchema }).strict()
  }).strict(),
  CandidateSummarySchema.extend({
    artifactKind: z.literal("pdf_page_text"),
    source: CandidateSourceSchema,
    provenance: z.object({ ...provenanceBase, locator: PdfLocatorSchema }).strict()
  }).strict()
]);

const BaselineCandidateSummarySchema = z.object({
  id: safeId,
  candidateHash: sha256,
  builtAt: boundedTimestamp,
  counts: BaselineCountsSchema,
  pointer: safePointer
}).strict();

const BaselineClaimBindingSchema = z.object({
  claimId: safeId,
  candidateVersion: z.number().int().positive(),
  candidateHash: sha256,
  candidateCurrent: z.boolean().optional(),
  acceptedVersion: z.number().int().positive().optional(),
  acceptedSnapshot: z.object({
    title: boundedText,
    statement: boundedText,
    status: z.enum(["draft", "active", "challenged", "invalidated", "archived"]),
    evidenceStrength: z.enum(["insufficient", "weak", "moderate", "strong", "conflicted"]),
    version: z.number().int().positive(),
    openQuestions: z.array(boundedText).max(100),
    invalidationConditions: z.array(boundedText).max(100),
    hash: sha256
  }).strict().optional(),
  currentVersion: z.number().int().positive(),
  currentHash: sha256,
  currentStatus: z.enum(["draft", "active", "challenged", "invalidated", "archived"]),
  evidenceStrength: z.enum(["insufficient", "weak", "moderate", "strong", "conflicted"]),
  pointer: safePointer
}).strict();

function candidateBindingIsCurrent(binding: z.infer<typeof BaselineClaimBindingSchema>): boolean {
  return binding.candidateVersion === binding.currentVersion
    && binding.candidateHash === binding.currentHash
    && binding.currentStatus === "draft";
}

const BaselineClaimBindingsSchema = z.array(BaselineClaimBindingSchema).max(100);

const boundedClaimVersions = z.record(safeId, z.number().int().positive()).refine(
  (versions) => Object.keys(versions).length <= 100,
  "Claim version count exceeds limit"
);

export const BaselineCandidateViewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none"), claimBindings: BaselineClaimBindingsSchema }).strict(),
  z.object({ state: z.literal("candidate"), candidate: BaselineCandidateSummarySchema, approvable: z.boolean(), claimBindings: BaselineClaimBindingsSchema }).strict(),
  z.object({
    state: z.literal("accepted"),
    candidate: BaselineCandidateSummarySchema,
    accepted: z.object({
      id: safeId,
      acceptedAt: boundedTimestamp,
      claimVersions: boundedClaimVersions,
      counts: BaselineCountsSchema,
      pointer: safePointer
    }).strict(),
    approval: z.object({
      id: safeId,
      reviewer: z.string().min(1).max(128),
      reason: z.string().min(1).max(2_000),
      approvedAt: boundedTimestamp,
      auditPointer: safePointer,
      journalPointer: safePointer
    }).strict(),
    claimBindings: BaselineClaimBindingsSchema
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

const InitialBaselineClaimApprovalSchema = z.object({
  claimId: safeId,
  expectedVersion: z.number().int().positive(),
  expectedClaimHash: sha256,
  expectedEvidenceStrength: z.enum(["insufficient", "weak", "moderate", "strong", "conflicted"])
}).strict();

export const InitialBaselineApprovalRequestSchema = z.object({
  expectedCandidateHash: sha256,
  claimApprovals: z.array(InitialBaselineClaimApprovalSchema).min(1).max(100),
  reviewer: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(2_000)
}).strict().refine(
  (request) => new Set(request.claimApprovals.map((approval) => approval.claimId)).size === request.claimApprovals.length,
  "Claim approvals must be unique"
);

export const InitialBaselineApprovalResultSchema = z.object({
  candidateId: safeId,
  acceptedBaselineId: safeId,
  candidateHash: sha256,
  claimVersions: boundedClaimVersions,
  counts: BaselineCountsSchema,
  auditId: safeId,
  auditPointer: safePointer,
  journalPointer: safePointer
}).strict();

const CandidateFilterSchema = z.object({
  status: CandidateStatusSchema.optional(),
  promoted: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: candidateCursor.optional()
}).strict();

export const CandidateReplacementSchema = z.object({
  subjectEntityId: safeId.optional(),
  predicate: z.string().min(1).max(2_000).optional(),
  value: z.string().min(1).max(2_000).optional(),
  unit: z.string().min(1).max(2_000).optional(),
  period: z.string().min(1).max(2_000).optional(),
  excerpt: z.string().min(1).max(600).optional()
}).strict().refine((value) => Object.keys(value).length > 0, "replacement must not be empty");

const reviewCommon = {
  reviewer: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(2_000),
  expectedVersion: z.number().int().positive(),
  expectedHash: sha256
};
export const CandidateReviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), ...reviewCommon }).strict(),
  z.object({ action: z.literal("reject"), ...reviewCommon }).strict(),
  z.object({ action: z.literal("defer"), ...reviewCommon }).strict(),
  z.object({ action: z.literal("modify"), ...reviewCommon, replacement: CandidateReplacementSchema }).strict()
]);
const CandidateReviewResultSchema = z.object({
  id: safeId,
  status: z.enum(["accepted", "modified", "rejected", "deferred"]),
  version: z.number().int().positive(),
  currentHash: sha256,
  auditId: safeId
}).strict();
const CandidatePromoteRequestSchema = z.object({ expectedVersion: z.number().int().positive(), expectedHash: sha256 }).strict();
const FactSummarySchema = z.object({
  id: safeId,
  subjectEntityId: safeId,
  predicate: boundedText,
  value: z.string().max(2_000),
  unit: boundedText.optional(),
  period: boundedText.optional(),
  sourceDocumentId: safeId,
  pointer: safePointer
}).strict();

export type ProjectOverview = z.infer<typeof ProjectOverviewSchema>;
export type CandidateStatus = z.infer<typeof CandidateStatusSchema>;
export type CandidateSummary = z.infer<typeof CandidateSummarySchema>;
export type CandidatePage = z.infer<typeof CandidatePageSchema>;
export type CandidateDetail = z.infer<typeof CandidateDetailSchema>;
export type CandidateReplacement = z.infer<typeof CandidateReplacementSchema>;
export type CandidateReviewRequest = z.infer<typeof CandidateReviewRequestSchema>;
export type CandidateReviewResult = z.infer<typeof CandidateReviewResultSchema>;
export type FactSummary = z.infer<typeof FactSummarySchema>;
export type BaselineCandidateView = z.infer<typeof BaselineCandidateViewSchema>;
export type InitialBaselineApprovalRequest = z.infer<typeof InitialBaselineApprovalRequestSchema>;
export type InitialBaselineApprovalResult = z.infer<typeof InitialBaselineApprovalResultSchema>;
export type ResearchApiErrorKind = "disconnected" | "recovery" | "server" | "invalid-response";

export class ResearchApiError extends Error {
  constructor(
    readonly kind: ResearchApiErrorKind,
    readonly code: string,
    readonly pointer?: string
  ) {
    super(code);
    this.name = "ResearchApiError";
  }
}

function contentTypeIsJson(response: Response): boolean {
  return /^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "");
}

async function readJson(response: Response): Promise<unknown> {
  if (!contentTypeIsJson(response)) throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
  try {
    return await response.json();
  } catch {
    throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
  }
}

function errorFromEnvelope(response: Response, payload: unknown): ResearchApiError {
  const envelope = ErrorEnvelopeSchema.safeParse(payload);
  if (!envelope.success) return new ResearchApiError("invalid-response", "INVALID_RESPONSE");
  const { code, action, pointer } = envelope.data.error;
  if (response.status === 503 || action === "recover" || code === "RECOVERY_REQUIRED" || code === "INTEGRITY_CHECK_FAILED") {
    return new ResearchApiError("recovery", code, pointer);
  }
  return new ResearchApiError("server", code, pointer);
}

async function requestJson<T>(path: string, schema: z.ZodType<T>, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ResearchApiError("disconnected", "API_UNAVAILABLE");
  }
  const payload = await readJson(response);
  if (!response.ok) throw errorFromEnvelope(response, payload);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
  return parsed.data;
}

const getInit = (signal?: AbortSignal): RequestInit => ({
  method: "GET",
  credentials: "same-origin",
  cache: "no-store",
  headers: { Accept: "application/json" },
  ...(signal ? { signal } : {})
});

export async function getProject(signal?: AbortSignal): Promise<ProjectOverview> {
  return requestJson("/api/project", ProjectOverviewSchema, getInit(signal));
}

export async function getCandidates(filterInput: unknown = {}, signal?: AbortSignal): Promise<CandidatePage> {
  const parsed = CandidateFilterSchema.safeParse(filterInput);
  if (!parsed.success) throw new ResearchApiError("server", "INVALID_INPUT");
  const filter = parsed.data;
  const query = new URLSearchParams();
  if (filter.status !== undefined) query.set("status", filter.status);
  if (filter.promoted !== undefined) query.set("promoted", String(filter.promoted));
  query.set("limit", String(filter.limit));
  if (filter.cursor !== undefined) query.set("cursor", filter.cursor);
  const page = await requestJson(`/api/candidates?${query.toString()}`, CandidatePageSchema, getInit(signal));
  if (filter.cursor !== undefined && page.nextCursor === filter.cursor) {
    throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
  }
  return page;
}

export async function getCandidate(idInput: string, signal?: AbortSignal): Promise<CandidateDetail> {
  const id = safeId.safeParse(idInput);
  if (!id.success) throw new ResearchApiError("server", "INVALID_INPUT");
  return requestJson(`/api/candidates/${encodeURIComponent(id.data)}`, CandidateDetailSchema, getInit(signal));
}

export async function getBaselineCandidate(signal?: AbortSignal): Promise<BaselineCandidateView> {
  return requestJson("/api/baseline-candidate", BaselineCandidateViewSchema, getInit(signal));
}

function mutationInit(body: unknown): RequestInit {
  const session = readResearchSession();
  if (!session) throw new ResearchApiError("server", "SESSION_REQUIRED");
  return {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Research-Session": session
    },
    body: JSON.stringify(body)
  };
}

export async function reviewCandidate(idInput: string, requestInput: unknown): Promise<CandidateReviewResult> {
  const id = safeId.safeParse(idInput);
  const request = CandidateReviewRequestSchema.safeParse(requestInput);
  if (!id.success || !request.success) throw new ResearchApiError("server", "INVALID_INPUT");
  return requestJson(`/api/candidates/${encodeURIComponent(id.data)}/review`, CandidateReviewResultSchema, mutationInit(request.data));
}

export async function promoteCandidate(idInput: string, requestInput: unknown): Promise<FactSummary> {
  const id = safeId.safeParse(idInput);
  const request = CandidatePromoteRequestSchema.safeParse(requestInput);
  if (!id.success || !request.success) throw new ResearchApiError("server", "INVALID_INPUT");
  return requestJson(`/api/candidates/${encodeURIComponent(id.data)}/promote`, FactSummarySchema, mutationInit(request.data));
}

export async function approveInitialBaseline(idInput: string, requestInput: unknown): Promise<InitialBaselineApprovalResult> {
  const id = safeId.safeParse(idInput);
  const request = InitialBaselineApprovalRequestSchema.safeParse(requestInput);
  if (!id.success || !request.success) throw new ResearchApiError("server", "INVALID_INPUT");
  return requestJson(
    `/api/baseline-candidate/${encodeURIComponent(id.data)}/approve-initial`,
    InitialBaselineApprovalResultSchema,
    mutationInit(request.data)
  );
}

export function readResearchSession(): string | undefined {
  const value = document.querySelector<HTMLMetaElement>('meta[name="research-session"]')?.content.trim();
  return value && /^[0-9a-f]{64}$/.test(value) ? value : undefined;
}
