import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { candidateTransition } from "../candidates/review.js";
import {
  BaselineCandidateSchema,
  BaselineSchema,
  CandidateReviewEventSchema,
  CandidateStatusSchema,
  ClaimSchema,
  EntitySchema,
  FactCandidateSchema,
  LegacyBaselineCandidateSnapshotSchema,
  PortableFileIdentifierSchema,
  SafeIdentifierSchema,
  SafeRelativePathSchema,
  SourceDocumentSchema,
  type FactCandidate
} from "../domain/schemas.js";
import { aggregateDiagnostics, readProjectDiagnostics } from "../dogfood/diagnostics.js";
import { readDogfoodCheckpoint } from "../dogfood/run.js";
import { ParsedArtifactStoreReadError, readParsedArtifactById } from "../parsing/artifact-store.js";
import { hashBaselineCandidate, hashBaselineMarkdownObject } from "../project/baseline-candidate.js";
import {
  assembleInitialBaselineApprovalSummary,
  readCommittedInitialBaselineApprovalRecords,
  type CommittedInitialBaselineApprovalRecord
} from "../project/initial-baseline-approval-adapter.js";
import {
  preflightInitialBaselineRecoveryForConsole as preflightDomainInitialBaselineRecovery,
  type InitialBaselineConsoleRecoveryAuthorization
} from "../project/initial-baseline-approval.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { BoundedFileReadError, readBoundedProjectText } from "../storage/bounded-file.js";
import { readOptionalProjectDirectory } from "../storage/project-path.js";
import { assertCandidateStateTransactionHistory } from "../storage/candidate-state-transaction.js";
import {
  AuditEventSummarySchema,
  BaselineCandidateViewSchema,
  CandidatePageSchema,
  CandidateDetailSchema,
  CandidateListFilterSchema,
  CandidateSummarySchema,
  DogfoodWindowSummarySchema,
  ProjectOverviewSchema,
  ReviewConsoleErrorCodeSchema,
  type AuditEventSummary,
  type BaselineCandidateView,
  type CandidateDetail,
  type CandidatePage,
  type CandidateSummary,
  type ProjectOverview
} from "./contracts.js";

const BoundedIdSchema = SafeIdentifierSchema.max(128);
const BoundedPointerSchema = SafeRelativePathSchema.refine((pointer) => pointer.length <= 1_024, "pointer exceeds bounded length");
const BoundedTimestampSchema = z.string().min(1).max(64);
const StrictManifestSchema = z.object({
  kind: z.literal("financial-research-project"),
  version: z.literal(1),
  id: BoundedIdSchema,
  name: z.string().min(1).max(2_000),
  profile: z.literal("company"),
  language: z.string().min(1).max(64),
  createdAt: BoundedTimestampSchema,
  updatedAt: BoundedTimestampSchema,
  status: z.enum(["active", "paused", "archived"]),
  acceptedBaselineId: BoundedIdSchema.optional(),
  primaryEntityId: BoundedIdSchema,
  entities: z.array(BoundedIdSchema).min(1).max(100),
  sourcePolicy: z.object({
    primaryPreferred: z.boolean(),
    externalIndependentSourcesRequired: z.number().int().positive(),
    preserveExternalVerificationLabel: z.boolean()
  }).strict(),
  automation: z.object({
    scanMode: z.enum(["manual", "scheduled", "event_driven"]),
    factWrites: z.literal("automatic"),
    thesisWrites: z.literal("requireConfirmation")
  }).strict(),
  context: z.object({
    maxDocuments: z.number().int().positive(),
    maxCharacters: z.number().int().positive(),
    defaultStatePaths: z.array(BoundedPointerSchema).max(100)
  }).strict()
}).strict().superRefine((manifest, context) => {
  if (new Set(manifest.entities).size !== manifest.entities.length) context.addIssue({ code: "custom", path: ["entities"], message: "manifest contains duplicate entity ids" });
});
const StrictEntitySchema = EntitySchema.strict();
const StrictClaimSchema = ClaimSchema.strict();
const StrictSourceDocumentSchema = SourceDocumentSchema.strict();
const StrictBaselineCandidateSchema = BaselineCandidateSchema;
const StrictBaselineSchema = BaselineSchema.strict();

const CandidateStateSchema = z.object({
  kind: z.literal("candidate-state"),
  version: z.literal(1),
  candidates: z.array(FactCandidateSchema).max(10_000),
  reviewEvents: z.array(CandidateReviewEventSchema).max(20_000)
}).strict();

const CandidateManifestSchema = z.object({
  kind: z.literal("candidate-state-manifest"),
  version: z.literal(1),
  candidateCount: z.number().int().nonnegative(),
  reviewEventCount: z.number().int().nonnegative(),
  stateHash: z.string().regex(/^[0-9a-f]{64}$/),
  projectId: SafeIdentifierSchema
}).strict();

const CoverageSchema = z.object({
  sourcesSelected: z.number().int().nonnegative(),
  htmlParses: z.number().int().nonnegative(),
  xbrlParses: z.number().int().nonnegative(),
  pdfParses: z.number().int().nonnegative(),
  parsedArtifacts: z.number().int().nonnegative()
}).strict();

type CandidateState = z.infer<typeof CandidateStateSchema>;
type Manifest = z.infer<typeof StrictManifestSchema>;
type Claim = z.infer<typeof StrictClaimSchema>;
type ErrorCode = z.infer<typeof ReviewConsoleErrorCodeSchema>;

const MAX_PERSISTED_FILE_BYTES = 16 * 1024 * 1024;
const MAX_BASELINE_CANDIDATE_ENTRIES = 102;
const MAX_LEGACY_ARCHIVE_ENTRIES = 200;

const LegacyBaselineCandidateArchiveAuditSchema = z.object({
  kind: z.literal("legacy_baseline_candidate_archive"),
  version: z.literal(1),
  projectId: BoundedIdSchema,
  candidateId: BoundedIdSchema,
  candidateHash: z.string().regex(/^[0-9a-f]{64}$/),
  sourcePath: BoundedPointerSchema,
  archivePath: BoundedPointerSchema,
  summaryHash: z.string().regex(/^[0-9a-f]{64}$/),
  summaryArchivePath: BoundedPointerSchema,
  reason: z.string().trim().min(1).max(2_000),
  actor: z.string().trim().min(1).max(128),
  archivedAt: BoundedTimestampSchema
}).strict();

export class ReviewConsoleReadError extends Error {
  readonly code: ErrorCode;
  readonly pointer: string;

  constructor(code: ErrorCode, pointer: string) {
    const safeCode = ReviewConsoleErrorCodeSchema.parse(code);
    const safePointer = SafeRelativePathSchema.parse(pointer);
    super(`Review Console read rejected: ${safeCode}`);
    this.name = "ReviewConsoleReadError";
    this.code = safeCode;
    this.pointer = safePointer;
  }
}

