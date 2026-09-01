import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { candidateTransition } from "../candidates/review.js";
import {
  BaselineCandidateSchema,
  BaselineSchema,
  CandidateReviewEventSchema,
  ClaimSchema,
  EntitySchema,
  FactCandidateSchema,
  InitialBaselineApprovalAuditSchema,
  PortableFileIdentifierSchema,
  SafeIdentifierSchema,
  SafeRelativePathSchema,
  SourceDocumentSchema,
  type FactCandidate
} from "../domain/schemas.js";
import { readDiagnostics } from "../dogfood/diagnostics.js";
import { readDogfoodCheckpoint } from "../dogfood/run.js";
import { hashBaselineCandidate } from "../project/baseline-candidate.js";
import { assembleInitialBaselineApprovalSummary } from "../project/initial-baseline-approval-adapter.js";
import { ProjectManifestSchema } from "../project/manifest.js";
import { assertJournalIntegrity, type CommittedInitialBaselineApprovalJournal } from "../storage/initial-baseline-approval-journal.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import {
  AuditEventSummarySchema,
  BaselineCandidateViewSchema,
  CandidateDetailSchema,
  CandidateListFilterSchema,
  CandidateSummarySchema,
  DogfoodWindowSummarySchema,
  ProjectOverviewSchema,
  ReviewConsoleErrorCodeSchema,
  type AuditEventSummary,
  type BaselineCandidateView,
  type CandidateDetail,
  type CandidateSummary,
  type ProjectOverview
} from "./contracts.js";

const StrictManifestSchema = ProjectManifestSchema.strict();
const StrictEntitySchema = EntitySchema.strict();
const StrictClaimSchema = ClaimSchema.strict();
const StrictSourceDocumentSchema = SourceDocumentSchema.strict();
const StrictBaselineCandidateSchema = BaselineCandidateSchema;
const StrictBaselineSchema = BaselineSchema.strict();

const CandidateStateSchema = z.object({
  kind: z.literal("candidate-state"),
  version: z.literal(1),
  candidates: z.array(FactCandidateSchema),
  reviewEvents: z.array(CandidateReviewEventSchema)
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
  return value.length <= limit ? value : value.slice(0, limit);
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
  if (error instanceof z.ZodError || error instanceof SyntaxError) return "INVALID_PROJECT_STATE";
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (code === "ENOENT") return "REQUIRED_STATE_MISSING";
  if (code === "PROJECT_STATE_RECOVERY_REQUIRED") return "RECOVERY_REQUIRED";
  const message = error instanceof Error ? error.message : "";
  if (/recovery|prepared journal/i.test(message)) return "RECOVERY_REQUIRED";
  if (/not found/i.test(message)) return "NOT_FOUND";
  if (/pointer|path.*(?:escape|outside|within)|portable/i.test(message)) return "POINTER_ESCAPE";
  if (/integrity|hash|tamper|mismatch|duplicate|orphan|inconsistent|collision|unexpected|transition|changed fields/i.test(message)) return "INTEGRITY_CHECK_FAILED";
  return "INVALID_PROJECT_STATE";
}

async function guarded<T>(pointer: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ReviewConsoleReadError) throw error;
    throw new ReviewConsoleReadError(classifyError(error), pointer);
  }
}

