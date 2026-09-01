import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { ClaimSchema, RelationshipSchema, WatchpointSchema, type Claim, type UpdateProposal } from "../domain/schemas.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { buildBaselineCandidate, promoteBaselineCandidate } from "../project/baseline-candidate.js";
import { initializeProject } from "../project/initialize.js";
import { parseManifest } from "../project/manifest.js";
import { ProposalStore } from "./proposal-store.js";
import { withProjectStateMutex } from "../storage/project-state-coordinator.js";

const makeClaim = (): Claim => ({
  id: "claim_acme",
  title: "Demand remains durable",
  statement: "Demand is durable.",
  status: "active",
  evidenceStrength: "moderate",
  userConviction: "medium",
  evidenceLinks: ["evidence_1"],
  risks: [],
  catalysts: [],
  invalidationConditions: [],
  openQuestions: [],
  version: 1,
  updatedAt: "2026-08-30T00:00:00Z"
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "research-proposal-"));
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
  const claims = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  const claim = makeClaim();
  await claims.write(claim, "# Claim\n");
  return { root, claims, claim };
}

function proposal(claim: Claim, id = "proposal_1", statement = "Demand is durable."): UpdateProposal {
  return {
    id,
    changeId: "change_1",
    targetObjectType: "claim",
    targetObjectId: claim.id,
    before: claim,
    after: { ...claim, statement },
    rationale: "New evidence changes the proposed wording.",
    evidenceLinks: ["evidence_1"],
    status: "pending"
  };
}

