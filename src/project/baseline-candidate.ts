import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ZodType } from "zod";
import {
  BaselineCandidateSchema,
  BaselineCandidateSnapshotSchema,
  ClaimSchema,
  FactSchema,
  InitialBaselineApprovalRequestSchema,
  PortableFileIdentifierSchema,
  RelationshipSchema,
  WatchpointSchema,
  type BaselineCandidate,
  type InitialBaselineApprovalRequest
} from "../domain/schemas.js";
import { canonicalJson } from "../change/assessment-hash.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { assertSafeObjectId } from "../storage/object-store.js";
import { BaselineStore } from "../storage/baseline-store.js";
import {
  parsePersistedProjectState,
  withProjectStateMutex
} from "../storage/project-state-coordinator.js";
import { parseManifest } from "./manifest.js";
import { StaleStateError } from "../domain/errors.js";
import {
  atomicWriteProjectText,
  listProjectDirectory,
  ProjectPathIntegrityError,
  readOptionalProjectText,
  readProjectText
} from "../storage/project-path.js";
import { BoundedFileReadError } from "../storage/bounded-file.js";

const StrictClaimBindingSchema = ClaimSchema.strict();
const StrictFactBindingSchema = FactSchema.strict();
const StrictRelationshipBindingSchema = RelationshipSchema.strict();
const StrictWatchpointBindingSchema = WatchpointSchema.strict();

export { projectStateMutexPath, withProjectStateMutex } from "../storage/project-state-coordinator.js";

export function hashBaselineCandidate(candidate: unknown): string {
  if (!candidate || typeof candidate !== "object") throw new Error("baseline candidate must be an object");
  const { candidateHash: _candidateHash, ...snapshot } = candidate as Record<string, unknown>;
  const validated = BaselineCandidateSnapshotSchema.parse(snapshot);
  return createHash("sha256").update(canonicalJson(validated), "utf8").digest("hex");
}

export function hashBaselineObject(object: unknown): string {
  return createHash("sha256").update(canonicalJson(object), "utf8").digest("hex");
}

export function hashBaselineMarkdownObject(input: { object: unknown; body: string }): string {
  return hashBaselineObject({
    object: input.object,
    body: input.body.replace(/\r\n?/g, "\n")
  });
}

function parseClaimMarkdownSnapshot(input: unknown): { object: ReturnType<typeof StrictClaimBindingSchema.parse>; body: string } {
  if (!input || typeof input !== "object") throw new Error("current Claim snapshot must be an object");
  const record = input as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== 2 || keys[0] !== "body" || keys[1] !== "object" || typeof record.body !== "string") {
    throw new Error("current Claim snapshot must strictly contain object and body");
  }
  return { object: StrictClaimBindingSchema.parse(record.object), body: record.body };
}

async function readDirectoryOrEmpty(projectRoot: string, pointer: string) {
  return listProjectDirectory({ projectRoot, pointer, allowMissing: true });
}

async function readTextOrEmpty(projectRoot: string, pointer: string): Promise<string> {
  return await readOptionalProjectText({ projectRoot, pointer, maxBytes: 64 * 1024 * 1024 }) ?? "";
}

