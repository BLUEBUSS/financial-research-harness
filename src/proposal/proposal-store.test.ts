import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaimSchema, type Claim, type UpdateProposal } from "../domain/schemas.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { ProposalStore } from "./proposal-store.js";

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
