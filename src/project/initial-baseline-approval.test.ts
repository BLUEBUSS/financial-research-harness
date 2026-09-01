import { describe, expect, it } from "vitest";
import {
  InitialBaselineApprovalAuditSchema,
  InitialBaselineApprovalRequestSchema,
  type Claim,
  type BaselineCandidate,
  type InitialBaselineApprovalRequest
} from "../domain/schemas.js";
import {
  hashBaselineCandidate,
  hashBaselineMarkdownObject,
  validateInitialBaselineApprovalRequest
} from "./baseline-candidate.js";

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

const request = (overrides: Partial<InitialBaselineApprovalRequest> = {}): InitialBaselineApprovalRequest => ({
  kind: "initial_baseline_approval_request",
  projectId: "project_acme",
  candidateId: "candidate_acme",
  expectedCandidateHash: candidate.candidateHash,
  claimApprovals: [
    {
      claimId: "claim_demand",
      expectedVersion: 1,
      expectedClaimHash: claimHashes.claim_demand,
      expectedEvidenceStrength: "insufficient"
    },
    {
      claimId: "claim_supply",
      expectedVersion: 2,
      expectedClaimHash: claimHashes.claim_supply,
      expectedEvidenceStrength: "insufficient"
    }
  ],
  reviewer: "project_owner",
  reason: "Activate the complete initial hypothesis set after explicit review.",
  ...overrides
});

describe("initial baseline approval contracts", () => {
  it("accepts the exact full Claim set bound to candidate, versions, hashes, and preserved evidence strength", () => {
    const validated = validateInitialBaselineApprovalRequest(candidate, request(), claimSnapshots);

    expect(validated.claimApprovals.map((approval) => approval.claimId).sort()).toEqual(["claim_demand", "claim_supply"]);
    expect(validated.claimApprovals.every((approval) => approval.expectedEvidenceStrength === "insufficient")).toBe(true);
  });

  it("rejects duplicate and partial Claim approvals", () => {
    const duplicate = request({
      claimApprovals: [request().claimApprovals[0], request().claimApprovals[0]]
    });
    const partial = request({ claimApprovals: [request().claimApprovals[0]] });

    expect(() => InitialBaselineApprovalRequestSchema.parse(duplicate)).toThrow(/duplicate|claim/i);
    expect(() => validateInitialBaselineApprovalRequest(candidate, partial, claimSnapshots)).toThrow(/complete|claim|partial/i);
  });

  it("rejects stale candidate identity, versions, and hashes", () => {
    expect(() => validateInitialBaselineApprovalRequest(candidate, request({ expectedCandidateHash: "c".repeat(64) }), claimSnapshots)).toThrow(/candidate.*hash|stale/i);
    expect(() => validateInitialBaselineApprovalRequest(candidate, request({ candidateId: "candidate_other" }), claimSnapshots)).toThrow(/candidate/i);
    expect(() => validateInitialBaselineApprovalRequest(candidate, request({
      claimApprovals: request().claimApprovals.map((approval) => approval.claimId === "claim_demand"
        ? { ...approval, expectedVersion: 2 }
        : approval)
    }), claimSnapshots)).toThrow(/version|stale/i);
  });

  it("rejects forged Claim hashes, stale content bindings, and evidence-strength changes", () => {
    const forgedHash = request({
      claimApprovals: request().claimApprovals.map((approval) => approval.claimId === "claim_demand"
        ? { ...approval, expectedClaimHash: "f".repeat(64) }
        : approval)
    });
    const forgedStrength = request({
      claimApprovals: request().claimApprovals.map((approval) => approval.claimId === "claim_supply"
        ? { ...approval, expectedEvidenceStrength: "weak" }
        : approval)
    });
    const changedClaim = claimSnapshots.map((snapshot) => snapshot.object.id === "claim_demand"
      ? { ...snapshot, object: { ...snapshot.object, statement: "Demand content changed without a version increment." } }
      : snapshot);
    const changedBody = claimSnapshots.map((snapshot) => snapshot.object.id === "claim_supply"
      ? { ...snapshot, body: "# Supply body changed\n" }
      : snapshot);

    expect(() => validateInitialBaselineApprovalRequest(candidate, forgedHash, claimSnapshots)).toThrow(/claim.*hash|stale/i);
    expect(() => validateInitialBaselineApprovalRequest(candidate, forgedStrength, claimSnapshots)).toThrow(/evidence.*strength|stale/i);
    expect(() => validateInitialBaselineApprovalRequest(candidate, request(), changedClaim)).toThrow(/binding|hash|stale/i);
    expect(() => validateInitialBaselineApprovalRequest(candidate, request(), changedBody)).toThrow(/binding|hash|stale/i);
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