function validateInitialBaselineApprovalRequest(
  candidateInput: unknown,
  requestInput: unknown,
  currentClaimsInput: readonly unknown[]
): InitialBaselineApprovalRequest {
  const candidate = BaselineCandidateSchema.parse(candidateInput);
  if (candidate.candidateHash !== hashBaselineCandidate(candidate)) {
    throw new Error("baseline candidate hash does not match its canonical snapshot");
  }
  const request = InitialBaselineApprovalRequestSchema.parse(requestInput);
  if (request.projectId !== candidate.projectId || request.candidateId !== candidate.id) {
    throw new Error("initial baseline approval does not match the candidate identity");
  }
  if (request.expectedCandidateHash !== candidate.candidateHash) {
    throw new StaleStateError(candidate.candidatePath);
  }

  const currentClaims = new Map<string, { object: ReturnType<typeof StrictClaimBindingSchema.parse>; body: string }>();
  for (const input of currentClaimsInput) {
    const snapshot = parseClaimMarkdownSnapshot(input);
    const claim = snapshot.object;
    PortableFileIdentifierSchema.parse(claim.id);
    if (currentClaims.has(claim.id)) throw new Error(`duplicate current Claim ${claim.id}`);
    currentClaims.set(claim.id, snapshot);
  }

  const expectedClaimIds = Object.keys(candidate.claimVersions).sort();
  const approvalClaimIds = request.claimApprovals.map((approval) => approval.claimId).sort();
  if (canonicalJson(approvalClaimIds) !== canonicalJson(expectedClaimIds)) {
    throw new Error("initial baseline approval must cover the complete candidate Claim set");
  }
  const currentClaimIds = [...currentClaims.keys()].sort();
  if (canonicalJson(currentClaimIds) !== canonicalJson(expectedClaimIds)) {
    throw new Error("current Claims must exactly match the candidate Claim binding set");
  }
  for (const approval of request.claimApprovals) {
    const claimSnapshot = currentClaims.get(approval.claimId);
    if (!claimSnapshot) throw new Error(`current Claim ${approval.claimId} is missing`);
    const claim = claimSnapshot.object;
    if (candidate.claimVersions[approval.claimId] !== approval.expectedVersion) {
      throw new StaleStateError(`research/claims/${approval.claimId}.md`);
    }
    if (claim.version !== approval.expectedVersion) {
      throw new StaleStateError(`research/claims/${approval.claimId}.md`);
    }
    const currentHash = hashBaselineMarkdownObject(claimSnapshot);
    if (candidate.contentBindings.claims[approval.claimId] !== currentHash || approval.expectedClaimHash !== currentHash) {
      throw new StaleStateError(`research/claims/${approval.claimId}.md`);
    }
    if (claim.evidenceStrength !== approval.expectedEvidenceStrength) {
      throw new StaleStateError(`research/claims/${approval.claimId}.md`);
    }
  }
  return request;
}

async function readObjectBindings<T extends { id: string }>(
  root: string,
  directory: string,
  schema: ZodType<T>,
  objectType: string
): Promise<{ ids: string[]; bindings: Record<string, string> }> {
  const entries = await readDirectoryOrEmpty(root, directory);
  const ids: string[] = [];
  const bindings: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new ProjectPathIntegrityError(`${directory}/${entry.name}`);
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const relativePath = `${directory}/${entry.name}`;
    const content = await readProjectText({ projectRoot: root, pointer: relativePath, maxBytes: 16 * 1024 * 1024 });
    const parsed = parsePersistedProjectState(objectType, relativePath, () => parseMarkdownObject(content, schema));
    const object = parsed.object;
    if (Object.prototype.hasOwnProperty.call(bindings, object.id)) throw new Error(`duplicate object id ${object.id} in ${directory}`);
    ids.push(object.id);
    bindings[object.id] = hashBaselineMarkdownObject(parsed);
  }
  return { ids: ids.sort(), bindings };
}

export interface CurrentProjectSnapshot {
  projectId: string;
  claimVersions: Record<string, number>;
  factIds: string[];
  relationshipIds: string[];
  watchpointIds: string[];
  contentBindings: BaselineCandidate["contentBindings"];
  claims: Array<{ object: ReturnType<typeof StrictClaimBindingSchema.parse>; body: string }>;
}

export async function readCurrentProjectSnapshot(projectRoot: string): Promise<CurrentProjectSnapshot> {
  const manifestContent = await readProjectText({ projectRoot, pointer: "research-project.yaml", maxBytes: 16 * 1024 * 1024 });
  const manifest = parsePersistedProjectState("ProjectManifest", "research-project.yaml", () => parseManifest(manifestContent));
  const claimEntries = await readDirectoryOrEmpty(projectRoot, "research/claims");
  const claimVersions: Record<string, number> = {};
  const claimBindings: Record<string, string> = {};
  const claims: CurrentProjectSnapshot["claims"] = [];
  for (const entry of claimEntries) {
    if (entry.isSymbolicLink()) throw new ProjectPathIntegrityError(`research/claims/${entry.name}`);
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const relativePath = `research/claims/${entry.name}`;
    const content = await readProjectText({ projectRoot, pointer: relativePath, maxBytes: 16 * 1024 * 1024 });
    const parsed = parsePersistedProjectState("Claim", relativePath, () => parseMarkdownObject(content, StrictClaimBindingSchema));
    const claim = parsed.object;
    PortableFileIdentifierSchema.parse(claim.id);
    if (Object.prototype.hasOwnProperty.call(claimVersions, claim.id)) throw new Error(`duplicate Claim id ${claim.id}`);
    claimVersions[claim.id] = claim.version;
    claimBindings[claim.id] = hashBaselineMarkdownObject(parsed);
    claims.push(parsed);
  }

  const documentEntries = await readDirectoryOrEmpty(projectRoot, "extracted/documents");
  const factIds: string[] = [];
  const factBindings: Record<string, string> = {};
  for (const entry of documentEntries) {
    if (entry.isSymbolicLink()) throw new ProjectPathIntegrityError(`extracted/documents/${entry.name}`);
    if (!entry.isDirectory()) continue;
    const content = await readTextOrEmpty(projectRoot, `extracted/documents/${entry.name}/facts.jsonl`);
    for (const [index, line] of content.split(/\r?\n/).entries()) {
      if (!line) continue;
      const relativePath = `extracted/documents/${entry.name}/facts.jsonl:${index + 1}`;
      const fact = parsePersistedProjectState("Fact", relativePath, () => StrictFactBindingSchema.parse(JSON.parse(line)));
      if (Object.prototype.hasOwnProperty.call(factBindings, fact.id)) throw new Error(`duplicate Fact id ${fact.id}`);
      factIds.push(fact.id);
      factBindings[fact.id] = hashBaselineObject(fact);
    }
  }

  const relationships = await readObjectBindings(projectRoot, "research/relationships", StrictRelationshipBindingSchema, "Relationship");
  const watchpoints = await readObjectBindings(projectRoot, "research/watchpoints", StrictWatchpointBindingSchema, "Watchpoint");
  return {
    projectId: manifest.id,
    claimVersions,
    factIds: factIds.sort(),
    relationshipIds: relationships.ids,
    watchpointIds: watchpoints.ids,
    contentBindings: {
      claims: claimBindings,
      facts: factBindings,
      relationships: relationships.bindings,
      watchpoints: watchpoints.bindings
    },
    claims
  };
}

