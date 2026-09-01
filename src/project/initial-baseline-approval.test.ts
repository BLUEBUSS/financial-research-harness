import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ClaimSchema,
  InitialBaselineApprovalAuditSchema,
  InitialBaselineApprovalRequestSchema,
  type Claim,
  type BaselineCandidate,
  type InitialBaselineApprovalRequest
} from "../domain/schemas.js";
import {
  buildBaselineCandidate,
  hashBaselineCandidate,
  hashBaselineMarkdownObject,
  preflightInitialBaselineApproval
} from "./baseline-candidate.js";
import { initializeProject } from "./initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";

const claims: Claim[] = [
  {
    id: "claim_demand",
    title: "Demand",
    statement: "Demand remains durable.",
    status: "draft",
    evidenceStrength: "insufficient",
    evidenceLinks: [],
    risks: [],
    catalysts: [],
    invalidationConditions: [],
    openQuestions: [],
    version: 1,
    updatedAt: "2026-09-01T00:00:00Z"
  },
  {
    id: "claim_supply",
    title: "Supply",
    statement: "Supply conversion remains constrained.",
    status: "draft",
    evidenceStrength: "insufficient",
    evidenceLinks: [],
    risks: [],
    catalysts: [],
    invalidationConditions: [],
    openQuestions: [],
    version: 2,
    updatedAt: "2026-09-01T00:00:00Z"
  }
];

const claimSnapshots = claims.map((claim) => ({ object: claim, body: `# ${claim.title}\n` }));
const claimHashes = Object.fromEntries(claimSnapshots.map((snapshot) => [
  snapshot.object.id,
  hashBaselineMarkdownObject(snapshot)
]));

const candidateSnapshot = {
  id: "candidate_acme",
  projectId: "project_acme",
  status: "candidate" as const,
  builtAt: "2026-09-01T01:00:00Z",
  claimVersions: { claim_demand: 1, claim_supply: 2 },
  factIds: ["fact_1", "fact_2"],
  relationshipIds: ["relationship_customer"],
  watchpointIds: ["watchpoint_demand"],
  contentBindings: {
    claims: claimHashes,
    facts: { fact_1: "1".repeat(64), fact_2: "2".repeat(64) },
    relationships: { relationship_customer: "3".repeat(64) },
    watchpoints: { watchpoint_demand: "4".repeat(64) }
  },
  candidatePath: ".research/baseline-candidates/candidate_acme.json"
};

const candidate: BaselineCandidate = {
  ...candidateSnapshot,
  candidateHash: hashBaselineCandidate(candidateSnapshot)
};

const request = (
  overrides: Partial<InitialBaselineApprovalRequest> = {},
  target: BaselineCandidate = candidate
): InitialBaselineApprovalRequest => ({
  kind: "initial_baseline_approval_request",
  projectId: target.projectId,
  candidateId: target.id,
  expectedCandidateHash: target.candidateHash,
  claimApprovals: [
    {
      claimId: "claim_demand",
      expectedVersion: 1,
      expectedClaimHash: target.contentBindings.claims.claim_demand,
      expectedEvidenceStrength: "insufficient"
    },
    {
      claimId: "claim_supply",
      expectedVersion: 2,
      expectedClaimHash: target.contentBindings.claims.claim_supply,
      expectedEvidenceStrength: "insufficient"
    }
  ],
  reviewer: "project_owner",
  reason: "Activate the complete initial hypothesis set after explicit review.",
  ...overrides
});

async function createPreflightProject() {
  const root = await mkdtemp(join(tmpdir(), "research-initial-preflight-"));
  await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-09-01T00:00:00Z" });
  const store = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  for (const snapshot of claimSnapshots) await store.write(snapshot.object, snapshot.body);
  const built = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-09-01T01:00:00Z" });
  return { root, store, candidate: built, request: request({}, built) };
}

