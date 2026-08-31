import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { stringify } from "yaml";
import { ClaimSchema, FactSchema, RelationshipSchema, WatchpointSchema } from "../domain/schemas.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { assertSafeObjectId } from "../storage/object-store.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { parseManifest } from "./manifest.js";

export interface BaselineCandidate {
  id: string;
  projectId: string;
  status: "candidate";
  builtAt: string;
  claimVersions: Record<string, number>;
  factIds: string[];
  relationshipIds: string[];
  watchpointIds: string[];
  candidatePath: string;
}

async function readObjectIds<T extends { id: string }>(root: string, directory: string, schema: ZodType<T>): Promise<string[]> {
  const directoryPath = join(root, directory);
  const entries = await readdir(directoryPath, { withFileTypes: true }).catch(() => []);
  const ids: string[] = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    ids.push(parseMarkdownObject(await readFile(join(directoryPath, entry.name), "utf8"), schema).object.id);
  }
  return ids.sort();
}

export async function buildBaselineCandidate(input: {
  projectRoot: string;
  candidateId?: string;
  now?: string;
}): Promise<BaselineCandidate> {
  const manifest = parseManifest(await readFile(join(input.projectRoot, "research-project.yaml"), "utf8"));
  const id = assertSafeObjectId(input.candidateId ?? `candidate_${manifest.id}`);
  const claimsRoot = join(input.projectRoot, "research", "claims");
  const claimEntries = await readdir(claimsRoot, { withFileTypes: true }).catch(() => []);
  const claimVersions: Record<string, number> = {};
  for (const entry of claimEntries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    const claim = parseMarkdownObject(await readFile(join(claimsRoot, entry.name), "utf8"), ClaimSchema).object;
    claimVersions[claim.id] = claim.version;
  }

  const factsRoot = join(input.projectRoot, "extracted", "documents");
  const documentEntries = await readdir(factsRoot, { withFileTypes: true }).catch(() => []);
  const factIds: string[] = [];
  for (const entry of documentEntries.filter((item) => item.isDirectory())) {
    const content = await readFile(join(factsRoot, entry.name, "facts.jsonl"), "utf8").catch(() => "");
    for (const line of content.split(/\r?\n/).filter(Boolean)) factIds.push(FactSchema.parse(JSON.parse(line)).id);
  }

  const candidatePath = join(".research", "baseline-candidates", `${id}.json`);
  const absoluteCandidatePath = join(input.projectRoot, candidatePath);
  await mkdir(join(input.projectRoot, ".research", "baseline-candidates"), { recursive: true });
  await mkdir(join(input.projectRoot, "research", "baseline-candidates"), { recursive: true });
  const candidate: BaselineCandidate = {
    id,
    projectId: manifest.id,
    status: "candidate",
    builtAt: input.now ?? new Date().toISOString(),
    claimVersions,
    factIds: [...new Set(factIds)].sort(),
    relationshipIds: await readObjectIds(input.projectRoot, "research/relationships", RelationshipSchema),
    watchpointIds: await readObjectIds(input.projectRoot, "research/watchpoints", WatchpointSchema),
    candidatePath
  };
  try {
    const existing = JSON.parse(await readFile(absoluteCandidatePath, "utf8")) as BaselineCandidate;
    const { builtAt: _existingBuiltAt, ...existingSnapshot } = existing;
    const { builtAt: _candidateBuiltAt, ...candidateSnapshot } = candidate;
    if (JSON.stringify(existingSnapshot) === JSON.stringify(candidateSnapshot)) return existing;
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
  const candidateId = assertSafeObjectId(input.candidateId);
  const candidatePath = join(input.projectRoot, ".research", "baseline-candidates", `${candidateId}.json`);
  const candidate = JSON.parse(await readFile(candidatePath, "utf8")) as Partial<BaselineCandidate>;
  if (candidate.status !== "candidate" || candidate.id !== candidateId || !candidate.projectId || !candidate.claimVersions || !candidate.factIds) {
    throw new Error("baseline candidate is invalid or already promoted");
  }
  const manifestPath = join(input.projectRoot, "research-project.yaml");
  const manifest = parseManifest(await readFile(manifestPath, "utf8"));
  if (candidate.projectId !== manifest.id) {
    throw new Error(`baseline candidate project ${candidate.projectId} does not match manifest project ${manifest.id}`);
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