function bounded(value: string, limit: number): string {
  let result = "";
  for (let index = 0; index < value.length;) {
    const current = value.charCodeAt(index);
    let unit: string;
    if (current >= 0xd800 && current <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        unit = value.slice(index, index + 2);
        index += 2;
      } else {
        unit = "�";
        index += 1;
      }
    } else if (current >= 0xdc00 && current <= 0xdfff) {
      unit = "�";
      index += 1;
    } else {
      unit = value[index]!;
      index += 1;
    }
    if (result.length + unit.length > limit) break;
    result += unit;
  }
  return result;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function candidateHash(candidate: FactCandidate): string {
  return sha256(FactCandidateSchema.parse(candidate));
}

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function safePointer(pointer: string): string {
  return SafeRelativePathSchema.parse(pointer.replaceAll("\\", "/"));
}

function pointerForId(directory: string, id: string, extension: string): string {
  return safePointer(`${directory}/${PortableFileIdentifierSchema.parse(id)}.${extension}`);
}

function absolutePointer(projectRoot: string, target: string): string {
  if (!isAbsolute(target)) throw new ReviewConsoleReadError("POINTER_ESCAPE", ".research/dogfood");
  const root = resolve(projectRoot);
  const resolvedTarget = resolve(target);
  const pointer = relative(root, resolvedTarget).replaceAll("\\", "/");
  if (!pointer || pointer.startsWith("../") || isAbsolute(pointer)) {
    throw new ReviewConsoleReadError("POINTER_ESCAPE", ".research/dogfood");
  }
  const parsed = safePointer(pointer);
  if (resolve(root, parsed) !== resolvedTarget) throw new ReviewConsoleReadError("POINTER_ESCAPE", ".research/dogfood");
  return parsed;
}

function classifyError(error: unknown): ErrorCode {
  if (error instanceof BoundedFileReadError) return error.code;
  if (error instanceof ParsedArtifactStoreReadError) return "INTEGRITY_CHECK_FAILED";
  if (error instanceof z.ZodError || error instanceof SyntaxError) return "INVALID_PROJECT_STATE";
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (code === "ENOENT") return "REQUIRED_STATE_MISSING";
  if (code === "PROJECT_STATE_RECOVERY_REQUIRED") return "RECOVERY_REQUIRED";
  if (code === "PROJECT_STATE_PARSE_FAILED") return "INVALID_PROJECT_STATE";
  return "INTEGRITY_CHECK_FAILED";
}

async function guarded<T>(pointer: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ReviewConsoleReadError) throw error;
    if (typeof error === "object" && error !== null && "pointer" in error && typeof error.pointer === "string") {
      throw new ReviewConsoleReadError(classifyError(error), safePointer(error.pointer));
    }
    throw new ReviewConsoleReadError(classifyError(error), pointer);
  }
}

async function readOptionalText(projectRoot: string, pointer: string): Promise<string | undefined> {
  try {
    return await readBoundedText(projectRoot, pointer);
  } catch (error) {
    if (error instanceof BoundedFileReadError && error.code === "REQUIRED_STATE_MISSING") return undefined;
    throw error;
  }
}

async function readBoundedText(projectRoot: string, pointer: string): Promise<string> {
  return readBoundedProjectText({ projectRoot, pointer, maxBytes: MAX_PERSISTED_FILE_BYTES });
}

async function readManifest(projectRoot: string): Promise<Manifest> {
  return StrictManifestSchema.parse(parseYaml(await readBoundedText(projectRoot, "research-project.yaml")));
}

async function readPrimaryEntity(projectRoot: string, manifest: Manifest) {
  const pointer = pointerForId("research/company", manifest.primaryEntityId, "md");
  return guarded(pointer, async () => {
    if (!manifest.entities.includes(manifest.primaryEntityId)) throw new Error("primary entity manifest identity mismatch");
    const parsed = parseMarkdownObject(await readBoundedText(projectRoot, pointer), StrictEntitySchema);
    if (parsed.object.id !== manifest.primaryEntityId) throw new Error("primary entity identity mismatch");
    return {
      id: parsed.object.id,
      name: bounded(parsed.object.name, 2_000),
      type: parsed.object.type,
      pointer
    };
  });
}