describe("initial baseline approval contracts", () => {
  it("accepts the exact full Claim set bound to candidate, versions, hashes, and preserved evidence strength", async () => {
    const project = await createPreflightProject();
    try {
      const validated = await preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request });

      expect(validated.request.claimApprovals.map((approval) => approval.claimId).sort()).toEqual(["claim_demand", "claim_supply"]);
      expect(validated.request.claimApprovals.every((approval) => approval.expectedEvidenceStrength === "insufficient")).toBe(true);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects duplicate and partial Claim approvals", async () => {
    const duplicate = request({
      claimApprovals: [request().claimApprovals[0], request().claimApprovals[0]]
    });
    const project = await createPreflightProject();
    const partial = request({ claimApprovals: [project.request.claimApprovals[0]] }, project.candidate);

    expect(() => InitialBaselineApprovalRequestSchema.parse(duplicate)).toThrow(/duplicate|claim/i);
    try {
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: partial })).rejects.toThrow(/complete|claim|partial/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects stale candidate identity, versions, and hashes", async () => {
    const project = await createPreflightProject();
    try {
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({ expectedCandidateHash: "c".repeat(64) }, project.candidate) })).rejects.toThrow(/candidate.*hash|stale/i);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({ candidateId: "candidate_other" }, project.candidate) })).rejects.toThrow(/candidate/i);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({
        claimApprovals: project.request.claimApprovals.map((approval) => approval.claimId === "claim_demand"
        ? { ...approval, expectedVersion: 2 }
        : approval)
      }, project.candidate) })).rejects.toThrow(/version|stale/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects forged Claim hashes, stale content bindings, and evidence-strength changes", async () => {
    const project = await createPreflightProject();
    const forgedHash = request({
      claimApprovals: project.request.claimApprovals.map((approval) => approval.claimId === "claim_demand"
        ? { ...approval, expectedClaimHash: "f".repeat(64) }
        : approval)
    }, project.candidate);
    const forgedStrength = request({
      claimApprovals: project.request.claimApprovals.map((approval) => approval.claimId === "claim_supply"
        ? { ...approval, expectedEvidenceStrength: "weak" }
        : approval)
    }, project.candidate);

    try {
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: forgedHash })).rejects.toThrow(/claim.*hash|stale/i);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: forgedStrength })).rejects.toThrow(/evidence.*strength|stale/i);
      await project.store.write({ ...claims[0], statement: "Demand content changed without a version increment." }, claimSnapshots[0].body);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request })).rejects.toThrow(/binding|hash|stale/i);
      await project.store.write(claims[0], claimSnapshots[0].body);
      await project.store.write(claims[1], "# Supply body changed\n");
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request })).rejects.toThrow(/binding|hash|stale/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects unsafe IDs, missing reviewer or reason, invalid hashes, and unknown fields", () => {
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), candidateId: "../candidate" })).toThrow();
    for (const reserved of ["CON", "aux.md", "NUL.json", "COM9.txt", "lpt1.audit"]) {
      expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), candidateId: reserved })).toThrow(/identifier|reserved|device/i);
      expect(() => InitialBaselineApprovalRequestSchema.parse({
        ...request(),
        claimApprovals: [{ ...request().claimApprovals[0], claimId: reserved }, request().claimApprovals[1]]
      })).toThrow(/identifier|reserved|device/i);
    }
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), reviewer: "" })).toThrow();
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), reason: "" })).toThrow();
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), expectedCandidateHash: "bad" })).toThrow();
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), unexpected: true })).toThrow();
  });

  it("requires an auditable version increment while preserving evidence strength", () => {
    const audit = {
      kind: "initial_baseline_approval_audit" as const,
      id: "approval_candidate_acme",
      projectId: "project_acme",
      candidateId: "candidate_acme",
      candidateHash: candidate.candidateHash,
      claimTransitions: [
        {
          claimId: "claim_demand",
          beforeVersion: 1,
          afterVersion: 2,
          beforeStatus: "draft" as const,
          afterStatus: "active" as const,
          beforeHash: "a".repeat(64),
          afterHash: "c".repeat(64),
          beforeEvidenceStrength: "insufficient" as const,
          afterEvidenceStrength: "insufficient" as const
        },
        {
          claimId: "claim_supply",
          beforeVersion: 2,
          afterVersion: 3,
          beforeStatus: "draft" as const,
          afterStatus: "active" as const,
          beforeHash: "b".repeat(64),
          afterHash: "d".repeat(64),
          beforeEvidenceStrength: "insufficient" as const,
          afterEvidenceStrength: "insufficient" as const
        }
      ],
      reviewer: "project_owner",
      reason: "Explicitly activate the reviewed initial Claim set.",
      approvedAt: "2026-09-01T02:00:00Z"
    };

    expect(InitialBaselineApprovalAuditSchema.parse(audit)).toEqual(audit);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], afterVersion: 1 }]
    })).toThrow(/version|increment/i);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], afterEvidenceStrength: "weak" }]
    })).toThrow(/evidence|strength|preserve/i);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], beforeStatus: "active" }]
    })).toThrow(/draft|active|status|transition/i);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], afterHash: audit.claimTransitions[0].beforeHash }]
    })).toThrow(/hash|change|different/i);
  });

  it("does not permit an approval-time timestamp to alter the expected candidate hash", () => {
    const base = hashBaselineCandidate(candidateSnapshot);
    expect(() => hashBaselineCandidate({ ...candidateSnapshot, approvedAt: "2026-09-01T02:00:00Z" })).toThrow(/unrecognized|unknown|strict/i);
    expect(hashBaselineCandidate(candidate)).toBe(base);
  });
});
