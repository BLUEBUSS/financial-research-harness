import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { CandidateReviewActionSchema, FactSchema, CandidateReviewEventSchema, FactCandidateSchema, SafeIdentifierSchema, SourceDocumentSchema, type CandidateReviewAction, type CandidateReviewEvent, type Fact, type FactCandidate, type SourceDocument } from "../domain/schemas.js";
import { validateFact } from "../evidence/fact-gate.js";
import { atomicWriteText } from "../storage/atomic-write.js";
import { ProjectStateRecoveryRequiredError, withProjectStateMutex } from "../storage/project-state-coordinator.js";
import { actionStatus, candidateTransition } from "./review.js";
import { StaleStateError } from "../domain/errors.js";
import {
  atomicWriteProjectText,
  ProjectPathIntegrityError,
  readOptionalProjectText,
  readProjectText,
  withProjectFileMutex
} from "../storage/project-path.js";
import {
  commitCandidateStateTransaction,
  recoverCandidateStateTransaction,
  type CandidateStateAtomicStage,
  type CandidateStateTransactionStage
} from "../storage/candidate-state-transaction.js";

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
const StrictFactSchema = FactSchema.strict();

export interface CandidateReviewInput {
  action: CandidateReviewAction;
  reviewer: string;
  reason: string;
  expectedVersion: number;
  expectedHash: string;
  reviewedAt?: string;
  replacement?: Record<string, unknown>;
  onStateStage?: (stage: CandidateStateTransactionStage) => Promise<void>;
  onStateAtomicStage?: (stage: CandidateStateAtomicStage) => Promise<void>;
}

export interface CandidatePromotionInput {
  sourceDocument: SourceDocument;
  expectedSubjectEntityId: string;
  expectedVersion?: number;
  expectedHash?: string;
  onStage?: (stage: "fact_written_before_state") => Promise<void>;
  onStateStage?: (stage: CandidateStateTransactionStage) => Promise<void>;
  onStateAtomicStage?: (stage: CandidateStateAtomicStage) => Promise<void>;
}

export interface CandidateLifecycleSummary {
  candidateCount: number;
  reviewEventCount: number;
  promotedCount: number;
}

export interface CandidateArchiveResult {
  status: "archived" | "already_archived";
  archivePaths: string[];
  auditPath: string;
}

const candidatePointers = {
  state: "candidates/state.json",
  manifest: "candidates/manifest.json",
  view: "candidates/review.md",
  mutex: ".research/mutexes/candidate-state.sqlite"
} as const;

const MAX_CANDIDATE_STATE_BYTES = 64 * 1024 * 1024;
const MAX_FACTS_BYTES = 64 * 1024 * 1024;

function withCandidateMutex<T>(root: string, operation: () => Promise<T>): Promise<T> {
  return withProjectFileMutex(root, candidatePointers.mutex, operation);
}

function archiveDirectory(root: string): string {
  return join(root, ".research", "candidates", "archive");
}

function parseArchiveFileName(name: string): { id: string; hash: string } | undefined {
  const match = /^(.+)-([0-9a-f]{64})\.json$/i.exec(name);
  return match ? { id: match[1]!, hash: match[2]!.toLowerCase() } : undefined;
}

function emptyState() {
  return CandidateStateSchema.parse({ kind: "candidate-state", version: 1, candidates: [], reviewEvents: [] });
}

function stateHash(state: z.infer<typeof CandidateStateSchema>): string {
  return createHash("sha256").update(canonicalJson(state), "utf8").digest("hex");
}

function candidateIdentity(candidate: FactCandidate): unknown {
  return {
    id: candidate.id,
    candidateType: candidate.candidateType,
    riskTier: candidate.riskTier,
    subjectEntityId: candidate.subjectEntityId,
    predicate: candidate.predicate,
    sourceClass: candidate.sourceClass,
    sourceArtifactIds: candidate.sourceArtifactIds,
    provenance: candidate.provenance,
    ruleId: candidate.ruleId,
    inputHash: candidate.inputHash,
    profileId: candidate.profileId,
    profileHash: candidate.profileHash,
    ruleHash: candidate.ruleHash
  };
}

