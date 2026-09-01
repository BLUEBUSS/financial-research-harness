import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { stringify } from "yaml";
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
import { parseManifest } from "./manifest.js";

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

function parseClaimMarkdownSnapshot(input: unknown): { object: ReturnType<typeof ClaimSchema.parse>; body: string } {
  if (!input || typeof input !== "object") throw new Error("current Claim snapshot must be an object");
  const record = input as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== 2 || keys[0] !== "body" || keys[1] !== "object" || typeof record.body !== "string") {
    throw new Error("current Claim snapshot must strictly contain object and body");
  }
  return { object: ClaimSchema.parse(record.object), body: record.body };
}

async function readDirectoryOrEmpty(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function readTextOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export function validateInitialBaselineApprovalRequest(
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
    throw new Error("stale initial baseline approval: candidate hash changed");
  }

  const currentClaims = new Map<string, { object: ReturnType<typeof ClaimSchema.parse>; body: string }>();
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
      throw new Error(`stale initial baseline approval: Claim ${approval.claimId} version changed`);
    }
    if (claim.version !== approval.expectedVersion) {
      throw new Error(`stale initial baseline approval: current Claim ${approval.claimId} version changed`);
    }
    const currentHash = hashBaselineMarkdownObject(claimSnapshot);
    if (candidate.contentBindings.claims[approval.claimId] !== currentHash || approval.expectedClaimHash !== currentHash) {
      throw new Error(`stale initial baseline approval: Claim ${approval.claimId} hash changed`);
    }
    if (claim.evidenceStrength !== approval.expectedEvidenceStrength) {
      throw new Error(`stale initial baseline approval: Claim ${approval.claimId} evidence strength changed`);
    }
  }
  return request;
}

async function readObjectBindings<T extends { id: string }>(
  root: string,
  directory: string,
  schema: ZodType<T>
): Promise<{ ids: string[]; bindings: Record<string, string> }> {
  const directoryPath = join(root, directory);
  const entries = await readDirectoryOrEmpty(directoryPath);
  const ids: string[] = [];
  const bindings: Record<string, string> = {};
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    const parsed = parseMarkdownObject(await readFile(join(directoryPath, entry.name), "utf8"), schema);
    const object = parsed.object;
    if (Object.prototype.hasOwnProperty.call(bindings, object.id)) throw new Error(`duplicate object id ${object.id} in ${directory}`);
    ids.push(object.id);
    bindings[object.id] = hashBaselineMarkdownObject(parsed);
  }
  return { ids: ids.sort(), bindings };
}