async function readClaims(projectRoot: string): Promise<Array<{ object: Claim; pointer: string; hash: string }>> {
  const entries = await readOptionalProjectDirectory({ projectRoot, pointer: "research/claims", maxEntries: 100 });
  if (!entries) throw new ReviewConsoleReadError("REQUIRED_STATE_MISSING", "research/claims");
  const claims: Array<{ object: Claim; pointer: string; hash: string }> = [];
  const ids = new Set<string>();
  for (const entry of [...entries].sort((left, right) => compareOrdinal(left.name, right.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) throw new Error("unexpected Claim directory entry");
    const pointer = safePointer(`research/claims/${entry.name}`);
    const parsed = await guarded(pointer, async () => parseMarkdownObject(await readBoundedText(projectRoot, pointer), StrictClaimSchema));
    PortableFileIdentifierSchema.parse(parsed.object.id);
    if (entry.name !== `${parsed.object.id}.md`) throw new Error("Claim filename identity mismatch");
    if (ids.has(parsed.object.id)) throw new Error("duplicate Claim id");
    ids.add(parsed.object.id);
    claims.push({ object: parsed.object, pointer, hash: hashBaselineMarkdownObject(parsed) });
  }
  return claims;
}

function validateReviewLineage(state: CandidateState): void {
  const candidates = new Map<string, FactCandidate>();
  const eventIds = new Set<string>();
  for (const candidate of state.candidates) {
    if (candidates.has(candidate.id)) throw new Error("duplicate candidate id");
    candidates.set(candidate.id, candidate);
  }
  const eventsByCandidate = new Map<string, z.infer<typeof CandidateReviewEventSchema>[]>();
  for (const event of state.reviewEvents) {
    if (eventIds.has(event.id)) throw new Error("duplicate candidate review event id");
    eventIds.add(event.id);
    if (!candidates.has(event.candidateId)) throw new Error("orphan candidate review event");
    if (event.before.id !== event.candidateId || event.after.id !== event.candidateId || event.candidateVersion !== event.before.version || event.candidateHash !== candidateHash(event.before)) {
      throw new Error("candidate review event identity or hash mismatch");
    }
    const expectedStatus = event.action === "accept" ? "accepted" : event.action === "modify" ? "modified" : event.action === "reject" ? "rejected" : "deferred";
    if (event.after.status !== expectedStatus || !candidateTransition(event.before.status, expectedStatus)) throw new Error("candidate review transition mismatch");
    if (event.action === "modify" ? event.after.version !== event.before.version + 1 : event.after.version !== event.before.version) {
      throw new Error("candidate review version transition mismatch");
    }
    if (event.before.promotedFactId || event.after.promotedFactId) throw new Error("candidate review cannot include promotion state");
    const immutable = (candidate: FactCandidate) => ({
      id: candidate.id,
      candidateType: candidate.candidateType,
      riskTier: candidate.riskTier,
      sourceClass: candidate.sourceClass,
      sourceArtifactIds: candidate.sourceArtifactIds,
      provenance: candidate.provenance,
      ruleId: candidate.ruleId,
      inputHash: candidate.inputHash,
      profileId: candidate.profileId,
      profileHash: candidate.profileHash,
      ruleHash: candidate.ruleHash,
      conflictGroupId: candidate.conflictGroupId,
      matchedKeyword: candidate.matchedKeyword,
      matchedOffset: candidate.matchedOffset
    });
    if (canonicalJson(immutable(event.before)) !== canonicalJson(immutable(event.after))) throw new Error("candidate review immutable provenance mismatch");
    if (event.action !== "modify") {
      const expectedAfter = FactCandidateSchema.parse({ ...event.before, status: expectedStatus });
      if (canonicalJson(event.after) !== canonicalJson(expectedAfter)) throw new Error("candidate review action changed fields outside its transition");
    }
    const list = eventsByCandidate.get(event.candidateId) ?? [];
    list.push(event);
    eventsByCandidate.set(event.candidateId, list);
  }
  for (const candidate of state.candidates) {
    const events = eventsByCandidate.get(candidate.id) ?? [];
    if (candidate.status !== "pending_review" && events.length === 0) throw new Error("reviewed candidate has no audit event");
    for (let index = 1; index < events.length; index += 1) {
      if (canonicalJson(events[index - 1]!.after) !== canonicalJson(events[index]!.before)) throw new Error("candidate review chain mismatch");
    }
    if (events.length > 0) {
      const { promotedFactId: _promotedFactId, ...currentBeforePromotion } = candidate;
      if (canonicalJson(currentBeforePromotion) !== canonicalJson(events.at(-1)!.after)) throw new Error("candidate state does not match its review audit");
    } else if (candidate.promotedFactId) {
      throw new Error("pending candidate cannot be promoted");
    }
  }
}

async function readValidatedCandidateState(projectRoot: string, projectId: string): Promise<CandidateState> {
  const statePointer = "candidates/state.json";
  const manifestPointer = "candidates/manifest.json";
  const viewPointer = "candidates/review.md";
  try {
    await assertCandidateStateTransactionHistory(projectRoot, projectId);
  } catch (error) {
    const pointer = typeof error === "object" && error !== null && "path" in error && typeof error.path === "string" ? error.path : ".research/candidates/transactions";
    throw new ReviewConsoleReadError("RECOVERY_REQUIRED", safePointer(pointer));
  }
  const [stateText, manifestText, viewText] = await Promise.all([readOptionalText(projectRoot, statePointer), readOptionalText(projectRoot, manifestPointer), readOptionalText(projectRoot, viewPointer)]);
  if (stateText === undefined && manifestText === undefined && viewText === undefined) {
    return CandidateStateSchema.parse({ kind: "candidate-state", version: 1, candidates: [], reviewEvents: [] });
  }
  if (stateText === undefined) throw new ReviewConsoleReadError("REQUIRED_STATE_MISSING", statePointer);
  if (manifestText === undefined) throw new ReviewConsoleReadError("REQUIRED_STATE_MISSING", manifestPointer);
  if (viewText === undefined) throw new ReviewConsoleReadError("REQUIRED_STATE_MISSING", viewPointer);
  const state = await guarded(statePointer, async () => CandidateStateSchema.parse(JSON.parse(stateText)));
  const manifest = await guarded(manifestPointer, async () => CandidateManifestSchema.parse(JSON.parse(manifestText)));
  if (manifest.projectId !== projectId) throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", manifestPointer);
  if (manifest.candidateCount !== state.candidates.length || manifest.reviewEventCount !== state.reviewEvents.length || manifest.stateHash !== sha256(state)) {
    throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", manifestPointer);
  }
  await guarded(statePointer, async () => validateReviewLineage(state));
  const expectedView = ["# Candidate review", "", ...state.candidates.map((candidate) => [
    `## ${candidate.id} (${candidate.status})`,
    `- predicate: ${candidate.predicate}`,
    `- risk tier: ${candidate.riskTier}`,
    `- source locator: ${JSON.stringify(candidate.provenance[0]?.locator)}`,
    ...(candidate.excerpt ? [`- excerpt: ${candidate.excerpt}`] : [])
  ].join("\n")), ""].join("\n");
  if (viewText !== expectedView) throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", viewPointer);
  return state;
}

function candidateSummary(candidate: FactCandidate): CandidateSummary {
  const provenance = candidate.provenance[0]!;
  const currentHash = candidateHash(candidate);
  return CandidateSummarySchema.parse({
    id: candidate.id,
    version: candidate.version,
    status: candidate.status,
    candidateType: candidate.candidateType,
    riskTier: candidate.riskTier,
    predicate: bounded(candidate.predicate, 2_000),
    value: bounded(candidate.value, 2_000),
    ...(candidate.unit ? { unit: bounded(candidate.unit, 2_000) } : {}),
    ...(candidate.period ? { period: bounded(candidate.period, 2_000) } : {}),
    ...(candidate.subjectEntityId ? { subjectEntityId: candidate.subjectEntityId } : {}),
    sourceClass: candidate.sourceClass,
    sourceDocumentId: provenance.sourceDocumentId,
    parserVersion: provenance.parserVersion,
    ...(candidate.promotedFactId ? { promotedFactId: candidate.promotedFactId } : {}),
    ...(candidate.excerpt ? { excerpt: candidate.excerpt } : {}),
    expectedHash: currentHash,
    currentHash,
    pointer: "candidates/state.json"
  });
}

function periodKey(period?: string): string {
  if (!period) return "";
  const end = period.split("/").at(-1) ?? period;
  const timestamp = Date.parse(end);
  if (Number.isFinite(timestamp)) return String(timestamp).padStart(20, "0");
  return end.replace(/\d+/g, (part) => part.padStart(12, "0"));
}

function compareCandidates(left: FactCandidate, right: FactCandidate): number {
  const risk = { high: 0, medium: 1, low: 2 } as const;
  return risk[left.riskTier] - risk[right.riskTier]
    || compareOrdinal(periodKey(right.period), periodKey(left.period))
    || compareOrdinal(left.sourceClass, right.sourceClass)
    || compareOrdinal(left.provenance[0]!.sourceDocumentId, right.provenance[0]!.sourceDocumentId)
    || compareOrdinal(left.predicate, right.predicate)
    || compareOrdinal(left.id, right.id);
}

const CandidateCursorFilterSchema = z.object({
  status: CandidateStatusSchema.optional(),
  promoted: z.boolean().optional()
}).strict();

const CandidateCursorPayloadSchema = z.object({
  version: z.literal(2),
  anchor: z.object({
    candidateId: BoundedIdSchema,
    candidateHash: z.string().regex(/^[0-9a-f]{64}$/)
  }).strict(),
  stateHash: z.string().regex(/^[0-9a-f]{64}$/),
  filter: CandidateCursorFilterSchema,
  sortVersion: z.literal("candidate-risk-period-source-v1")
}).strict();

function canonicalCandidateFilter(filter: z.infer<typeof CandidateListFilterSchema>) {
  return CandidateCursorFilterSchema.parse({
    ...(filter.status !== undefined ? { status: filter.status } : {}),
    ...(filter.promoted !== undefined ? { promoted: filter.promoted } : {})
  });
}

function encodeCandidateCursor(candidate: FactCandidate, stateHash: string, filter: z.infer<typeof CandidateCursorFilterSchema>): string {
  return Buffer.from(JSON.stringify(CandidateCursorPayloadSchema.parse({
    version: 2,
    anchor: { candidateId: candidate.id, candidateHash: candidateHash(candidate) },
    stateHash,
    filter,
    sortVersion: "candidate-risk-period-source-v1"
  })), "utf8").toString("base64url");
}

function decodeCandidateCursor(cursor: string) {
  const decoded = CandidateCursorPayloadSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  if (Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url") !== cursor) throw new Error("candidate cursor is not canonical");
  return decoded;
}

type ApprovalRecord = CommittedInitialBaselineApprovalRecord;

async function readApprovalRecords(projectRoot: string, projectId: string): Promise<ApprovalRecord[]> {
  return readCommittedInitialBaselineApprovalRecords(projectRoot, projectId);
}

function auditSummaries(state: CandidateState, approvals: ApprovalRecord[], limit: number): AuditEventSummary[] {
  const references = [
    ...state.reviewEvents.map((event) => ({ kind: "candidate_review" as const, id: event.id, at: event.reviewedAt, event })),
    ...approvals.map((approval) => ({ kind: "initial_baseline_approval" as const, id: approval.audit.id, at: approval.audit.approvedAt, approval }))
  ].sort((left, right) => compareOrdinal(right.at, left.at) || compareOrdinal(right.id, left.id)).slice(0, limit);
  return references.map((reference) => {
    if (reference.kind === "candidate_review") {
      const event = reference.event;
      return AuditEventSummarySchema.parse({
        kind: "candidate_review",
        id: event.id,
        reviewer: bounded(event.reviewer, 128),
        reason: bounded(event.reason, 2_000),
        at: event.reviewedAt,
        candidateId: event.candidateId,
        candidateHash: event.candidateHash,
        transitions: {
          count: 1,
          items: [{ objectId: event.candidateId, beforeStatus: event.before.status, afterStatus: event.after.status, beforeVersion: event.before.version, afterVersion: event.after.version }]
        },
        pointer: "candidates/state.json"
      });
    }
    const { audit, auditPointer } = reference.approval;
    return AuditEventSummarySchema.parse({
      kind: "initial_baseline_approval",
      id: audit.id,
      reviewer: bounded(audit.reviewer, 128),
      reason: bounded(audit.reason, 2_000),
      at: audit.approvedAt,
      candidateId: audit.candidateId,
      candidateHash: audit.candidateHash,
      transitions: {
        count: audit.claimTransitions.length,
        items: audit.claimTransitions.map((transition) => ({
          objectId: transition.claimId,
          beforeStatus: transition.beforeStatus,
          afterStatus: transition.afterStatus,
          beforeVersion: transition.beforeVersion,
          afterVersion: transition.afterVersion
        }))
      },
      pointer: auditPointer
    });
  });
}

async function validateLegacyBaselineCandidateArchive(projectRoot: string, projectId: string, activeArchivePresent: boolean): Promise<void> {
  const [internalEntries, summaryEntries] = await Promise.all([
    readOptionalProjectDirectory({ projectRoot, pointer: ".research/baseline-candidates/archive", maxEntries: MAX_LEGACY_ARCHIVE_ENTRIES }),
    readOptionalProjectDirectory({ projectRoot, pointer: "research/baseline-candidates/archive", maxEntries: MAX_LEGACY_ARCHIVE_ENTRIES })
  ]);
  if (!activeArchivePresent && internalEntries !== undefined) throw new Error("legacy archive directory is not declared by the active baseline candidate layout");
  if (internalEntries === undefined && summaryEntries === undefined) return;
  if (!activeArchivePresent || internalEntries === undefined || summaryEntries === undefined) throw new Error("legacy candidate archive and summary archive must exist together");
  const rawByStem = new Map<string, Dirent<string>>();
  const auditByStem = new Map<string, Dirent<string>>();
  for (const entry of internalEntries) {
    if (!entry.isFile()) throw new Error("unexpected legacy baseline candidate archive directory");
    if (entry.name.endsWith(".audit.json")) {
      const stem = entry.name.slice(0, -".audit.json".length);
      if (auditByStem.has(stem)) throw new Error("duplicate legacy baseline candidate archive audit");
      auditByStem.set(stem, entry);
    } else if (entry.name.endsWith(".json")) {
      const stem = entry.name.slice(0, -".json".length);
      if (rawByStem.has(stem)) throw new Error("duplicate legacy baseline candidate archive object");
      rawByStem.set(stem, entry);
    } else {
      throw new Error("unexpected legacy baseline candidate archive entry");
    }
  }
  const summariesByStem = new Map<string, Dirent<string>>();
  for (const entry of summaryEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) throw new Error("unexpected legacy baseline candidate summary archive entry");
    const stem = entry.name.slice(0, -".md".length);
    if (summariesByStem.has(stem)) throw new Error("duplicate legacy baseline candidate archive summary");
    summariesByStem.set(stem, entry);
  }
  const stems = [...new Set([...rawByStem.keys(), ...auditByStem.keys(), ...summariesByStem.keys()])].sort(compareOrdinal);
  if (stems.length * 2 !== internalEntries.length || stems.length !== summaryEntries.length) throw new Error("orphan legacy baseline candidate archive record");
  for (const stem of stems) {
    const rawEntry = rawByStem.get(stem);
    const auditEntry = auditByStem.get(stem);
    const summaryEntry = summariesByStem.get(stem);
    if (!rawEntry || !auditEntry || !summaryEntry) throw new Error("legacy baseline candidate archive triple is incomplete");
    const match = /^legacy_(.+)_([0-9a-f]{64})$/.exec(stem);
    if (!match) throw new Error("legacy baseline candidate archive stem is invalid");
    const candidateId = BoundedIdSchema.parse(match[1]);
    const expectedRawHash = match[2]!;
    const [raw, auditText, summary] = await Promise.all([
      readBoundedText(projectRoot, `.research/baseline-candidates/archive/${rawEntry.name}`),
      readBoundedText(projectRoot, `.research/baseline-candidates/archive/${auditEntry.name}`),
      readBoundedText(projectRoot, `research/baseline-candidates/archive/${summaryEntry.name}`)
    ]);
    if (createHash("sha256").update(raw, "utf8").digest("hex") !== expectedRawHash) throw new Error("legacy baseline candidate raw archive hash mismatch");
    const candidate = LegacyBaselineCandidateSnapshotSchema.parse(JSON.parse(raw));
    const audit = LegacyBaselineCandidateArchiveAuditSchema.parse(JSON.parse(auditText));
    const sourcePath = pointerForId(".research/baseline-candidates", candidateId, "json");
    const archivePath = safePointer(`.research/baseline-candidates/archive/${stem}.json`);
    const summaryArchivePath = safePointer(`research/baseline-candidates/archive/${stem}.md`);
    if (candidate.id !== candidateId || candidate.projectId !== projectId || candidate.candidatePath.replaceAll("\\", "/") !== sourcePath) {
      throw new Error("legacy baseline candidate archive object identity mismatch");
    }
    if (audit.projectId !== projectId || audit.candidateId !== candidateId || audit.candidateHash !== expectedRawHash || audit.sourcePath !== sourcePath || audit.archivePath !== archivePath || audit.summaryArchivePath !== summaryArchivePath || audit.summaryHash !== createHash("sha256").update(summary, "utf8").digest("hex")) {
      throw new Error("legacy baseline candidate archive audit binding mismatch");
    }
  }
}

async function readBaselineViewInternal(projectRoot: string, manifest: Manifest, claims: Array<{ object: Claim; pointer: string; hash: string }>, approvals?: ApprovalRecord[]): Promise<BaselineCandidateView> {
  const entries = await readOptionalProjectDirectory({ projectRoot, pointer: ".research/baseline-candidates", maxEntries: MAX_BASELINE_CANDIDATE_ENTRIES });
  const candidates = [] as Array<z.infer<typeof StrictBaselineCandidateSchema>>;
  let archiveDirectorySeen = false;
  if (entries) {
    for (const entry of [...entries].sort((left, right) => compareOrdinal(left.name, right.name))) {
      if (entry.isDirectory() && entry.name === "archive" && !archiveDirectorySeen) {
        archiveDirectorySeen = true;
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error("unexpected baseline candidate directory entry");
      const parsed = StrictBaselineCandidateSchema.parse(JSON.parse(await readBoundedText(projectRoot, `.research/baseline-candidates/${entry.name}`)));
      if (entry.name !== `${parsed.id}.json` || parsed.candidateHash !== hashBaselineCandidate(parsed)) throw new Error("baseline candidate identity or integrity mismatch");
      candidates.push(parsed);
    }
  }
  await validateLegacyBaselineCandidateArchive(projectRoot, manifest.id, archiveDirectorySeen);
  if (manifest.acceptedBaselineId ? candidates.length !== 1 : candidates.length > 1) throw new Error("active baseline candidate layout contains an invalid candidate count");
  const candidate = manifest.acceptedBaselineId
    ? candidates.find((item) => item.id === manifest.acceptedBaselineId)
    : candidates.length === 1 ? candidates[0] : undefined;
  if (manifest.acceptedBaselineId && !candidate) throw new Error("accepted baseline candidate not found");
  if (!manifest.acceptedBaselineId && candidates.length > 1) throw new Error("multiple pending baseline candidates are ambiguous");
  if (!candidate) return BaselineCandidateViewSchema.parse({ state: "none", claimBindings: [] });
  if (candidate.projectId !== manifest.id) throw new Error("baseline candidate project identity mismatch");
  const currentClaims = new Map(claims.map((claim) => [claim.object.id, claim]));
  const baseCandidate = {
    id: candidate.id,
    candidateHash: candidate.candidateHash,
    builtAt: candidate.builtAt,
    counts: {
      claims: Object.keys(candidate.claimVersions).length,
      facts: candidate.factIds.length,
      relationships: candidate.relationshipIds.length,
      watchpoints: candidate.watchpointIds.length
    },
    pointer: candidate.candidatePath
  };
  if (!manifest.acceptedBaselineId) {
    const claimBindings = Object.entries(candidate.claimVersions).sort(([left], [right]) => compareOrdinal(left, right)).map(([claimId, candidateVersion]) => {
      const current = currentClaims.get(claimId);
      if (!current) throw new Error("baseline candidate references an orphan Claim");
      const candidateHash = candidate.contentBindings.claims[claimId];
      if (!candidateHash) throw new Error("baseline candidate Claim content binding is missing");
      const candidateCurrent = candidateVersion === current.object.version && candidateHash === current.hash && current.object.status === "draft";
      return { claimId, candidateVersion, candidateHash, candidateCurrent, currentVersion: current.object.version, currentHash: current.hash, currentStatus: current.object.status, evidenceStrength: current.object.evidenceStrength, pointer: current.pointer };
    });
    return BaselineCandidateViewSchema.parse({ state: "candidate", candidate: baseCandidate, approvable: claimBindings.every((binding) => binding.candidateCurrent), claimBindings });
  }

  const acceptedPointer = pointerForId(".research/baselines", manifest.acceptedBaselineId, "json");
  const accepted = StrictBaselineSchema.parse(JSON.parse(await readBoundedText(projectRoot, acceptedPointer)));
  if (accepted.id !== manifest.acceptedBaselineId || accepted.projectId !== manifest.id) throw new Error("accepted baseline identity mismatch");
  const records = approvals ?? await readApprovalRecords(projectRoot, manifest.id);
  const matching = records.filter((record) => record.audit.candidateId === candidate.id);
  if (matching.length !== 1) throw new Error("accepted baseline requires exactly one committed approval audit");
  const approval = matching[0]!;
  if (approval.audit.candidateHash !== candidate.candidateHash || approval.candidate.hash !== candidate.candidateHash) throw new Error("accepted baseline approval candidate hash mismatch");
  if (canonicalJson(approval.baseline) !== canonicalJson(accepted)) throw new Error("accepted baseline object does not match committed approval journal");
  const boundedApproval = assembleInitialBaselineApprovalSummary(projectRoot, {
    approvalId: approval.audit.id,
    audit: approval.audit,
    baseline: accepted,
    manifestPath: join(projectRoot, "research-project.yaml"),
    journalPath: join(projectRoot, approval.journalPointer),
    auditPath: join(projectRoot, approval.auditPointer)
  });
  if (canonicalJson(accepted.factIds) !== canonicalJson(candidate.factIds)
    || canonicalJson(accepted.relationshipIds) !== canonicalJson(candidate.relationshipIds)
    || canonicalJson(accepted.watchpointIds) !== canonicalJson(candidate.watchpointIds)) {
    throw new Error("accepted baseline object does not match candidate snapshot");
  }
  const transitions = new Map(approval.audit.claimTransitions.map((transition) => [transition.claimId, transition]));
  const acceptedClaimBindings = new Map(approval.claimAfterBindings.map((binding) => [binding.claimId, binding]));
  const claimBindings = Object.entries(candidate.claimVersions).sort(([left], [right]) => compareOrdinal(left, right)).map(([claimId, candidateVersion]) => {
    const current = currentClaims.get(claimId);
    const transition = transitions.get(claimId);
    const acceptedVersion = accepted.claimVersions[claimId];
    const acceptedBinding = acceptedClaimBindings.get(claimId);
    const candidateHash = candidate.contentBindings.claims[claimId];
    if (!current || !transition || !acceptedBinding || !candidateHash || acceptedVersion === undefined
      || transition.beforeVersion !== candidateVersion
      || transition.afterVersion !== acceptedVersion
      || acceptedBinding.candidateHash !== candidateHash
      || acceptedBinding.acceptedSnapshot.object.version !== acceptedVersion
      || current.object.version < acceptedVersion
      || (current.object.version === acceptedVersion && current.hash !== acceptedBinding.acceptedSnapshot.hash)) {
      throw new Error("accepted baseline Claim binding mismatch or orphan");
    }
    return {
      claimId,
      candidateVersion,
      candidateHash,
      acceptedVersion,
      acceptedSnapshot: {
        title: bounded(acceptedBinding.acceptedSnapshot.object.title, 2_000),
        statement: bounded(acceptedBinding.acceptedSnapshot.object.statement, 2_000),
        status: acceptedBinding.acceptedSnapshot.object.status,
        evidenceStrength: acceptedBinding.acceptedSnapshot.object.evidenceStrength,
        version: acceptedBinding.acceptedSnapshot.object.version,
        openQuestions: acceptedBinding.acceptedSnapshot.object.openQuestions.slice(0, 100).map((question) => bounded(question, 2_000)),
        invalidationConditions: acceptedBinding.acceptedSnapshot.object.invalidationConditions.slice(0, 100).map((condition) => bounded(condition, 2_000)),
        hash: acceptedBinding.acceptedSnapshot.hash
      },
      currentVersion: current.object.version,
      currentHash: current.hash,
      currentStatus: current.object.status,
      evidenceStrength: current.object.evidenceStrength,
      pointer: current.pointer
    };
  });
  return BaselineCandidateViewSchema.parse({
    state: "accepted",
    candidate: baseCandidate,
    accepted: {
      id: boundedApproval.acceptedBaselineId,
      acceptedAt: accepted.acceptedAt,
      claimVersions: boundedApproval.claimVersions,
      counts: boundedApproval.counts,
      pointer: acceptedPointer
    },
    approval: {
      id: approval.audit.id,
      reviewer: bounded(approval.audit.reviewer, 128),
      reason: bounded(approval.audit.reason, 2_000),
      approvedAt: approval.audit.approvedAt,
      auditPointer: boundedApproval.auditPointer,
      journalPointer: boundedApproval.journalPointer
    },
    claimBindings
  });
}

async function dogfoodWindow(projectRoot: string, manifest: Manifest, state: CandidateState, window: "baseline" | "update", acceptedBaselineValidated: boolean) {
  const checkpointPointer = safePointer(`.research/dogfood/${window}.checkpoint.json`);
  const checkpoint = await guarded(checkpointPointer, () => readDogfoodCheckpoint(projectRoot, window, { maxBytes: 4 * 1024 * 1024 }));
  if (!checkpoint) return undefined;
  if (checkpoint.version !== 2) throw new ReviewConsoleReadError("UNSUPPORTED_STATE", `.research/dogfood/${window}.checkpoint.json`);
  if (checkpoint.projectId !== manifest.id) throw new Error("dogfood checkpoint project identity mismatch");
  if (new Set(checkpoint.sourceIds).size !== checkpoint.sourceIds.length || new Set(checkpoint.candidateIds).size !== checkpoint.candidateIds.length || checkpoint.candidateCount !== checkpoint.candidateIds.length) {
    throw new Error("dogfood checkpoint duplicate or count mismatch");
  }
  const candidateIds = new Set(state.candidates.map((candidate) => candidate.id));
  if (checkpoint.candidateIds.some((id) => !candidateIds.has(id))) throw new Error("dogfood checkpoint references orphan candidate");
  const promoted = state.candidates.filter((candidate) => candidate.promotedFactId).length;
  if (checkpoint.factCount > promoted) throw new Error("dogfood checkpoint promoted Fact count mismatch");
  const coverage = CoverageSchema.parse(checkpoint.coverage);
  if (coverage.sourcesSelected !== checkpoint.sourceIds.length) throw new Error("dogfood source coverage count mismatch");
  const diagnosticsPointer = safePointer(`.research/dogfood/diagnostics/${window}-${checkpoint.diagnostics.fullHash}.json`);
  if (absolutePointer(projectRoot, checkpoint.diagnostics.fullPath) !== diagnosticsPointer) throw new Error("dogfood diagnostics pointer mismatch");
  const fullDiagnostics = await guarded(diagnosticsPointer, () => readProjectDiagnostics({ projectRoot, pointer: diagnosticsPointer, maxBytes: 16 * 1024 * 1024 }));
  const recomputedDiagnostics = aggregateDiagnostics({ warnings: fullDiagnostics.warnings, diagnostics: fullDiagnostics.diagnostics });
  const checkpointSummary = {
    warningCount: checkpoint.diagnostics.warningCount,
    diagnosticCount: checkpoint.diagnostics.diagnosticCount,
    counts: checkpoint.diagnostics.counts,
    samples: checkpoint.diagnostics.samples
  };
  if (canonicalJson(recomputedDiagnostics) !== canonicalJson(checkpointSummary)) throw new Error("dogfood diagnostic summary integrity mismatch");
  return DogfoodWindowSummarySchema.parse({
    stage: window === "baseline" && acceptedBaselineValidated ? "baseline_complete" : checkpoint.stage,
    sourceCoverage: { selected: coverage.sourcesSelected },
    parserCoverage: { html: coverage.htmlParses, xbrl: coverage.xbrlParses, pdf: coverage.pdfParses, artifacts: coverage.parsedArtifacts },
    parserVersions: checkpoint.parserVersions,
    warningCount: checkpoint.diagnostics.warningCount,
    diagnosticCount: checkpoint.diagnostics.diagnosticCount,
    diagnosticCounts: checkpoint.diagnostics.counts,
    nextRequiredAction: window === "baseline" && acceptedBaselineValidated ? "Run the update window." : bounded(checkpoint.nextRequiredAction, 2_000),
    diagnosticsPointer
  });
}

export async function listCandidateSummaries(projectRoot: string, filterInput: unknown = {}): Promise<CandidatePage> {
  let filter: z.infer<typeof CandidateListFilterSchema>;
  try {
    filter = CandidateListFilterSchema.parse(filterInput);
  } catch {
    throw new ReviewConsoleReadError("INVALID_INPUT", "candidates/state.json");
  }
  return guarded("candidates/state.json", async () => {
    const manifest = await readManifest(projectRoot);
    const state = await readValidatedCandidateState(projectRoot, manifest.id);
    const stateHash = sha256(state);
    const cursorFilter = canonicalCandidateFilter(filter);
    const ordered = state.candidates
      .filter((candidate) => filter.status === undefined || candidate.status === filter.status)
      .filter((candidate) => filter.promoted === undefined || Boolean(candidate.promotedFactId) === filter.promoted)
      .sort(compareCandidates);
    let start = 0;
    if (filter.cursor) {
      let cursor;
      try {
        cursor = decodeCandidateCursor(filter.cursor);
      } catch {
        throw new ReviewConsoleReadError("INVALID_INPUT", "candidates/state.json");
      }
      if (cursor.stateHash !== stateHash || canonicalJson(cursor.filter) !== canonicalJson(cursorFilter)) throw new ReviewConsoleReadError("INVALID_INPUT", "candidates/state.json");
      const index = ordered.findIndex((candidate) => candidate.id === cursor.anchor.candidateId && candidateHash(candidate) === cursor.anchor.candidateHash);
      if (index < 0) throw new ReviewConsoleReadError("INVALID_INPUT", "candidates/state.json");
      start = index + 1;
    }
    const pageCandidates = ordered.slice(start, start + filter.limit);
    const hasNext = start + pageCandidates.length < ordered.length;
    return CandidatePageSchema.parse({
      items: pageCandidates.map(candidateSummary),
      ...(hasNext && pageCandidates.length > 0 ? { nextCursor: encodeCandidateCursor(pageCandidates.at(-1)!, stateHash, cursorFilter) } : {})
    });
  });
}

export async function readCandidateDetail(projectRoot: string, candidateIdInput: string): Promise<CandidateDetail> {
  let candidateId: string;
  try {
    candidateId = SafeIdentifierSchema.parse(candidateIdInput);
  } catch {
    throw new ReviewConsoleReadError("INVALID_INPUT", "candidates/state.json");
  }
  return guarded("candidates/state.json", async () => {
    const manifest = await readManifest(projectRoot);
    const state = await readValidatedCandidateState(projectRoot, manifest.id);
    const candidate = state.candidates.find((item) => item.id === candidateId);
    if (!candidate) throw new ReviewConsoleReadError("NOT_FOUND", "candidates/state.json");
    return resolveCandidateDetailFromValidatedState(projectRoot, candidate);
  });
}

export async function resolveCandidateDetailFromValidatedState(projectRoot: string, candidate: FactCandidate): Promise<CandidateDetail> {
    const summary = candidateSummary(FactCandidateSchema.parse(candidate));
    const provenance = candidate.provenance[0]!;
    if (candidate.sourceArtifactIds[0] !== provenance.artifactId || candidate.sourceClass !== provenance.sourceClass) {
      throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", "candidates/state.json");
    }
    const sourcePointer = safePointer(`extracted/documents/${PortableFileIdentifierSchema.parse(provenance.sourceDocumentId)}/metadata.json`);
    const source = await guarded(sourcePointer, async () => StrictSourceDocumentSchema.parse(JSON.parse(await readBoundedText(projectRoot, sourcePointer))));
    if (source.id !== provenance.sourceDocumentId || source.contentHash !== provenance.sourceHash || source.sourceClass !== provenance.sourceClass || (source.extractedPath !== undefined && source.extractedPath !== sourcePointer)) {
      throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", sourcePointer);
    }
    const locator = provenance.locator as Record<string, unknown>;
    if (locator.sourceHash !== provenance.sourceHash) throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", sourcePointer);
    const exactArtifact = await guarded(sourcePointer, () => readParsedArtifactById({
      projectRoot,
      sourceDocumentId: provenance.sourceDocumentId,
      parserName: provenance.parserName,
      parserVersion: provenance.parserVersion,
      inputHash: provenance.sourceHash,
      artifactId: provenance.artifactId
    }));
    const artifact = exactArtifact.artifact;
    if (artifact.sourceDocumentId !== provenance.sourceDocumentId
      || artifact.sourceHash !== provenance.sourceHash
      || artifact.sourceClass !== provenance.sourceClass
      || artifact.parserName !== provenance.parserName
      || artifact.parserVersion !== provenance.parserVersion
      || canonicalJson(artifact.locator) !== canonicalJson(provenance.locator)) {
      throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", sourcePointer);
    }
    return CandidateDetailSchema.parse({
      ...summary,
      artifactKind: artifact.kind,
      source: {
        id: source.id,
        title: bounded(source.title, 2_000),
        publisher: bounded(source.publisher, 2_000),
        ...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
        ...(source.publishedAt ? { publishedAt: source.publishedAt } : {}),
        observedAt: source.observedAt,
        ...(source.effectivePeriod ? { effectivePeriod: bounded(source.effectivePeriod, 2_000) } : {}),
        parseStatus: source.parseStatus,
        pointer: sourcePointer
      },
      provenance: {
        artifactId: provenance.artifactId,
        sourceDocumentId: provenance.sourceDocumentId,
        sourceHash: provenance.sourceHash,
        sourceClass: provenance.sourceClass,
        parserName: bounded(provenance.parserName, 2_000),
        parserVersion: provenance.parserVersion,
        locator: provenance.locator,
        sourcePointer
      }
    });
}

export async function readCandidateDetailsForConsole<T = CandidateDetail>(input: {
  projectRoot: string;
  projectId: string;
  concurrency?: number;
  readState?: () => Promise<CandidateState>;
  resolveDetail?: (projectRoot: string, candidate: FactCandidate) => Promise<T>;
}): Promise<{ state: CandidateState; details: T[] }> {
  const concurrency = z.number().int().min(1).max(8).parse(input.concurrency ?? 4);
  const state = await (input.readState ?? (() => readValidatedCandidateState(input.projectRoot, input.projectId)))();
  const resolver = input.resolveDetail ?? (resolveCandidateDetailFromValidatedState as (projectRoot: string, candidate: FactCandidate) => Promise<T>);
  const details = new Array<T>(state.candidates.length);
  let nextIndex = 0;
  let failed = false;
  let firstFailure: unknown;
  const worker = async () => {
    while (true) {
      if (failed) return;
      const index = nextIndex;
      if (index >= state.candidates.length) return;
      nextIndex += 1;
      try {
        details[index] = await resolver(input.projectRoot, state.candidates[index]!);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstFailure = error;
        }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, state.candidates.length) }, () => worker()));
  if (failed) throw firstFailure;
  return { state, details };
}