async function readStateUnlocked(root: string, projectId: string): Promise<z.infer<typeof CandidateStateSchema>> {
  await recoverCandidateStateTransaction(root, projectId);
  const [stateText, manifestText, viewText] = await Promise.all([
    readOptionalProjectText({ projectRoot: root, pointer: candidatePointers.state, maxBytes: MAX_CANDIDATE_STATE_BYTES }),
    readOptionalProjectText({ projectRoot: root, pointer: candidatePointers.manifest, maxBytes: 4 * 1024 * 1024 }),
    readOptionalProjectText({ projectRoot: root, pointer: candidatePointers.view, maxBytes: 16 * 1024 * 1024 })
  ]);
  if (stateText === undefined && manifestText === undefined && viewText === undefined) return emptyState();
  if (stateText === undefined) throw new Error("candidate manifest exists without state; refusing incomplete state");
  if (manifestText === undefined) throw new Error("candidate state exists without manifest; refusing incomplete state");
  if (viewText === undefined) throw new ProjectStateRecoveryRequiredError(candidatePointers.view);
  let state: z.infer<typeof CandidateStateSchema>;
  let manifest: z.infer<typeof CandidateManifestSchema>;
  try {
    state = CandidateStateSchema.parse(JSON.parse(stateText));
  } catch {
    throw new ProjectStateRecoveryRequiredError(candidatePointers.state);
  }
  try {
    manifest = CandidateManifestSchema.parse(JSON.parse(manifestText));
  } catch {
    throw new ProjectStateRecoveryRequiredError(candidatePointers.manifest);
  }
  if (manifest.projectId !== projectId) throw new ProjectStateRecoveryRequiredError(candidatePointers.manifest);
  if (manifest.candidateCount !== state.candidates.length || manifest.reviewEventCount !== state.reviewEvents.length || manifest.stateHash !== stateHash(state)) {
    throw new ProjectStateRecoveryRequiredError(candidatePointers.manifest);
  }
  const ids = new Set<string>();
  for (const candidate of state.candidates) {
    if (ids.has(candidate.id)) throw new ProjectStateRecoveryRequiredError(candidatePointers.state);
    ids.add(candidate.id);
  }
  if (viewText !== reviewView(state)) throw new ProjectStateRecoveryRequiredError(candidatePointers.view);
  return state;
}

function stateOperationId(kind: string, identity: string, payload: unknown): string {
  const digest = createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex").slice(0, 16);
  return SafeIdentifierSchema.parse(`${kind}_${identity.slice(0, 32)}_${digest}`);
}

async function writeStateUnlocked(
  root: string,
  state: z.infer<typeof CandidateStateSchema>,
  projectId: string,
  operationId: string,
  onStateStage?: (stage: CandidateStateTransactionStage) => Promise<void>,
  onStateAtomicStage?: (stage: CandidateStateAtomicStage) => Promise<void>
): Promise<void> {
  const parsed = CandidateStateSchema.parse(state);
  const manifest = CandidateManifestSchema.parse({
    kind: "candidate-state-manifest",
    version: 1,
    candidateCount: parsed.candidates.length,
    reviewEventCount: parsed.reviewEvents.length,
    stateHash: stateHash(parsed),
    projectId
  });
  await commitCandidateStateTransaction({
    projectRoot: root,
    projectId,
    operationId,
    after: {
      state: `${JSON.stringify(parsed, null, 2)}\n`,
      manifest: `${JSON.stringify(manifest, null, 2)}\n`,
      view: reviewView(parsed)
    },
    onStage: onStateStage,
    onAtomicStage: onStateAtomicStage
  });
}

