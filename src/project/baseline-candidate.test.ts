import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BaselineCandidateSchema, ClaimSchema } from "../domain/schemas.js";
import { initializeProject } from "./initialize.js";
import { buildBaselineCandidate, hashBaselineCandidate, promoteBaselineCandidate } from "./baseline-candidate.js";
import { parseManifest } from "./manifest.js";
import { writeFile } from "node:fs/promises";
import { MarkdownObjectStore } from "../storage/object-store.js";

describe("baseline candidate builder", () => {
  it("builds a generic candidate without activating an accepted baseline", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-candidate-"));
    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: {
          id: "entity_acme",
          type: "company",
          name: "Acme Corporation",
          aliases: [],
          identifiers: { registry: "acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
        {
          id: "claim_acme",
          title: "Demand",
          statement: "Demand is durable.",
          status: "draft",
          evidenceStrength: "insufficient",
          evidenceLinks: [],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "# Candidate claim\n"
      );

      const candidate = await buildBaselineCandidate({
        projectRoot: root,
        candidateId: "candidate_acme",
        now: "2026-08-30T01:00:00Z"
      });

      expect(candidate.status).toBe("candidate");
      expect(candidate.claimVersions).toEqual({ claim_acme: 1 });
      expect(candidate.candidateHash).toMatch(/^[0-9a-f]{64}$/);
      expect(candidate.candidateHash).toBe(hashBaselineCandidate(candidate));
      await expect(access(join(root, candidate.candidatePath))).resolves.toBeUndefined();
      await expect(access(join(root, ".research", "baselines", "candidate_acme.json"))).rejects.toThrow();
      expect(BaselineCandidateSchema.parse(JSON.parse(await readFile(join(root, candidate.candidatePath), "utf8"))).claimVersions).toEqual({ claim_acme: 1 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("promotes an explicit candidate and persists the accepted baseline pointer", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-promote-"));
    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: {
          id: "entity_acme",
          type: "company",
          name: "Acme Corporation",
          aliases: [],
          identifiers: { registry: "acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
        {
          id: "claim_acme",
          title: "Demand",
          statement: "Demand is durable.",
          status: "draft",
          evidenceStrength: "insufficient",
          evidenceLinks: [],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "# Candidate claim\n"
      );
      await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:00:00Z" });

      const accepted = await promoteBaselineCandidate({
        projectRoot: root,
        candidateId: "candidate_acme",
        now: "2026-08-30T02:00:00Z"
      });

      expect(accepted.id).toBe("candidate_acme");
      expect(parseManifest(await readFile(join(root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe("candidate_acme");
      await expect(access(join(root, ".research", "baselines", "candidate_acme.json"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns an identical baseline candidate on the same snapshot and rejects a changed snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-candidate-idempotent-"));
    try {
      await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      const claims = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
      await claims.write({ id: "claim_acme", title: "Demand", statement: "Demand is durable.", status: "draft", evidenceStrength: "insufficient", evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 1, updatedAt: "2026-08-30T00:00:00Z" }, "# Candidate claim\n");
      const first = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:00:00Z" });
      const repeated = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T02:00:00Z" });
      expect(repeated).toEqual(first);
      await claims.write({ id: "claim_acme", title: "Demand", statement: "Demand changed.", status: "draft", evidenceStrength: "insufficient", evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 2, updatedAt: "2026-08-30T03:00:00Z" }, "# Changed claim\n");
      await expect(buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T04:00:00Z" })).rejects.toThrow(/existing|snapshot|version|baseline/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a candidate whose project id differs from the manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-promote-consistency-"));
    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: {
          id: "entity_acme",
          type: "company",
          name: "Acme Corporation",
          aliases: [],
          identifiers: { registry: "acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      const candidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_other" });
      const candidatePath = join(root, candidate.candidatePath);
      await writeFile(candidatePath, JSON.stringify({ ...candidate, projectId: "project_other" }));

      await expect(promoteBaselineCandidate({ projectRoot: root, candidateId: "candidate_other" })).rejects.toThrow(/project/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("strictly parses candidates and rejects unsafe identifiers, invalid hashes, and unknown fields", () => {
    const candidate = {
      id: "candidate_acme",
      projectId: "project_acme",
      status: "candidate" as const,
      builtAt: "2026-08-30T01:00:00Z",
      claimVersions: { claim_acme: 1 },
      factIds: ["fact_1"],
      relationshipIds: ["relationship_1"],
      watchpointIds: ["watchpoint_1"],
      candidatePath: ".research/baseline-candidates/candidate_acme.json",
      candidateHash: "a".repeat(64)
    };

    expect(BaselineCandidateSchema.parse(candidate)).toEqual(candidate);
    expect(() => BaselineCandidateSchema.parse({ ...candidate, id: "../candidate" })).toThrow();
    expect(() => BaselineCandidateSchema.parse({ ...candidate, claimVersions: { "../claim": 1 } })).toThrow();
    expect(() => BaselineCandidateSchema.parse({ ...candidate, candidateHash: "not-a-hash" })).toThrow();
    expect(() => BaselineCandidateSchema.parse({ ...candidate, unexpected: true })).toThrow();
  });

  it("hashes the canonical candidate snapshot and rejects a forged stored hash", async () => {
    const snapshot = {
      id: "candidate_acme",
      projectId: "project_acme",
      status: "candidate" as const,
      builtAt: "2026-08-30T01:00:00Z",
      claimVersions: { claim_supply: 2, claim_demand: 1 },
      factIds: ["fact_2", "fact_1"],
      relationshipIds: [],
      watchpointIds: [],
      candidatePath: ".research/baseline-candidates/candidate_acme.json"
    };
    const reordered = {
      candidatePath: snapshot.candidatePath,
      watchpointIds: snapshot.watchpointIds,
      relationshipIds: snapshot.relationshipIds,
      factIds: snapshot.factIds,
      claimVersions: { claim_demand: 1, claim_supply: 2 },
      builtAt: snapshot.builtAt,
      status: snapshot.status,
      projectId: snapshot.projectId,
      id: snapshot.id
    };

    expect(hashBaselineCandidate(snapshot)).toBe(hashBaselineCandidate(reordered));
    expect(hashBaselineCandidate(snapshot)).not.toBe(hashBaselineCandidate({ ...snapshot, factIds: ["fact_1"] }));

    const root = await mkdtemp(join(tmpdir(), "research-candidate-hash-"));
    try {
      await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      const candidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:00:00Z" });
      await writeFile(join(root, candidate.candidatePath), JSON.stringify({ ...candidate, candidateHash: "f".repeat(64) }));

      await expect(promoteBaselineCandidate({ projectRoot: root, candidateId: candidate.id })).rejects.toThrow(/hash|candidate/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