async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readOptionalDirectory(path: string): Promise<Dirent<string>[] | undefined> {
  try {
    return await readdir(path, { withFileTypes: true, encoding: "utf8" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readManifest(projectRoot: string): Promise<Manifest> {
  return StrictManifestSchema.parse(parseYaml(await readFile(join(projectRoot, "research-project.yaml"), "utf8")));
}

async function readPrimaryEntity(projectRoot: string, manifest: Manifest) {
  const pointer = pointerForId("research/company", manifest.primaryEntityId, "md");
  if (!manifest.entities.includes(manifest.primaryEntityId)) throw new Error("primary entity manifest identity mismatch");
  const parsed = parseMarkdownObject(await readFile(join(projectRoot, pointer), "utf8"), StrictEntitySchema);
  if (parsed.object.id !== manifest.primaryEntityId) throw new Error("primary entity identity mismatch");
  return {
    id: parsed.object.id,
    name: bounded(parsed.object.name, 2_000),
    type: parsed.object.type,
    pointer
  };
}

async function readClaims(projectRoot: string): Promise<Array<{ object: Claim; pointer: string }>> {
  const directory = join(projectRoot, "research", "claims");
  const entries = await readdir(directory, { withFileTypes: true });
  const claims: Array<{ object: Claim; pointer: string }> = [];
  const ids = new Set<string>();
  for (const entry of [...entries].sort((left, right) => compareOrdinal(left.name, right.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) throw new Error("unexpected Claim directory entry");
    const pointer = safePointer(`research/claims/${entry.name}`);
    const parsed = parseMarkdownObject(await readFile(join(directory, entry.name), "utf8"), StrictClaimSchema);
    PortableFileIdentifierSchema.parse(parsed.object.id);
    if (entry.name !== `${parsed.object.id}.md`) throw new Error("Claim filename identity mismatch");
    if (ids.has(parsed.object.id)) throw new Error("duplicate Claim id");
    ids.add(parsed.object.id);
    claims.push({ object: parsed.object, pointer });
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

async function readCandidateState(projectRoot: string, projectId: string): Promise<CandidateState> {
  const statePath = join(projectRoot, "candidates", "state.json");
  const manifestPath = join(projectRoot, "candidates", "manifest.json");
  const [stateText, manifestText] = await Promise.all([readOptionalText(statePath), readOptionalText(manifestPath)]);
  if (stateText === undefined && manifestText === undefined) {
    return CandidateStateSchema.parse({ kind: "candidate-state", version: 1, candidates: [], reviewEvents: [] });
  }
  if (stateText === undefined || manifestText === undefined) throw new Error("candidate state and manifest are inconsistent");
  const state = CandidateStateSchema.parse(JSON.parse(stateText));
  const manifest = CandidateManifestSchema.parse(JSON.parse(manifestText));
  if (manifest.projectId !== projectId) throw new Error("candidate state project identity mismatch");
  if (manifest.candidateCount !== state.candidates.length || manifest.reviewEventCount !== state.reviewEvents.length || manifest.stateHash !== sha256(state)) {
    throw new Error("candidate state integrity check failed");
  }
  validateReviewLineage(state);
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

interface ApprovalRecord {
  journal: CommittedInitialBaselineApprovalJournal;
  audit: z.infer<typeof InitialBaselineApprovalAuditSchema>;
  auditPointer: string;
  journalPointer: string;
}

async function readApprovalRecords(projectRoot: string, projectId: string): Promise<ApprovalRecord[]> {
  const journalDirectory = join(projectRoot, ".research", "initial-baseline-approvals", "journals");
  const auditDirectory = join(projectRoot, ".research", "initial-baseline-approvals", "audits");
  const [journalEntries, auditEntries] = await Promise.all([readOptionalDirectory(journalDirectory), readOptionalDirectory(auditDirectory)]);
  if (journalEntries === undefined && auditEntries === undefined) return [];
  if (journalEntries === undefined || auditEntries === undefined) throw new Error("approval journal and audit directories are inconsistent");
  const journals = new Map<string, CommittedInitialBaselineApprovalJournal>();
  for (const entry of [...journalEntries].sort((left, right) => compareOrdinal(left.name, right.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error("unexpected approval journal directory entry");
    const parsed = assertJournalIntegrity(JSON.parse(await readFile(join(journalDirectory, entry.name), "utf8")), entry.name);
    if (parsed.status !== "committed") throw new Error("prepared journal requires recovery");
    if (parsed.request.projectId !== projectId) throw new Error("approval journal project identity mismatch");
    if (journals.has(parsed.id)) throw new Error("duplicate approval journal id");
    journals.set(parsed.id, parsed);
  }
  const records: ApprovalRecord[] = [];
  const auditIds = new Set<string>();
  for (const entry of [...auditEntries].sort((left, right) => compareOrdinal(left.name, right.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error("unexpected approval audit directory entry");
    const content = await readFile(join(auditDirectory, entry.name), "utf8");
    const audit = InitialBaselineApprovalAuditSchema.strict().parse(JSON.parse(content));
    if (entry.name !== `${audit.id}.json` || audit.projectId !== projectId) throw new Error("approval audit filename or project identity mismatch");
    if (auditIds.has(audit.id)) throw new Error("duplicate approval audit id");
    auditIds.add(audit.id);
    const journal = journals.get(audit.id);
    if (!journal || canonicalJson(journal.audit) !== canonicalJson(audit) || journal.auditFile.content !== content) throw new Error("orphan or tampered approval audit");
    records.push({
      journal,
      audit,
      auditPointer: safePointer(`.research/initial-baseline-approvals/audits/${entry.name}`),
      journalPointer: safePointer(`.research/initial-baseline-approvals/journals/${audit.id}.json`)
    });
  }
  if (journals.size !== records.length) throw new Error("orphan approval journal");
  return records;
}

function auditSummaries(state: CandidateState, approvals: ApprovalRecord[]): AuditEventSummary[] {
  const candidateAudits = state.reviewEvents.map((event) => AuditEventSummarySchema.parse({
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
  }));
  const baselineAudits = approvals.map(({ audit, auditPointer }) => AuditEventSummarySchema.parse({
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
  }));
  return [...candidateAudits, ...baselineAudits].sort((left, right) => compareOrdinal(right.at, left.at) || compareOrdinal(right.id, left.id));
}

async function readBaselineViewInternal(projectRoot: string, manifest: Manifest, claims: Array<{ object: Claim; pointer: string }>, approvals?: ApprovalRecord[]): Promise<BaselineCandidateView> {
  const directory = join(projectRoot, ".research", "baseline-candidates");
  const entries = await readOptionalDirectory(directory);
  const candidates = [] as Array<z.infer<typeof StrictBaselineCandidateSchema>>;
  if (entries) {
    for (const entry of [...entries].sort((left, right) => compareOrdinal(left.name, right.name))) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error("unexpected baseline candidate directory entry");
      const parsed = StrictBaselineCandidateSchema.parse(JSON.parse(await readFile(join(directory, entry.name), "utf8")));
      if (entry.name !== `${parsed.id}.json` || parsed.candidateHash !== hashBaselineCandidate(parsed)) throw new Error("baseline candidate identity or integrity mismatch");
      candidates.push(parsed);
    }
  }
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
      return { claimId, candidateVersion, currentVersion: current.object.version, currentStatus: current.object.status, evidenceStrength: current.object.evidenceStrength, pointer: current.pointer };
    });
    return BaselineCandidateViewSchema.parse({ state: "candidate", candidate: baseCandidate, claimBindings });
  }

  const acceptedPointer = pointerForId(".research/baselines", manifest.acceptedBaselineId, "json");
  const accepted = StrictBaselineSchema.parse(JSON.parse(await readFile(join(projectRoot, acceptedPointer), "utf8")));
  if (accepted.id !== manifest.acceptedBaselineId || accepted.projectId !== manifest.id) throw new Error("accepted baseline identity mismatch");
  const records = approvals ?? await readApprovalRecords(projectRoot, manifest.id);
  const matching = records.filter((record) => record.audit.candidateId === candidate.id);
  if (matching.length !== 1) throw new Error("accepted baseline requires exactly one committed approval audit");
  const approval = matching[0]!;
  if (approval.audit.candidateHash !== candidate.candidateHash || approval.journal.candidate.hash !== candidate.candidateHash) throw new Error("accepted baseline approval candidate hash mismatch");
  if (canonicalJson(approval.journal.baseline.object) !== canonicalJson(accepted)) throw new Error("accepted baseline object does not match committed approval journal");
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
  const claimBindings = Object.entries(candidate.claimVersions).sort(([left], [right]) => compareOrdinal(left, right)).map(([claimId, candidateVersion]) => {
    const current = currentClaims.get(claimId);
    const transition = transitions.get(claimId);
    const acceptedVersion = accepted.claimVersions[claimId];
    if (!current || !transition || acceptedVersion === undefined || transition.beforeVersion !== candidateVersion || transition.afterVersion !== acceptedVersion || current.object.version < acceptedVersion) {
      throw new Error("accepted baseline Claim binding mismatch or orphan");
    }
    return {
      claimId,
      candidateVersion,
      acceptedVersion,
      currentVersion: current.object.version,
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

async function dogfoodWindow(projectRoot: string, manifest: Manifest, state: CandidateState, window: "baseline" | "update") {
  const checkpoint = await readDogfoodCheckpoint(projectRoot, window);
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
  await readDiagnostics(join(projectRoot, diagnosticsPointer));
  return DogfoodWindowSummarySchema.parse({
    stage: checkpoint.stage,
    sourceCoverage: { selected: coverage.sourcesSelected },
    parserCoverage: { html: coverage.htmlParses, xbrl: coverage.xbrlParses, pdf: coverage.pdfParses, artifacts: coverage.parsedArtifacts },
    parserVersions: checkpoint.parserVersions,
    warningCount: checkpoint.diagnostics.warningCount,
    diagnosticCount: checkpoint.diagnostics.diagnosticCount,
    diagnosticCounts: checkpoint.diagnostics.counts,
    nextRequiredAction: bounded(checkpoint.nextRequiredAction, 2_000),
    diagnosticsPointer
  });
}

export async function listCandidateSummaries(projectRoot: string, filterInput: unknown = {}): Promise<CandidateSummary[]> {
  let filter: z.infer<typeof CandidateListFilterSchema>;
  try {
    filter = CandidateListFilterSchema.parse(filterInput);
  } catch {
    throw new ReviewConsoleReadError("INVALID_INPUT", "candidates/state.json");
  }
  return guarded("candidates/state.json", async () => {
    const manifest = await readManifest(projectRoot);
    const state = await readCandidateState(projectRoot, manifest.id);
    return state.candidates
      .filter((candidate) => filter.status === undefined || candidate.status === filter.status)
      .sort(compareCandidates)
      .map(candidateSummary);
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
    const state = await readCandidateState(projectRoot, manifest.id);
    const candidate = state.candidates.find((item) => item.id === candidateId);
    if (!candidate) throw new ReviewConsoleReadError("NOT_FOUND", "candidates/state.json");
    const summary = candidateSummary(candidate);
    const provenance = candidate.provenance[0]!;
    const sourcePointer = safePointer(`extracted/documents/${PortableFileIdentifierSchema.parse(provenance.sourceDocumentId)}/metadata.json`);
    const source = await guarded(sourcePointer, async () => StrictSourceDocumentSchema.parse(JSON.parse(await readFile(join(projectRoot, sourcePointer), "utf8"))));
    if (source.id !== provenance.sourceDocumentId || source.contentHash !== provenance.sourceHash || source.sourceClass !== provenance.sourceClass || (source.extractedPath !== undefined && source.extractedPath !== sourcePointer)) {
      throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", sourcePointer);
    }
    const locator = provenance.locator as Record<string, unknown>;
    if (locator.sourceHash !== provenance.sourceHash) throw new ReviewConsoleReadError("INTEGRITY_CHECK_FAILED", sourcePointer);
    return CandidateDetailSchema.parse({
      ...summary,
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
  });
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
      readCandidateState(projectRoot, manifest.id),
      readApprovalRecords(projectRoot, manifest.id)
    ]);
    return auditSummaries(state, approvals).slice(0, limit);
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
      readClaims(projectRoot),
      readCandidateState(projectRoot, manifest.id),
      readApprovalRecords(projectRoot, manifest.id)
    ]);
    const [baseline, baselineDogfood, updateDogfood] = await Promise.all([
      readBaselineViewInternal(projectRoot, manifest, claims, approvals),
      dogfoodWindow(projectRoot, manifest, state, "baseline"),
      dogfoodWindow(projectRoot, manifest, state, "update")
    ]);
    const audits = auditSummaries(state, approvals);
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
      claims: claims.map(({ object, pointer }) => ({
        id: object.id,
        title: bounded(object.title, 2_000),
        statement: bounded(object.statement, 2_000),
        status: object.status,
        evidenceStrength: object.evidenceStrength,
        version: object.version,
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