function reviewView(state: z.infer<typeof CandidateStateSchema>): string {
  return ["# Candidate review", "", ...state.candidates.map((candidate) => [
    `## ${candidate.id} (${candidate.status})`,
    `- predicate: ${candidate.predicate}`,
    `- risk tier: ${candidate.riskTier}`,
    `- source locator: ${JSON.stringify(candidate.provenance[0]?.locator)}`,
    ...(candidate.excerpt ? [`- excerpt: ${candidate.excerpt}`] : [])
  ].join("\n")), ""].join("\n");
}

async function readFacts(root: string, pointer: string): Promise<Fact[]> {
  try {
    const text = await readOptionalProjectText({ projectRoot: root, pointer, maxBytes: MAX_FACTS_BYTES });
    if (text === undefined) return [];
    const facts = text.split(/\r?\n/).filter(Boolean).map((line) => StrictFactSchema.parse(JSON.parse(line)));
    if (new Set(facts.map((fact) => fact.id)).size !== facts.length) throw new Error("duplicate Fact id");
    return facts;
  } catch (error) {
    if (error instanceof ProjectPathIntegrityError) throw error;
    throw new ProjectStateRecoveryRequiredError(pointer);
  }
}

export class CandidateStore {
  constructor(private readonly input: { root: string; projectId: string }) {
    SafeIdentifierSchema.parse(input.projectId);
  }

  hash(candidate: FactCandidate): string {
    return createHash("sha256").update(canonicalJson(FactCandidateSchema.parse(candidate)), "utf8").digest("hex");
  }

  async read(id: string): Promise<FactCandidate> {
    return withCandidateMutex(this.input.root, async () => {
      const candidate = (await readStateUnlocked(this.input.root, this.input.projectId)).candidates.find((item) => item.id === id);
      if (!candidate) throw new Error(`candidate not found: ${id}`);
      return candidate;
    });
  }

  async list(status?: FactCandidate["status"]): Promise<FactCandidate[]> {
    return withCandidateMutex(this.input.root, async () => {
      const candidates = (await readStateUnlocked(this.input.root, this.input.projectId)).candidates;
      return status ? candidates.filter((candidate) => candidate.status === status) : candidates;
    });
  }

