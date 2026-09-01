import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { CandidateReviewActionSchema, FactSchema, CandidateReviewEventSchema, FactCandidateSchema, SafeIdentifierSchema, SourceDocumentSchema, type CandidateReviewAction, type CandidateReviewEvent, type Fact, type FactCandidate, type SourceDocument } from "../domain/schemas.js";
import { validateFact } from "../evidence/fact-gate.js";
import { withFileMutex } from "../storage/file-mutex.js";
import { atomicWriteText } from "../storage/atomic-write.js";
import { withProjectStateMutex } from "../storage/project-state-coordinator.js";
import { actionStatus, candidateTransition } from "./review.js";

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

export interface CandidateReviewInput {
  action: CandidateReviewAction;
  reviewer: string;
  reason: string;
  expectedVersion: number;
  expectedHash: string;
  reviewedAt?: string;
  replacement?: Record<string, unknown>;
}

export interface CandidatePromotionInput {
  sourceDocument: SourceDocument;
  expectedSubjectEntityId: string;
  expectedVersion?: number;
  expectedHash?: string;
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

function statePaths(root: string) {
  return {
    directory: join(root, "candidates"),
    state: join(root, "candidates", "state.json"),
    manifest: join(root, "candidates", "manifest.json"),
    view: join(root, "candidates", "review.md"),
    mutex: join(root, "candidates", "state.mutex")
  };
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
  const paths = statePaths(root);
  let stateText: string;
  let manifestText: string;
  try {
    stateText = await readFile(paths.state, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        await readFile(paths.manifest, "utf8");
        throw new Error("candidate manifest exists without state; refusing incomplete state");
      } catch (manifestError) {
        if ((manifestError as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
        throw manifestError;
      }
    }
    throw error;
  }
  try {
    manifestText = await readFile(paths.manifest, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("candidate state exists without manifest; refusing incomplete state");
    throw error;
  }
  const state = CandidateStateSchema.parse(JSON.parse(stateText));
  const manifest = CandidateManifestSchema.parse(JSON.parse(manifestText));
  if (projectId !== undefined && manifest.projectId !== projectId) throw new Error("candidate state project identity mismatch");
  if (manifest.candidateCount !== state.candidates.length || manifest.reviewEventCount !== state.reviewEvents.length || manifest.stateHash !== stateHash(state)) {
    throw new Error("candidate state integrity check failed");
  }
  const ids = new Set<string>();
  for (const candidate of state.candidates) {
    if (ids.has(candidate.id)) throw new Error("duplicate candidate id in state");
    ids.add(candidate.id);
  }
  return state;
}

async function writeStateUnlocked(root: string, state: z.infer<typeof CandidateStateSchema>, projectId: string): Promise<void> {
  const paths = statePaths(root);
  const parsed = CandidateStateSchema.parse(state);
  const manifest = CandidateManifestSchema.parse({
    kind: "candidate-state-manifest",
    version: 1,
    candidateCount: parsed.candidates.length,
    reviewEventCount: parsed.reviewEvents.length,
    stateHash: stateHash(parsed),
    projectId
  });
  await mkdir(paths.directory, { recursive: true });
  await atomicWriteText(paths.state, `${JSON.stringify(parsed, null, 2)}\n`);
  await atomicWriteText(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  const view = ["# Candidate review", "", ...parsed.candidates.map((candidate) => [
    `## ${candidate.id} (${candidate.status})`,
    `- predicate: ${candidate.predicate}`,
    `- risk tier: ${candidate.riskTier}`,
    `- source locator: ${JSON.stringify(candidate.provenance[0]?.locator)}`,
    ...(candidate.excerpt ? [`- excerpt: ${candidate.excerpt}`] : [])
  ].join("\n")), ""].join("\n");
  await atomicWriteText(paths.view, view);
}

async function readFacts(path: string): Promise<Fact[]> {
  try {
    const text = await readFile(path, "utf8");
    return text.split(/\r?\n/).filter(Boolean).map((line) => FactSchema.parse(JSON.parse(line)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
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
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
      const candidate = (await readStateUnlocked(this.input.root, this.input.projectId)).candidates.find((item) => item.id === id);
      if (!candidate) throw new Error(`candidate not found: ${id}`);
      return candidate;
    });
  }

  async list(status?: FactCandidate["status"]): Promise<FactCandidate[]> {
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
      const candidates = (await readStateUnlocked(this.input.root, this.input.projectId)).candidates;
      return status ? candidates.filter((candidate) => candidate.status === status) : candidates;
    });
  }

  async lifecycleSummary(): Promise<CandidateLifecycleSummary> {
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      return { candidateCount: state.candidates.length, reviewEventCount: state.reviewEvents.length, promotedCount: state.candidates.filter((candidate) => candidate.promotedFactId).length };
    });
  }

  async reviews(candidateId: string): Promise<CandidateReviewEvent[]> {
    return withFileMutex(statePaths(this.input.root).mutex, async () => (await readStateUnlocked(this.input.root, this.input.projectId)).reviewEvents.filter((event) => event.candidateId === candidateId));
  }

