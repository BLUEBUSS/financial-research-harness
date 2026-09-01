import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleInitialBaselineApprovalSummary } from "./initial-baseline-approval-adapter.js";
import type { InitialBaselineApprovalResult } from "./initial-baseline-approval.js";

function result(projectRoot: string, overrides: Partial<InitialBaselineApprovalResult> = {}): InitialBaselineApprovalResult {
  return {
    approvalId: `initial_baseline_${"a".repeat(64)}`,
    audit: {
      kind: "initial_baseline_approval_audit",
      id: `initial_baseline_${"a".repeat(64)}`,
      projectId: "project_acme",
      candidateId: "candidate_acme",
      candidateHash: "b".repeat(64),
      claimTransitions: [{
        claimId: "claim_demand",
        beforeVersion: 1,
        afterVersion: 2,
        beforeStatus: "draft",
        afterStatus: "active",
        beforeHash: "c".repeat(64),
        afterHash: "d".repeat(64),
        beforeEvidenceStrength: "insufficient",
        afterEvidenceStrength: "insufficient"
      }],
      reviewer: "project_owner",
      reason: "Reviewed",
      approvedAt: "2026-09-01T00:00:00Z"
    },
    baseline: {
      id: "candidate_acme",
      projectId: "project_acme",
      acceptedAt: "2026-09-01T00:00:00Z",
      claimVersions: { claim_demand: 2 },
      factIds: ["fact_revenue"],
      relationshipIds: ["relationship_customer"],
      watchpointIds: ["watchpoint_demand"]
    },
    manifestPath: join(projectRoot, "research-project.yaml"),
    auditPath: join(projectRoot, ".research", "custom-audit-location", "audit.json"),
    journalPath: join(projectRoot, ".research", "custom-journal-location", "journal.json"),
    ...overrides
  };
}

describe("initial baseline approval adapter", () => {
  it("assembles bounded pointers from the domain result paths", () => {
    const projectRoot = "C:\\Research\\ACME";

    expect(assembleInitialBaselineApprovalSummary(projectRoot, result(projectRoot))).toEqual({
      approvalId: `initial_baseline_${"a".repeat(64)}`,
      candidateId: "candidate_acme",
      candidateHash: "b".repeat(64),
      acceptedBaselineId: "candidate_acme",
      claimVersions: { claim_demand: 2 },
      counts: { claims: 1, facts: 1, relationships: 1, watchpoints: 1 },
      auditPointer: ".research/custom-audit-location/audit.json",
      journalPointer: ".research/custom-journal-location/journal.json"
    });
  });

  it("rejects an audit or journal path outside the project root", () => {
    const projectRoot = "C:\\Research\\ACME";
    const escaped = result(projectRoot, { auditPath: "C:\\Research\\outside-audit.json" });

    expect(() => assembleInitialBaselineApprovalSummary(projectRoot, escaped)).toThrow(/path|project|relative/i);
  });
});