export async function buildBaselineCandidate(input: {
  projectRoot: string;
  candidateId?: string;
  now?: string;
}): Promise<BaselineCandidate> {
  const manifest = parseManifest(await readFile(join(input.projectRoot, "research-project.yaml"), "utf8"));
  const id = assertSafeObjectId(input.candidateId ?? `candidate_${manifest.id}`);
  const claimsRoot = join(input.projectRoot, "research", "claims");
  const claimEntries = await readDirectoryOrEmpty(claimsRoot);
  const claimVersions: Record<string, number> = {};
  const claimBindings: Record<string, string> = {};
  for (const entry of claimEntries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    const parsed = parseMarkdownObject(await readFile(join(claimsRoot, entry.name), "utf8"), ClaimSchema);
    const claim = parsed.object;
    PortableFileIdentifierSchema.parse(claim.id);
    if (Object.prototype.hasOwnProperty.call(claimVersions, claim.id)) throw new Error(`duplicate Claim id ${claim.id}`);
    claimVersions[claim.id] = claim.version;
    claimBindings[claim.id] = hashBaselineMarkdownObject(parsed);
  }

  const factsRoot = join(input.projectRoot, "extracted", "documents");
  const documentEntries = await readDirectoryOrEmpty(factsRoot);
  const factIds: string[] = [];
  const factBindings: Record<string, string> = {};
  for (const entry of documentEntries.filter((item) => item.isDirectory())) {
    const content = await readTextOrEmpty(join(factsRoot, entry.name, "facts.jsonl"));
    for (const line of content.split(/\r?\n/).filter(Boolean)) {
      const fact = FactSchema.parse(JSON.parse(line));
      if (Object.prototype.hasOwnProperty.call(factBindings, fact.id)) throw new Error(`duplicate Fact id ${fact.id}`);
      factIds.push(fact.id);
      factBindings[fact.id] = hashBaselineObject(fact);
    }
  }

  const relationships = await readObjectBindings(input.projectRoot, "research/relationships", RelationshipSchema);
  const watchpoints = await readObjectBindings(input.projectRoot, "research/watchpoints", WatchpointSchema);

  const candidatePath = `.research/baseline-candidates/${id}.json`;
  const absoluteCandidatePath = join(input.projectRoot, candidatePath);
  await mkdir(join(input.projectRoot, ".research", "baseline-candidates"), { recursive: true });
  await mkdir(join(input.projectRoot, "research", "baseline-candidates"), { recursive: true });
  const candidateSnapshot = BaselineCandidateSnapshotSchema.parse({
    id,
    projectId: manifest.id,
    status: "candidate",
    builtAt: input.now ?? new Date().toISOString(),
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
    candidatePath
  });
  const candidate = BaselineCandidateSchema.parse({
    ...candidateSnapshot,
    candidateHash: hashBaselineCandidate(candidateSnapshot)
  });
  try {
    const existing = BaselineCandidateSchema.parse(JSON.parse(await readFile(absoluteCandidatePath, "utf8")));
    if (existing.candidateHash !== hashBaselineCandidate(existing)) throw new Error("existing baseline candidate hash is invalid");
    const { builtAt: _existingBuiltAt, candidateHash: _existingHash, ...existingStableSnapshot } = existing;
    const { builtAt: _candidateBuiltAt, candidateHash: _candidateHash, ...candidateStableSnapshot } = candidate;
    if (canonicalJson(existingStableSnapshot) === canonicalJson(candidateStableSnapshot)) return existing;
    throw new Error("existing baseline candidate does not match the current snapshot");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(absoluteCandidatePath, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
  await writeFile(
    join(input.projectRoot, "research", "baseline-candidates", `${id}.md`),
    `# Baseline Candidate\n\nStatus: candidate\n\nClaims: ${Object.keys(claimVersions).length}\nFacts: ${candidate.factIds.length}\n\nUser confirmation is required before this becomes an accepted baseline.\n`,
    "utf8"
  );
  return candidate;
}

export async function promoteBaselineCandidate(input: {
  projectRoot: string;
  candidateId: string;
  now?: string;
}): Promise<{ id: string; acceptedAt: string; manifestPath: string }> {
  const candidateId = PortableFileIdentifierSchema.parse(input.candidateId);
  const candidatePath = join(input.projectRoot, ".research", "baseline-candidates", `${candidateId}.json`);
  const candidate = BaselineCandidateSchema.parse(JSON.parse(await readFile(candidatePath, "utf8")));
  if (candidate.id !== candidateId) throw new Error("baseline candidate identity does not match its path");
  const manifestPath = join(input.projectRoot, "research-project.yaml");
  const manifest = parseManifest(await readFile(manifestPath, "utf8"));
  if (candidate.projectId !== manifest.id) {
    throw new Error(`baseline candidate project ${candidate.projectId} does not match manifest project ${manifest.id}`);
  }
  if (candidate.candidateHash !== hashBaselineCandidate(candidate)) {
    throw new Error("baseline candidate hash does not match its canonical snapshot");
  }
  const acceptedAt = input.now ?? new Date().toISOString();
  await new BaselineStore({ root: input.projectRoot }).writeAccepted(
    {
      id: candidateId,
      projectId: manifest.id,
      acceptedAt,
      claimVersions: candidate.claimVersions,
      factIds: candidate.factIds,
      relationshipIds: candidate.relationshipIds ?? [],
      watchpointIds: candidate.watchpointIds ?? []
    },
    `# Accepted baseline\n\nPromoted from candidate ${candidateId}.\n`
  );
  const updatedManifest = { ...manifest, acceptedBaselineId: candidateId, updatedAt: acceptedAt };
  const temporaryManifestPath = `${manifestPath}.${randomUUID()}.tmp`;
  await writeFile(temporaryManifestPath, stringify(updatedManifest), "utf8");
  await rename(temporaryManifestPath, manifestPath);
  return { id: candidateId, acceptedAt, manifestPath };
}