  async create(candidate: FactCandidate): Promise<FactCandidate> {
    const parsed = FactCandidateSchema.parse(candidate);
    if (parsed.status !== "pending_review") throw new Error("new candidates must start pending_review");
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      if (state.candidates.some((item) => item.id === parsed.id)) throw new Error(`candidate already exists: ${parsed.id}`);
      const next = [...state.candidates, parsed];
      await writeStateUnlocked(this.input.root, { ...state, candidates: next }, this.input.projectId);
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
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const existingById = new Map(state.candidates.map((candidate) => [candidate.id, candidate]));
      const additions: FactCandidate[] = [];
      for (const candidate of parsed) {
        const existing = existingById.get(candidate.id);
        if (!existing) additions.push(candidate);
        else if (canonicalJson(candidateIdentity(existing)) !== canonicalJson(candidateIdentity(candidate))) throw new Error(`candidate identity changed for ${candidate.id}`);
      }
      if (additions.length > 0) await writeStateUnlocked(this.input.root, { ...state, candidates: [...state.candidates, ...additions] }, this.input.projectId);
      return [...state.candidates, ...additions];
    });
  }

  async archivePending(input: { ids: string[]; reason: string; reviewer: string; now?: string }): Promise<CandidateArchiveResult> {
    if (input.ids.length === 0 || new Set(input.ids).size !== input.ids.length) throw new Error("archive requires unique pending candidate ids");
    if (!input.reason.trim() || !input.reviewer.trim()) throw new Error("archive reason and reviewer are required");
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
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
        await writeStateUnlocked(this.input.root, { ...state, candidates: state.candidates.filter((candidate) => !input.ids.includes(candidate.id)) }, this.input.projectId);
      }
      return { status: allAlreadyArchived ? "already_archived" : "archived", archivePaths, auditPath };
    });
  }

  async review(id: string, input: CandidateReviewInput): Promise<{ object: FactCandidate; event: CandidateReviewEvent }> {
    if (!input.reviewer.trim() || !input.reason.trim()) throw new Error("reviewer and reason are required");
    if (!Number.isInteger(input.expectedVersion) || !/^[0-9a-f]{64}$/i.test(input.expectedHash)) throw new Error("expected candidate version and hash are required");
    return withFileMutex(statePaths(this.input.root).mutex, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const current = state.candidates.find((candidate) => candidate.id === id);
      if (!current) throw new Error(`candidate not found: ${id}`);
      if (current.version !== input.expectedVersion || this.hash(current) !== input.expectedHash) throw new Error("stale candidate version or hash");
      if (current.promotedFactId) throw new Error("promoted candidate cannot be reviewed");
      const action = CandidateReviewActionSchema.parse(input.action);
      const nextStatus = actionStatus(action);
      if (!candidateTransition(current.status, nextStatus)) throw new Error(`invalid candidate state transition: ${current.status} -> ${nextStatus}`);
      let next: FactCandidate;
      if (action === "modify") {
        const replacement = input.replacement;
        if (!replacement || Object.keys(replacement).length === 0) throw new Error("modify requires explicit replacement fields");
        const allowed = new Set(["subjectEntityId", "predicate", "value", "unit", "period", "excerpt"]);
        if (Object.keys(replacement).some((key) => !allowed.has(key))) throw new Error("candidate provenance and locator are immutable");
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
      await writeStateUnlocked(this.input.root, { ...state, candidates: state.candidates.map((candidate) => candidate.id === id ? next : candidate), reviewEvents: [...state.reviewEvents, event] }, this.input.projectId);
      return { object: next, event };
    });
  }

  async promote(id: string, input?: CandidatePromotionInput): Promise<Fact> {
    // Fixed lock order: project state outer, candidate state inner.
    return withProjectStateMutex(this.input.root, () => withFileMutex(statePaths(this.input.root).mutex, async () => {
      const state = await readStateUnlocked(this.input.root, this.input.projectId);
      const candidate = state.candidates.find((item) => item.id === id);
      if (!candidate) throw new Error(`candidate not found: ${id}`);
      if (input?.expectedVersion !== undefined || input?.expectedHash !== undefined) {
        if (!input || !Number.isInteger(input.expectedVersion) || !/^[0-9a-f]{64}$/i.test(input.expectedHash ?? "")) {
          throw new Error("expected candidate version and hash must be supplied together");
        }
        if (candidate.version !== input.expectedVersion || this.hash(candidate) !== input.expectedHash) {
          throw new Error("stale candidate version or hash");
        }
      }
      if (candidate.status !== "accepted" && candidate.status !== "modified") throw new Error("candidate requires accepted or modified review before promotion");
      if (candidate.riskTier === "low") throw new Error("low-risk metadata candidates do not become Facts");
      if (candidate.promotedFactId) throw new Error(`candidate already promoted: ${candidate.promotedFactId}`);
      const review = state.reviewEvents.find((event) => event.candidateId === id && event.after.id === candidate.id && event.after.version === candidate.version && event.after.status === candidate.status && this.hash(event.after) === this.hash(candidate));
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
      const factsPath = join(this.input.root, "extracted", "documents", sourceDocument.id, "facts.jsonl");
      const existingFacts = await readFacts(factsPath);
      const existing = existingFacts.find((item) => item.id === fact.id);
      if (existing) throw new Error("fact already exists but candidate promotion state is incomplete");
      await mkdir(join(this.input.root, "extracted", "documents", sourceDocument.id), { recursive: true });
      await atomicWriteText(factsPath, `${[...existingFacts, fact].sort((left, right) => left.id.localeCompare(right.id)).map((item) => JSON.stringify(item)).join("\n")}\n`);
      const promoted = FactCandidateSchema.parse({ ...candidate, promotedFactId: fact.id });
      await writeStateUnlocked(this.input.root, { ...state, candidates: state.candidates.map((item) => item.id === id ? promoted : item) }, this.input.projectId);
      return fact;
    }));
  }
}
