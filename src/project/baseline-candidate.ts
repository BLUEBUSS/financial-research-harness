import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ClaimSchema, FactSchema } from "../domain/schemas.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { assertSafeObjectId } from "../storage/object-store.js";
import { parseManifest } from "./manifest.js";

export interface BaselineCandidate {
  id: string;
  projectId: string;
  status: "candidate";
  builtAt: string;
  claimVersions: Record<string, number>;
  factIds: string[];
  candidatePath: string;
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
    candidatePath
  };
  await writeFile(absoluteCandidatePath, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
  await writeFile(
    join(input.projectRoot, "research", "baseline-candidates", `${id}.md`),
    `# Baseline Candidate\n\nStatus: candidate\n\nClaims: ${Object.keys(claimVersions).length}\nFacts: ${candidate.factIds.length}\n\nUser confirmation is required before this becomes an accepted baseline.\n`,
    "utf8"
  );
  return candidate;
}
