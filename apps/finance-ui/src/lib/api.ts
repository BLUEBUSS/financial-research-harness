import { z } from "zod";

const safeId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const boundedText = z.string().max(2_000);
const boundedTimestamp = z.string().min(1).max(64);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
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

export type ProjectOverview = z.infer<typeof ProjectOverviewSchema>;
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

export async function getProject(signal?: AbortSignal): Promise<ProjectOverview> {
  let response: Response;
  try {
    response = await fetch("/api/project", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ResearchApiError("disconnected", "API_UNAVAILABLE");
  }

  const payload = await readJson(response);
  if (!response.ok) {
    const envelope = ErrorEnvelopeSchema.safeParse(payload);
    if (!envelope.success) throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
    const { code, action, pointer } = envelope.data.error;
    if (action === "recover" || code === "RECOVERY_REQUIRED" || code === "INTEGRITY_CHECK_FAILED") {
      throw new ResearchApiError("recovery", code, pointer);
    }
    throw new ResearchApiError("server", code, pointer);
  }

  const parsed = ProjectOverviewSchema.safeParse(payload);
  if (!parsed.success) throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
  return parsed.data;
}

export function readResearchSession(): string | undefined {
  const value = document.querySelector<HTMLMetaElement>('meta[name="research-session"]')?.content.trim();
  return value && /^[0-9a-f]{64}$/.test(value) ? value : undefined;
}