export async function readRecentAuditEvents(projectRoot: string, limitInput: number): Promise<AuditEventSummary[]> {
  let limit: number;
  try {
    limit = z.number().int().min(1).max(100).parse(limitInput);
  } catch {
    throw new ReviewConsoleReadError("INVALID_INPUT", ".research/initial-baseline-approvals/audits");
  }
  return guarded(".research/initial-baseline-approvals/audits", async () => {
    const manifest = await readManifest(projectRoot);
    const [state, approvals] = await Promise.all([
      readValidatedCandidateState(projectRoot, manifest.id),
      readApprovalRecords(projectRoot, manifest.id)
    ]);
    return auditSummaries(state, approvals, limit);
  });
}

export async function readReviewConsoleProjectId(projectRoot: string): Promise<string> {
  return guarded("research-project.yaml", async () => (await readManifest(projectRoot)).id);
}

export async function preflightInitialBaselineRecoveryForConsole(input: {
  projectRoot: string;
  candidateId: string;
  request: unknown;
}): Promise<InitialBaselineConsoleRecoveryAuthorization> {
  let authorization: InitialBaselineConsoleRecoveryAuthorization;
  try {
    authorization = await preflightDomainInitialBaselineRecovery(input);
  } catch (error) {
    const pointer = typeof error === "object" && error !== null && "path" in error && typeof error.path === "string"
      ? safePointer(error.path)
      : ".research/initial-baseline-approvals/journals";
    throw new ReviewConsoleReadError("RECOVERY_REQUIRED", pointer);
  }
  return guarded(authorization.journalPointer, async () => {
    const manifest = await readManifest(input.projectRoot);
    if (manifest.id !== authorization.projectId || manifest.acceptedBaselineId) throw new Error("prepared recovery project identity or accepted baseline state mismatch");
    const scans = await Promise.allSettled([
      readPrimaryEntity(input.projectRoot, manifest),
      readClaims(input.projectRoot),
      readCandidateDetailsForConsole({ projectRoot: input.projectRoot, projectId: manifest.id, concurrency: 4 }),
      readCommittedInitialBaselineApprovalRecords(input.projectRoot, manifest.id, {
        allowPrepared: { id: authorization.journalId, requestHash: authorization.requestHash, candidateId: authorization.candidateId }
      })
    ]);
    const failed = scans.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    const primaryEntity = (scans[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof readPrimaryEntity>>>).value;
    const claims = (scans[1] as PromiseFulfilledResult<Awaited<ReturnType<typeof readClaims>>>).value;
    const candidateDetails = (scans[2] as PromiseFulfilledResult<Awaited<ReturnType<typeof readCandidateDetailsForConsole>>>).value;
    const approvals = (scans[3] as PromiseFulfilledResult<ApprovalRecord[]>).value;
    const state = candidateDetails.state;
    if (primaryEntity.id !== manifest.primaryEntityId) throw new Error("prepared recovery primary Entity mismatch");
    const baseline = await readBaselineViewInternal(input.projectRoot, manifest, claims, approvals);
    if (baseline.state !== "candidate" || baseline.candidate.id !== authorization.candidateId || baseline.candidate.candidateHash !== authorization.candidateHash) {
      throw new Error("prepared recovery baseline candidate mismatch");
    }
    await Promise.all([
      dogfoodWindow(input.projectRoot, manifest, state, "baseline", false),
      dogfoodWindow(input.projectRoot, manifest, state, "update", false)
    ]);
    return authorization;
  });
}

export async function readBaselineCandidateView(projectRoot: string): Promise<BaselineCandidateView> {
  return guarded(".research/baseline-candidates", async () => {
    const manifest = await readManifest(projectRoot);
    const [claims, approvals] = await Promise.all([readClaims(projectRoot), readApprovalRecords(projectRoot, manifest.id)]);
    return readBaselineViewInternal(projectRoot, manifest, claims, approvals);
  });
}

export async function readProjectOverview(projectRoot: string): Promise<ProjectOverview> {
  return guarded("research-project.yaml", async () => {
    const manifest = await readManifest(projectRoot);
    const [primaryEntity, claims, state, approvals] = await Promise.all([
      readPrimaryEntity(projectRoot, manifest),
      guarded("research/claims", () => readClaims(projectRoot)),
      guarded("candidates/state.json", () => readValidatedCandidateState(projectRoot, manifest.id)),
      guarded(".research/initial-baseline-approvals/audits", () => readApprovalRecords(projectRoot, manifest.id))
    ]);
    const baseline = await guarded(".research/baseline-candidates", () => readBaselineViewInternal(projectRoot, manifest, claims, approvals));
    const acceptedBaselineValidated = baseline.state === "accepted";
    const [baselineDogfood, updateDogfood] = await Promise.all([
      dogfoodWindow(projectRoot, manifest, state, "baseline", acceptedBaselineValidated),
      dogfoodWindow(projectRoot, manifest, state, "update", acceptedBaselineValidated)
    ]);
    const audits = auditSummaries(state, approvals, 1);
    const lifecycle = {
      total: state.candidates.length,
      pending: state.candidates.filter((candidate) => candidate.status === "pending_review").length,
      accepted: state.candidates.filter((candidate) => candidate.status === "accepted").length,
      modified: state.candidates.filter((candidate) => candidate.status === "modified").length,
      rejected: state.candidates.filter((candidate) => candidate.status === "rejected").length,
      deferred: state.candidates.filter((candidate) => candidate.status === "deferred").length,
      promoted: state.candidates.filter((candidate) => candidate.promotedFactId).length
    };
    return ProjectOverviewSchema.parse({
      project: {
        id: manifest.id,
        name: bounded(manifest.name, 2_000),
        status: manifest.status,
        ...(manifest.acceptedBaselineId ? { acceptedBaselineId: manifest.acceptedBaselineId } : {}),
        primaryEntity
      },
      ...(baseline.state === "accepted" ? { acceptedBaseline: {
        id: baseline.accepted.id,
        acceptedAt: baseline.accepted.acceptedAt,
        counts: baseline.accepted.counts,
        pointer: baseline.accepted.pointer
      } } : {}),
      claims: claims.map(({ object, pointer, hash }) => ({
        id: object.id,
        title: bounded(object.title, 2_000),
        statement: bounded(object.statement, 2_000),
        status: object.status,
        evidenceStrength: object.evidenceStrength,
        version: object.version,
        currentHash: hash,
        ...(object.userConfirmedAt ? { userConfirmedAt: object.userConfirmedAt } : {}),
        openQuestions: object.openQuestions.slice(0, 100).map((question) => bounded(question, 2_000)),
        invalidationConditions: object.invalidationConditions.slice(0, 100).map((condition) => bounded(condition, 2_000)),
        pointer
      })),
      candidateLifecycle: lifecycle,
      dogfood: { ...(baselineDogfood ? { baseline: baselineDogfood } : {}), ...(updateDogfood ? { update: updateDogfood } : {}) },
      ...(audits[0] ? { recentAudit: audits[0] } : {})
    });
  });
}
