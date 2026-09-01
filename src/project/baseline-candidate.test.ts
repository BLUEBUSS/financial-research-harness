import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ZodType } from "zod";
import { describe, expect, it } from "vitest";
import { BaselineCandidateSchema, ClaimSchema, RelationshipSchema, WatchpointSchema } from "../domain/schemas.js";
import { initializeProject } from "./initialize.js";
import { buildBaselineCandidate, hashBaselineCandidate, preflightInitialBaselineApproval, promoteBaselineCandidate, withProjectStateMutex } from "./baseline-candidate.js";
import { parseManifest } from "./manifest.js";
import { writeFile } from "node:fs/promises";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { serializeMarkdownObject } from "../storage/markdown-object.js";

const activeClaim = { id: "claim_acme", title: "Demand", statement: "Demand is durable.", status: "active" as const, evidenceStrength: "insufficient" as const, evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 1, updatedAt: "2026-08-30T00:00:00Z" };
const relationship = { id: "relationship_acme", fromEntityId: "entity_acme", toEntityId: "entity_customer", type: "customer" as const, status: "signal" as const, evidenceLinks: [] };
const watchpoint = { id: "watchpoint_acme", title: "Demand monitor", description: "Watch demand.", relatedClaimIds: ["claim_acme"], status: "active" as const };
const fact = { id: "fact_acme", subjectEntityId: "entity_acme", predicate: "revenue", value: "100", unit: "USD", period: "2026-Q1", sourceDocumentId: "doc_1", sourceLocator: "page:1", extractionStatus: "reviewed" as const };

async function createBoundProject(prefix: string, claimStatus: "draft" | "active" = "active") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
  const claims = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  const relationships = new MarkdownObjectStore({ root, directory: "research/relationships", schema: RelationshipSchema });
  const watchpoints = new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema });
  const projectClaim = { ...activeClaim, status: claimStatus };
  await claims.write(projectClaim, "# Claim body\n");
  await relationships.write(relationship, "# Relationship body\n");
  await watchpoints.write(watchpoint, "# Watchpoint body\n");
  const factsPath = join(root, "extracted", "documents", "doc_1", "facts.jsonl");
  await mkdir(join(root, "extracted", "documents", "doc_1"), { recursive: true });
  await writeFile(factsPath, `${JSON.stringify(fact)}\n`, "utf8");
  const candidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:00:00Z" });
  return { root, candidate, claims, relationships, watchpoints, factsPath, projectClaim };
}

function approvalRequestFor(candidate: Awaited<ReturnType<typeof buildBaselineCandidate>>) {
  return {
    kind: "initial_baseline_approval_request" as const,
    projectId: candidate.projectId,
    candidateId: candidate.id,
    expectedCandidateHash: candidate.candidateHash,
    claimApprovals: Object.entries(candidate.claimVersions).map(([claimId, expectedVersion]) => ({
      claimId,
      expectedVersion,
      expectedClaimHash: candidate.contentBindings.claims[claimId],
      expectedEvidenceStrength: "insufficient" as const
    })),
    reviewer: "project_owner",
    reason: "Explicitly approve the complete initial Claim set."
  };
}