  async lifecycleSummary(): Promise<CandidateLifecycleSummary> {
    return withCandidateMutex(this.input.root, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      return { candidateCount: state.candidates.length, reviewEventCount: state.reviewEvents.length, promotedCount: state.candidates.filter((candidate) => candidate.promotedFactId).length };
    });
  }

  async reviews(candidateId: string): Promise<CandidateReviewEvent[]> {
    return withCandidateMutex(this.input.root, async () => (await readStateUnlocked(this.input.root, this.input.projectId)).reviewEvents.filter((event) => event.candidateId === candidateId));
  }

  async create(candidate: FactCandidate): Promise<FactCandidate> {
    const parsed = FactCandidateSchema.parse(candidate);
    if (parsed.status !== "pending_review") throw new Error("new candidates must start pending_review");
    return withCandidateMutex(this.input.root, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      if (state.candidates.some((item) => item.id === parsed.id)) throw new Error(`candidate already exists: ${parsed.id}`);
      const next = [...state.candidates, parsed];
      await writeStateUnlocked(this.input.root, { ...state, candidates: next }, this.input.projectId, stateOperationId("create", parsed.id, parsed));
      return parsed;
    });
  }

  async bulkSync(candidates: FactCandidate[]): Promise<FactCandidate[]> {
    const parsed = candidates.map((candidate) => FactCandidateSchema.parse(candidate));
    const inputIds = new Set<string>();
    for (const candidate of parsed) {
      if (candidate.status !== "pending_review" || candidate.promotedFactId) throw new Error("bulk candidate sync accepts only new pending candidates");
      if (inputIds.has(candidate.id)) throw new Error(`duplicate candidate id in bulk sync: ${candidate.id}`);
      inputIds.add(candidate.id);
    }
    return withCandidateMutex(this.input.root, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const existingById = new Map(state.candidates.map((candidate) => [candidate.id, candidate]));
      const additions: FactCandidate[] = [];
      for (const candidate of parsed) {
        const existing = existingById.get(candidate.id);
        if (!existing) additions.push(candidate);
        else if (canonicalJson(candidateIdentity(existing)) !== canonicalJson(candidateIdentity(candidate))) throw new Error(`candidate identity changed for ${candidate.id}`);
      }
      if (additions.length > 0) await writeStateUnlocked(this.input.root, { ...state, candidates: [...state.candidates, ...additions] }, this.input.projectId, stateOperationId("bulk_sync", "candidates", additions));
      return [...state.candidates, ...additions];
    });
  }

  async archivePending(input: { ids: string[]; reason: string; reviewer: string; now?: string }): Promise<CandidateArchiveResult> {
    if (input.ids.length === 0 || new Set(input.ids).size !== input.ids.length) throw new Error("archive requires unique pending candidate ids");
    if (!input.reason.trim() || !input.reviewer.trim()) throw new Error("archive reason and reviewer are required");
    return withCandidateMutex(this.input.root, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const byId = new Map(state.candidates.map((candidate) => [candidate.id, candidate]));
      const targetCandidates: FactCandidate[] = [];
      const alreadyArchived = new Map<string, string>();
      for (const id of input.ids) {
        const target = byId.get(id);
        if (!target) {
          const matches = (await readdir(archiveDirectory(this.input.root)).catch(() => [])).filter((name) => parseArchiveFileName(name)?.id === id);
          if (matches.length !== 1) throw new Error(`candidate not found for archive: ${id}`);
          const archiveName = matches[0]!;
          const parsedName = parseArchiveFileName(archiveName);
          const archived = FactCandidateSchema.parse(JSON.parse(await readFile(join(archiveDirectory(this.input.root), archiveName), "utf8")));
          if (!parsedName || parsedName.id !== id || archived.id !== id || this.hash(archived) !== parsedName.hash) throw new Error(`candidate archive identity or integrity failure for ${id}`);
          alreadyArchived.set(id, join(archiveDirectory(this.input.root), matches[0]!));
          continue;
        }
        if (target.status !== "pending_review" || target.promotedFactId) throw new Error(`candidate ${id} is not untouched pending_review`);
        if (state.reviewEvents.some((event) => event.candidateId === id)) throw new Error(`candidate ${id} already has a review event`);
        targetCandidates.push(target);
      }
      await mkdir(archiveDirectory(this.input.root), { recursive: true });
      const archivePaths: string[] = [...alreadyArchived.values()];
      let allAlreadyArchived = true;
      for (const target of targetCandidates) {
        const content = `${JSON.stringify(target, null, 2)}\n`;
        const contentHash = this.hash(target);
        const path = join(archiveDirectory(this.input.root), `${target.id}-${contentHash}.json`);
        try {
          const existing = await readFile(path, "utf8");
          if (existing !== content) throw new Error(`candidate archive collision for ${target.id}`);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          await atomicWriteText(path, content);
          allAlreadyArchived = false;
        }
        archivePaths.push(path);
      }
      const auditHash = createHash("sha256").update(canonicalJson({ ids: input.ids.slice().sort(), archivePaths }), "utf8").digest("hex");
      const auditPath = join(archiveDirectory(this.input.root), `pending-${auditHash}.audit.json`);
      if (targetCandidates.length === 0) return { status: "already_archived", archivePaths, auditPath };
      const audit = `${JSON.stringify({ kind: "financial-research-candidate-archive", version: 1, candidateIds: input.ids.slice().sort(), archivePaths, reason: input.reason.trim(), reviewer: input.reviewer.trim(), archivedAt: input.now ?? new Date().toISOString() }, null, 2)}\n`;
      try {
        const existing = await readFile(auditPath, "utf8");
        if (existing !== audit) throw new Error("candidate archive audit collision; refusing overwrite");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await atomicWriteText(auditPath, audit);
        allAlreadyArchived = false;
      }
      if (state.candidates.some((candidate) => input.ids.includes(candidate.id))) {
        await writeStateUnlocked(this.input.root, { ...state, candidates: state.candidates.filter((candidate) => !input.ids.includes(candidate.id)) }, this.input.projectId, stateOperationId("archive", input.ids[0]!, input.ids));
      }
      return { status: allAlreadyArchived ? "already_archived" : "archived", archivePaths, auditPath };
    });
  }

  async review(id: string, input: CandidateReviewInput): Promise<{ object: FactCandidate; event: CandidateReviewEvent }> {
    if (!input.reviewer.trim() || !input.reason.trim()) throw new Error("reviewer and reason are required");
    if (!Number.isInteger(input.expectedVersion) || !/^[0-9a-f]{64}$/i.test(input.expectedHash)) throw new Error("expected candidate version and hash are required");
    return withCandidateMutex(this.input.root, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const current = state.candidates.find((candidate) => candidate.id === id);
      if (!current) throw new Error(`candidate not found: ${id}`);
      if (current.version !== input.expectedVersion || this.hash(current) !== input.expectedHash) throw new StaleStateError("candidates/state.json");
      if (current.promotedFactId) throw new Error("promoted candidate cannot be reviewed");
      const action = CandidateReviewActionSchema.parse(input.action);
      const nextStatus = actionStatus(action);
      if (!candidateTransition(current.status, nextStatus)) throw new Error(`invalid candidate state transition: ${current.status} -> ${nextStatus}`);
      let next: FactCandidate;
      if (action === "modify") {
        const replacement = input.replacement;
        if (!replacement || Object.keys(replacement).length === 0) throw new Error("modify requires explicit replacement fields");
        const allowedFields = ["subjectEntityId", "predicate", "value", "unit", "period", "excerpt"] as const;
        const allowed = new Set<string>(allowedFields);
        if (Object.keys(replacement).some((key) => !allowed.has(key))) throw new Error("candidate provenance and locator are immutable");
        const currentFields = current as unknown as Record<string, unknown>;
        if (!allowedFields.some((key) => Object.prototype.hasOwnProperty.call(replacement, key) && replacement[key] !== currentFields[key])) {
          throw new Error("modify replacement must change candidate semantics; no-op rejected");
        }
        next = FactCandidateSchema.parse({ ...current, ...replacement, status: "modified", version: current.version + 1 });
      } else {
        next = FactCandidateSchema.parse({ ...current, status: nextStatus });
      }
      const event = CandidateReviewEventSchema.parse({
        kind: "candidate_review_event",
        id: `review_${id}_${state.reviewEvents.length + 1}`,
        candidateId: id,
        candidateVersion: current.version,
        candidateHash: this.hash(current),
        action,
        reviewer: input.reviewer,
        reason: input.reason,
        reviewedAt: input.reviewedAt ?? new Date().toISOString(),
        before: current,
        after: next
      });
      await writeStateUnlocked(
        this.input.root,
        { ...state, candidates: state.candidates.map((candidate) => candidate.id === id ? next : candidate), reviewEvents: [...state.reviewEvents, event] },
        this.input.projectId,
        stateOperationId("review", id, event),
        input.onStateStage,
        input.onStateAtomicStage
      );
      return { object: next, event };
    });
  }

  async promote(id: string, input?: CandidatePromotionInput): Promise<Fact> {
    // Fixed lock order: project state outer, candidate state inner.
    return withProjectStateMutex(this.input.root, () => withCandidateMutex(this.input.root, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const candidate = state.candidates.find((item) => item.id === id);
      if (!candidate) throw new Error(`candidate not found: ${id}`);
      const candidateBeforePromotion = candidate.promotedFactId
        ? FactCandidateSchema.parse((({ promotedFactId: _promotedFactId, ...before }) => before)(candidate))
        : candidate;
      if (input?.expectedVersion !== undefined || input?.expectedHash !== undefined) {
        if (!input || !Number.isInteger(input.expectedVersion) || !/^[0-9a-f]{64}$/i.test(input.expectedHash ?? "")) {
          throw new Error("expected candidate version and hash must be supplied together");
        }
        const allowedHashes = candidate.promotedFactId
          ? new Set([this.hash(candidate), this.hash(candidateBeforePromotion)])
          : new Set([this.hash(candidate)]);
        if (candidate.version !== input.expectedVersion || !allowedHashes.has(input.expectedHash!)) {
          throw new StaleStateError("candidates/state.json");
        }
      }
      if (candidate.status !== "accepted" && candidate.status !== "modified") throw new Error("candidate requires accepted or modified review before promotion");
      if (candidate.riskTier === "low") throw new Error("low-risk metadata candidates do not become Facts");
      const review = state.reviewEvents.find((event) => event.candidateId === id && event.after.id === candidateBeforePromotion.id && event.after.version === candidateBeforePromotion.version && event.after.status === candidateBeforePromotion.status && this.hash(event.after) === this.hash(candidateBeforePromotion));
      if (!review) throw new Error("candidate has no matching review event");
      if (!input) throw new Error("source document is required for promotion");
      const sourceDocument = SourceDocumentSchema.parse(input.sourceDocument);
      const provenance = candidate.provenance[0];
      if (candidate.sourceArtifactIds.length !== 1 || !provenance || provenance.artifactId !== candidate.sourceArtifactIds[0]) throw new Error("candidate provenance is inconsistent");
      if (!provenance || provenance.sourceDocumentId !== sourceDocument.id || provenance.sourceHash !== sourceDocument.contentHash || provenance.sourceClass !== sourceDocument.sourceClass) throw new Error("candidate source identity does not match promotion source");
      if (!candidate.subjectEntityId || candidate.subjectEntityId !== input.expectedSubjectEntityId) throw new Error("candidate subject identity does not match promotion request");
      if (candidate.candidateType === "structured" && (candidate.riskTier === "medium" || candidate.riskTier === "high") && (!candidate.unit || !candidate.period)) throw new Error("structured medium/high candidate requires unit and period");
      const fact = FactSchema.parse({
        id: `fact_${candidate.id}`,
        subjectEntityId: candidate.subjectEntityId,
        predicate: candidate.predicate,
        value: candidate.value,
        ...(candidate.unit ? { unit: candidate.unit } : {}),
        ...(candidate.period ? { period: candidate.period } : {}),
        sourceDocumentId: sourceDocument.id,
        sourceLocator: canonicalJson(provenance.locator),
        extractionStatus: "reviewed"
      });
      const gate = validateFact({ fact, sourceDocument, expectedSubjectEntityId: input.expectedSubjectEntityId });
      if (!gate.accepted) throw new Error(`fact gate rejected candidate: ${gate.errors.join("; ")}`);
      const factsPointer = `extracted/documents/${SafeIdentifierSchema.parse(sourceDocument.id)}/facts.jsonl`;
      const existingFacts = await readFacts(this.input.root, factsPointer);
      const matching = existingFacts.filter((item) => item.id === fact.id);
      const exactExisting = matching.length === 1 && canonicalJson(matching[0]) === canonicalJson(fact);
      if (candidate.promotedFactId) {
        if (candidate.promotedFactId !== fact.id || !exactExisting) throw new ProjectStateRecoveryRequiredError(factsPointer);
        return fact;
      }
      const promoted = FactCandidateSchema.parse({ ...candidate, promotedFactId: fact.id });
      if (matching.length > 0 && !exactExisting) throw new ProjectStateRecoveryRequiredError(factsPointer);
      if (!exactExisting) {
        await atomicWriteProjectText({
          projectRoot: this.input.root,
          pointer: factsPointer,
          content: `${[...existingFacts, fact].sort((left, right) => left.id.localeCompare(right.id)).map((item) => JSON.stringify(item)).join("\n")}\n`,
          maxBytes: MAX_FACTS_BYTES
        });
        await input.onStage?.("fact_written_before_state");
      }
      await writeStateUnlocked(
        this.input.root,
        { ...state, candidates: state.candidates.map((item) => item.id === id ? promoted : item) },
        this.input.projectId,
        stateOperationId("promote", id, fact),
        input.onStateStage,
        input.onStateAtomicStage
      );
      return fact;
    }));
  }
}