describe("proposal store", () => {
  it("creates a proposal without mutating the active claim", async () => {
    const { root, claims, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_create", "Demand is accelerating."));

      expect((await claims.read(claim.id)).object).toEqual(claim);
      expect((await store.read("proposal_create")).object.status).toBe("pending");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts a proposal, increments the claim version, and creates a baseline candidate", async () => {
    const { root, claims, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_accept", "Demand is accelerating."));
      const reviewed = await store.review("proposal_accept", "accept", {
        reviewedAt: "2026-08-31T00:00:00Z"
      });

      expect(reviewed.object.status).toBe("accepted");
      expect((await claims.read(claim.id)).object).toMatchObject({
        statement: "Demand is accelerating.",
        version: 2
      });
      const baseline = await new BaselineStore({ root }).read("baseline_proposal_accept");
      expect(baseline.object.claimVersions).toEqual({ claim_acme: 2 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("holds the project mutex across accepted Proposal Claim and Baseline writes", async () => {
    const { root, claim } = await setup();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_project_lock", "Demand is accelerating."));
      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
      const holder = withProjectStateMutex(root, async () => {
        signalLocked();
        await held;
      });
      await locked;
      const review = store.review("proposal_project_lock", "accept", { reviewedAt: "2026-08-31T00:00:00Z" });

      expect(await Promise.race([review.then(() => "settled"), delay(75).then(() => "blocked")])).toBe("blocked");
      release();
      await holder;
      await expect(review).resolves.toMatchObject({ object: { status: "accepted" } });
    } finally {
      release?.();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("advances the accepted pointer to the complete baseline created by a confirmed proposal", async () => {
    const { root, claims, claim } = await setup();

    try {
      await buildBaselineCandidate({ projectRoot: root, candidateId: "baseline_initial", now: "2026-08-30T00:30:00Z" });
      await promoteBaselineCandidate({ projectRoot: root, candidateId: "baseline_initial", now: "2026-08-30T00:31:00Z" });
      await claims.write({ ...claim, id: "claim_other", title: "Other claim" }, "# Other claim\n");

      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_1", "Demand is accelerating."));
      await store.review("proposal_1", "accept", { reviewedAt: "2026-08-31T00:00:00Z" });

      const manifest = parseManifest(await readFile(join(root, "research-project.yaml"), "utf8"));
      const baseline = await new BaselineStore({ root }).read("baseline_proposal_1");
      expect(manifest.acceptedBaselineId).toBe("baseline_proposal_1");
      expect(baseline.object.claimVersions).toEqual({ claim_acme: 2, claim_other: 1 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates a complete project baseline snapshot after accepting one claim", async () => {
    const { root, claims, claim } = await setup();

    try {
      await claims.write({ ...claim, id: "claim_other", title: "Other claim" }, "# Other claim\n");
      await mkdir(join(root, "extracted", "documents", "doc_1"), { recursive: true });
      await writeFile(join(root, "extracted", "documents", "doc_1", "facts.jsonl"), `${JSON.stringify({
        id: "fact_1",
        subjectEntityId: "entity_acme",
        predicate: "revenue",
        value: 10,
        unit: "USD",
        period: "2026-Q2",
        sourceDocumentId: "doc_1",
        sourceLocator: "page:1",
        extractionStatus: "reviewed"
      })}\n`);
      await new MarkdownObjectStore({ root, directory: "research/relationships", schema: RelationshipSchema }).write(
        {
          id: "relationship_1",
          fromEntityId: "entity_acme",
          toEntityId: "entity_partner",
          type: "partner",
          status: "verified_external",
          evidenceLinks: []
        },
        "# Relationship\n"
      );
      await new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema }).write(
        {
          id: "watchpoint_1",
          title: "Demand slowdown",
          description: "Watch demand.",
          relatedClaimIds: [claim.id],
          status: "active"
        },
        "# Watchpoint\n"
      );

      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_full_snapshot", "Demand is accelerating."));
      await store.review("proposal_full_snapshot", "accept", { reviewedAt: "2026-08-31T00:00:00Z" });
      const baseline = await new BaselineStore({ root }).read("baseline_proposal_full_snapshot");

      expect(baseline.object.claimVersions).toEqual({ claim_acme: 2, claim_other: 1 });
      expect(baseline.object.factIds).toEqual(["fact_1"]);
      expect(baseline.object.relationshipIds).toEqual(["relationship_1"]);
      expect(baseline.object.watchpointIds).toEqual(["watchpoint_1"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a stale proposal when the target claim version changed", async () => {
    const { root, claims, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_stale", "Demand is accelerating."));
      await claims.write({ ...claim, version: 2, statement: "Demand was already revised.", updatedAt: "2026-08-30T01:00:00Z" }, "# Revised\n");

      await expect(store.review("proposal_stale", "accept", { reviewedAt: "2026-08-31T00:00:00Z" })).rejects.toThrow(/stale|version/i);
      expect((await claims.read(claim.id)).object.version).toBe(2);
      expect((await store.read("proposal_stale")).object.status).toBe("pending");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects non-Claim targets instead of treating them as Claims", async () => {
    const { root, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      const unsupported = { ...proposal(claim, "proposal_relationship"), targetObjectType: "relationship" } as unknown as UpdateProposal;
      await expect(store.create(unsupported)).rejects.toThrow(/claim|target/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("applies a user-modified result while preserving the audit trail", async () => {
    const { root, claims, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_modify", "Demand may be accelerating."));
      const reviewed = await store.review("proposal_modify", "modify", {
        modifiedAfter: { ...claim, statement: "Demand is improving but uncertain." },
        reviewedAt: "2026-08-31T00:00:00Z",
        rationale: "User softened the wording."
      });

      expect(reviewed.object.status).toBe("modified");
      expect((await claims.read(claim.id)).object.statement).toBe("Demand is improving but uncertain.");
      expect(reviewed.object.auditTrail?.at(-1)).toMatchObject({
        decision: "modify",
        at: "2026-08-31T00:00:00Z",
        rationale: "User softened the wording."
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a proposal without changing the target claim", async () => {
    const { root, claims, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_reject", "Demand is accelerating."));
      const reviewed = await store.review("proposal_reject", "reject", {
        reviewedAt: "2026-08-31T00:00:00Z",
        rationale: "Evidence is not sufficient."
      });

      expect(reviewed.object.status).toBe("rejected");
      expect((await claims.read(claim.id)).object).toEqual(claim);
      expect(reviewed.object.auditTrail?.at(-1)?.rationale).toBe("Evidence is not sufficient.");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("defers a proposal without applying it and permits explicit reopen", async () => {
    const { root, claims, claim } = await setup();

    try {
      const store = new ProposalStore({ root, projectId: "project_acme" });
      await store.create(proposal(claim, "proposal_defer", "Demand is accelerating."));
      const deferred = await store.review("proposal_defer", "defer", {
        reviewedAt: "2026-08-31T00:00:00Z"
      });
      const reopened = await store.reopen("proposal_defer");

      expect(deferred.object.status).toBe("deferred");
      expect(reopened.object.status).toBe("pending");
      expect((await claims.read(claim.id)).object).toEqual(claim);
      expect(reopened.object.auditTrail?.map((entry) => entry.decision)).toEqual(["defer", "reopen"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