async function expectBodyOnlyChangeToInvalidateCandidate<T extends { id: string }>(input: {
  directory: string;
  schema: ZodType<T>;
  object: T;
}): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "research-candidate-body-"));
  try {
    await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
    const store = new MarkdownObjectStore({ root, directory: input.directory, schema: input.schema });
    await store.write(input.object, "# Original body\n");
    const original = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:00:00Z" });
    await store.write(input.object, "# Original body\r\n");
    expect(await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:30:00Z" })).toEqual(original);
    await store.write(input.object, "# Body-only semantic change\n");

    await expect(buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T02:00:00Z" })).rejects.toThrow(/existing|snapshot|content|baseline/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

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
      expect(candidate.contentBindings.claims.claim_acme).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(candidate.contentBindings.facts)).toEqual([]);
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
          status: "active",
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
      await claims.write({ id: "claim_acme", title: "Demand", statement: "Demand changed without a version increment.", status: "draft", evidenceStrength: "insufficient", evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 1, updatedAt: "2026-08-30T00:00:00Z" }, "# Changed claim\n");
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

  it("holds the project mutex across baseline candidate snapshot reads and writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-candidate-project-lock-"));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    try {
      await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write({ ...activeClaim, status: "draft" }, "# Claim\n");
      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
      const holder = withProjectStateMutex(root, async () => {
        signalLocked();
        await held;
      });
      await locked;
      const build = buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_locked", now: "2026-08-30T01:00:00Z" });

      expect(await Promise.race([build.then(() => "settled"), delay(75).then(() => "blocked")])).toBe("blocked");
      release();
      await holder;
      await expect(build).resolves.toMatchObject({ id: "candidate_locked" });
    } finally {
      release?.();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects direct legacy promotion when any current Claim is still draft", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-promote-draft-"));
    try {
      await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
        { ...activeClaim, status: "draft" },
        "# Draft Claim\n"
      );
      const candidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-08-30T01:00:00Z" });

      await expect(promoteBaselineCandidate({ projectRoot: root, candidateId: candidate.id })).rejects.toThrow(/draft|initial approval|user confirmation/i);
      await expect(access(join(root, ".research", "baselines", candidate.id + ".json"))).rejects.toThrow();
      expect(parseManifest(await readFile(join(root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("validates the complete current project snapshot and rejects every stale object class", async () => {
    for (const mutation of ["claim-body", "claim-status", "fact", "relationship", "watchpoint"] as const) {
      const project = await createBoundProject(`research-snapshot-${mutation}-`, "draft");
      const request = approvalRequestFor(project.candidate);
      try {
        await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request })).resolves.toMatchObject({ candidate: { id: project.candidate.id }, request: { reviewer: "project_owner" } });
        if (mutation === "claim-body") await project.claims.write(project.projectClaim, "# Changed Claim body\n");
        if (mutation === "claim-status") await project.claims.write({ ...project.projectClaim, status: "challenged" }, "# Claim body\n");
        if (mutation === "fact") await writeFile(project.factsPath, `${JSON.stringify({ ...fact, value: "101" })}\n`, "utf8");
        if (mutation === "relationship") await project.relationships.write({ ...relationship, status: "verified_external" }, "# Relationship body\n");
        if (mutation === "watchpoint") await project.watchpoints.write({ ...watchpoint, description: "Changed monitor." }, "# Watchpoint body\n");

        await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request })).rejects.toThrow(/stale|snapshot|binding|content/i);
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    }
  });

  it("legacy promotion revalidates the current snapshot before any accepted baseline write", async () => {
    const project = await createBoundProject("research-promote-stale-");
    try {
      await project.claims.write(activeClaim, "# Claim body changed after candidate build\n");

      await expect(promoteBaselineCandidate({ projectRoot: project.root, candidateId: project.candidate.id })).rejects.toThrow(/stale|snapshot|binding|content/i);
      await expect(access(join(project.root, ".research", "baselines", project.candidate.id + ".json"))).rejects.toThrow();
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("serializes project mutations and performs a fresh promotion snapshot read inside the mutex", async () => {
    const project = await createBoundProject("research-promote-concurrent-");
    let signalLocked!: () => void;
    let releaseMutation!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    const release = new Promise<void>((resolve) => { releaseMutation = resolve; });
    try {
      const mutation = withProjectStateMutex(project.root, async () => {
        signalLocked();
        await release;
        await project.claims.write(activeClaim, "# Concurrent Claim change\n");
      });
      await locked;
      const promotion = promoteBaselineCandidate({ projectRoot: project.root, candidateId: project.candidate.id });
      releaseMutation();
      await mutation;

      await expect(promotion).rejects.toThrow(/stale|snapshot|binding|content/i);
      await expect(access(join(project.root, ".research", "baselines", project.candidate.id + ".json"))).rejects.toThrow();
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      releaseMutation?.();
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects unknown persisted Claim frontmatter and Fact JSON fields", async () => {
    const claimRoot = await mkdtemp(join(tmpdir(), "research-strict-claim-"));
    try {
      await initializeProject({ root: claimRoot, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      await writeFile(
        join(claimRoot, "research", "claims", "claim_acme.md"),
        serializeMarkdownObject({ ...activeClaim, unexpectedField: "must fail" }, "# Claim body\n"),
        "utf8"
      );
      await expect(buildBaselineCandidate({ projectRoot: claimRoot, candidateId: "candidate_acme" })).rejects.toThrow(/unrecognized|unknown|strict|persisted state/i);
    } finally {
      await rm(claimRoot, { recursive: true, force: true });
    }

    const factRoot = await mkdtemp(join(tmpdir(), "research-strict-fact-"));
    try {
      await initializeProject({ root: factRoot, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      const factsPath = join(factRoot, "extracted", "documents", "doc_1", "facts.jsonl");
      await mkdir(join(factRoot, "extracted", "documents", "doc_1"), { recursive: true });
      await writeFile(factsPath, `${JSON.stringify({ ...fact, unexpectedField: "must fail" })}\n`, "utf8");
      await expect(buildBaselineCandidate({ projectRoot: factRoot, candidateId: "candidate_acme" })).rejects.toThrow(/unrecognized|unknown|strict|persisted state/i);
    } finally {
      await rm(factRoot, { recursive: true, force: true });
    }
  });

  it("binds normalized Markdown bodies for Claims, Relationships, and Watchpoints", async () => {
    await expectBodyOnlyChangeToInvalidateCandidate({
      directory: "research/claims",
      schema: ClaimSchema,
      object: { id: "claim_acme", title: "Demand", statement: "Demand is durable.", status: "draft", evidenceStrength: "insufficient", evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 1, updatedAt: "2026-08-30T00:00:00Z" }
    });
    await expectBodyOnlyChangeToInvalidateCandidate({
      directory: "research/relationships",
      schema: RelationshipSchema,
      object: { id: "relationship_acme", fromEntityId: "entity_acme", toEntityId: "entity_customer", type: "customer", status: "signal", evidenceLinks: [] }
    });
    await expectBodyOnlyChangeToInvalidateCandidate({
      directory: "research/watchpoints",
      schema: WatchpointSchema,
      object: { id: "watchpoint_acme", title: "Demand monitor", description: "Watch demand.", relatedClaimIds: [], status: "active" }
    });
  });

  it("only treats ENOENT as an empty object directory and fails closed on ENOTDIR", async () => {
    for (const directory of ["claims", "relationships", "watchpoints"]) {
      const root = await mkdtemp(join(tmpdir(), `research-${directory}-read-failure-`));
      try {
        await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
        const target = join(root, "research", directory);
        await rm(target, { recursive: true, force: true });
        await writeFile(target, "not a directory", "utf8");

        await expect(buildBaselineCandidate({ projectRoot: root, candidateId: `candidate_${directory}` })).rejects.toMatchObject({ code: "ENOTDIR" });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("fails closed when facts.jsonl exists but cannot be read as a file", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-facts-read-failure-"));
    try {
      await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      await mkdir(join(root, "extracted", "documents", "doc_1", "facts.jsonl"), { recursive: true });

      await expect(buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme" })).rejects.toMatchObject({
        code: expect.stringMatching(/EISDIR|EACCES|EPERM/)
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects Windows reserved candidate IDs before promotion path access", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-promote-id-"));
    try {
      await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-08-30T00:00:00Z" });
      for (const reserved of ["CON", "aux.md", "NUL.json", "COM1.txt", "lpt9.audit"]) {
        await expect(promoteBaselineCandidate({ projectRoot: root, candidateId: reserved })).rejects.toThrow(/Windows reserved device name/i);
      }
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
      contentBindings: {
        claims: { claim_acme: "1".repeat(64) },
        facts: { fact_1: "2".repeat(64) },
        relationships: { relationship_1: "3".repeat(64) },
        watchpoints: { watchpoint_1: "4".repeat(64) }
      },
      candidatePath: ".research/baseline-candidates/candidate_acme.json",
      candidateHash: "a".repeat(64)
    };

    expect(BaselineCandidateSchema.parse(candidate)).toEqual(candidate);
    expect(() => BaselineCandidateSchema.parse({ ...candidate, id: "../candidate" })).toThrow();
    for (const reserved of ["CON", "aux.md", "NUL.json", "com1.txt", "LPT9.audit"]) {
      expect(() => BaselineCandidateSchema.parse({
        ...candidate,
        id: reserved,
        candidatePath: `.research/baseline-candidates/${reserved}.json`
      })).toThrow(/identifier|reserved|device/i);
    }
    expect(() => BaselineCandidateSchema.parse({ ...candidate, claimVersions: { "../claim": 1 } })).toThrow();
    expect(() => BaselineCandidateSchema.parse({
      ...candidate,
      claimVersions: { CON: 1 },
      contentBindings: { ...candidate.contentBindings, claims: { CON: "1".repeat(64) } }
    })).toThrow(/identifier|reserved|device/i);
    expect(() => BaselineCandidateSchema.parse({
      ...candidate,
      contentBindings: { ...candidate.contentBindings, facts: {} }
    })).toThrow(/binding|fact|set/i);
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
      contentBindings: {
        claims: { claim_demand: "1".repeat(64), claim_supply: "2".repeat(64) },
        facts: { fact_1: "3".repeat(64), fact_2: "4".repeat(64) },
        relationships: {},
        watchpoints: {}
      },
      candidatePath: ".research/baseline-candidates/candidate_acme.json"
    };
    const reordered = {
      candidatePath: snapshot.candidatePath,
      watchpointIds: snapshot.watchpointIds,
      relationshipIds: snapshot.relationshipIds,
      factIds: snapshot.factIds,
      contentBindings: {
        facts: { fact_2: "4".repeat(64), fact_1: "3".repeat(64) },
        claims: { claim_supply: "2".repeat(64), claim_demand: "1".repeat(64) },
        watchpoints: {},
        relationships: {}
      },
      claimVersions: { claim_demand: 1, claim_supply: 2 },
      builtAt: snapshot.builtAt,
      status: snapshot.status,
      projectId: snapshot.projectId,
      id: snapshot.id
    };

    expect(hashBaselineCandidate(snapshot)).toBe(hashBaselineCandidate(reordered));
    for (const [kind, id] of [["claims", "claim_demand"], ["facts", "fact_1"], ["relationships", "relationship_1"], ["watchpoints", "watchpoint_1"]] as const) {
      const bindings = kind === "relationships"
        ? { ...snapshot.contentBindings, relationships: { relationship_1: "5".repeat(64) } }
        : kind === "watchpoints"
          ? { ...snapshot.contentBindings, watchpoints: { watchpoint_1: "6".repeat(64) } }
          : { ...snapshot.contentBindings, [kind]: { ...snapshot.contentBindings[kind], [id]: "f".repeat(64) } };
      const ids = kind === "relationships"
        ? { relationshipIds: [id] }
        : kind === "watchpoints"
          ? { watchpointIds: [id] }
          : {};
      expect(hashBaselineCandidate(snapshot)).not.toBe(hashBaselineCandidate({ ...snapshot, ...ids, contentBindings: bindings }));
    }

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