async function validateBaselineCandidateAgainstCurrentProject(input: {
  projectRoot: string;
  candidate: unknown;
}): Promise<{ candidate: BaselineCandidate; claims: CurrentProjectSnapshot["claims"] }> {
  const candidate = BaselineCandidateSchema.parse(input.candidate);
  const current = await readCurrentProjectSnapshot(input.projectRoot);
  if (candidate.projectId !== current.projectId) {
    throw new Error(`baseline candidate project ${candidate.projectId} does not match manifest project ${current.projectId}`);
  }
  if (candidate.candidateHash !== hashBaselineCandidate(candidate)) {
    throw new Error("baseline candidate hash does not match its canonical snapshot");
  }
  const candidateContentSnapshot = {
    claimVersions: candidate.claimVersions,
    factIds: candidate.factIds,
    relationshipIds: candidate.relationshipIds,
    watchpointIds: candidate.watchpointIds,
    contentBindings: candidate.contentBindings
  };
  const currentContentSnapshot = {
    claimVersions: current.claimVersions,
    factIds: current.factIds,
    relationshipIds: current.relationshipIds,
    watchpointIds: current.watchpointIds,
    contentBindings: current.contentBindings
  };
  if (canonicalJson(candidateContentSnapshot) !== canonicalJson(currentContentSnapshot)) {
    throw new StaleStateError(candidate.candidatePath);
  }
  return { candidate, claims: current.claims };
}

async function preflightInitialBaselineApprovalUnlocked(input: {
  projectRoot: string;
  candidateId: string;
  request: unknown;
}): Promise<{
  candidate: BaselineCandidate;
  request: InitialBaselineApprovalRequest;
  claims: CurrentProjectSnapshot["claims"];
}> {
  const candidateId = PortableFileIdentifierSchema.parse(input.candidateId);
  const candidatePointer = `.research/baseline-candidates/${candidateId}.json`;
  const candidateContent = await readProjectText({ projectRoot: input.projectRoot, pointer: candidatePointer, maxBytes: 16 * 1024 * 1024 });
  const candidate = parsePersistedProjectState("BaselineCandidate", candidatePointer, () => BaselineCandidateSchema.parse(JSON.parse(candidateContent)));
  if (candidate.id !== candidateId) throw new Error("baseline candidate identity does not match its path");
  const current = await validateBaselineCandidateAgainstCurrentProject({ projectRoot: input.projectRoot, candidate });
  const request = validateInitialBaselineApprovalRequest(candidate, input.request, current.claims);
  return { candidate, request, claims: current.claims };
}

export async function preflightInitialBaselineApproval(input: {
  projectRoot: string;
  candidateId: string;
  request: unknown;
}): Promise<{
  candidate: BaselineCandidate;
  request: InitialBaselineApprovalRequest;
  claims: CurrentProjectSnapshot["claims"];
}> {
  return preflightInitialBaselineApprovalUnlocked(input);
}

async function buildBaselineCandidateUnlocked(input: {
  projectRoot: string;
  candidateId?: string;
  now?: string;
}): Promise<BaselineCandidate> {
  const current = await readCurrentProjectSnapshot(input.projectRoot);
  const id = assertSafeObjectId(input.candidateId ?? `candidate_${current.projectId}`);

  const candidatePath = `.research/baseline-candidates/${id}.json`;
  const candidateSnapshot = BaselineCandidateSnapshotSchema.parse({
    id,
    projectId: current.projectId,
    status: "candidate",
    builtAt: input.now ?? new Date().toISOString(),
    claimVersions: current.claimVersions,
    factIds: current.factIds,
    relationshipIds: current.relationshipIds,
    watchpointIds: current.watchpointIds,
    contentBindings: current.contentBindings,
    candidatePath
  });
  const candidate = BaselineCandidateSchema.parse({
    ...candidateSnapshot,
    candidateHash: hashBaselineCandidate(candidateSnapshot)
  });
  try {
    const existingContent = await readProjectText({ projectRoot: input.projectRoot, pointer: candidatePath, maxBytes: 16 * 1024 * 1024 });
    const existing = parsePersistedProjectState("BaselineCandidate", candidatePath, () => BaselineCandidateSchema.parse(JSON.parse(existingContent)));
    if (existing.candidateHash !== hashBaselineCandidate(existing)) throw new Error("existing baseline candidate hash is invalid");
    const { builtAt: _existingBuiltAt, candidateHash: _existingHash, ...existingStableSnapshot } = existing;
    const { builtAt: _candidateBuiltAt, candidateHash: _candidateHash, ...candidateStableSnapshot } = candidate;
    if (canonicalJson(existingStableSnapshot) === canonicalJson(candidateStableSnapshot)) return existing;
    throw new Error("existing baseline candidate does not match the current snapshot");
  } catch (error) {
    if (!(error instanceof BoundedFileReadError) || error.code !== "REQUIRED_STATE_MISSING") throw error;
  }
  await atomicWriteProjectText({ projectRoot: input.projectRoot, pointer: candidatePath, content: `${JSON.stringify(candidate, null, 2)}\n`, maxBytes: 16 * 1024 * 1024 });
  await atomicWriteProjectText({
    projectRoot: input.projectRoot,
    pointer: `research/baseline-candidates/${id}.md`,
    content: `# Baseline Candidate\n\nStatus: candidate\n\nClaims: ${Object.keys(current.claimVersions).length}\nFacts: ${candidate.factIds.length}\n\nUser confirmation is required before this becomes an accepted baseline.\n`,
    maxBytes: 16 * 1024 * 1024
  });
  return candidate;
}

export async function buildBaselineCandidate(input: {
  projectRoot: string;
  candidateId?: string;
  now?: string;
}): Promise<BaselineCandidate> {
  return withProjectStateMutex(input.projectRoot, () => buildBaselineCandidateUnlocked(input));
}

export async function promoteBaselineCandidate(input: {
  projectRoot: string;
  candidateId: string;
  now?: string;
}): Promise<{ id: string; acceptedAt: string; manifestPath: string }> {
  return withProjectStateMutex(input.projectRoot, async () => {
    const candidateId = PortableFileIdentifierSchema.parse(input.candidateId);
    const candidatePointer = `.research/baseline-candidates/${candidateId}.json`;
    const candidateContent = await readProjectText({ projectRoot: input.projectRoot, pointer: candidatePointer, maxBytes: 16 * 1024 * 1024 });
    const candidate = parsePersistedProjectState("BaselineCandidate", candidatePointer, () => BaselineCandidateSchema.parse(JSON.parse(candidateContent)));
    if (candidate.id !== candidateId) throw new Error("baseline candidate identity does not match its path");
    const manifestPath = join(input.projectRoot, "research-project.yaml");
    const validated = await validateBaselineCandidateAgainstCurrentProject({ projectRoot: input.projectRoot, candidate });
    if (validated.claims.some((claim) => claim.object.status === "draft")) {
      throw new Error("draft Claims require explicit initial baseline approval before promotion");
    }
    const acceptedAt = input.now ?? new Date().toISOString();
    await new BaselineStore({ root: input.projectRoot }).writeAccepted(
      {
        id: candidateId,
        projectId: candidate.projectId,
        acceptedAt,
        claimVersions: candidate.claimVersions,
        factIds: candidate.factIds,
        relationshipIds: candidate.relationshipIds ?? [],
        watchpointIds: candidate.watchpointIds ?? []
      },
      `# Accepted baseline\n\nPromoted from candidate ${candidateId}.\n`
    );
    return { id: candidateId, acceptedAt, manifestPath };
  });
}
