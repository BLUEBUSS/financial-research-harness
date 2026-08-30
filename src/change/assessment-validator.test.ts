import { describe, expect, it } from "vitest";
import type { Claim, EvidenceLink, Fact, PreparedDelta, SourceDocument } from "../domain/types.js";
import { validateImpactAssessment } from "./assessment-validator.js";
import { hashImpactAssessment } from "./assessment-hash.js";

const delta = (overrides: Partial<PreparedDelta> = {}): PreparedDelta => ({
  id: "delta_1",
  projectId: "project_acme",
  runId: "run_1",
  baselineId: "baseline_1",
  eventIds: ["event_1"],
  factIds: ["fact_1"],
  sourceDocumentIds: ["doc_1"],
  entityIds: ["entity_acme"],
  predicates: ["demand_growth"],
  conflictGroupIds: [],
  candidateClaimIds: ["claim_demand"],
  candidateWatchpointIds: [],
  deterministicMatches: [{
    kind: "evidence_link",
    objectId: "evidence_1",
    factIds: ["fact_1"],
    claimIds: ["claim_demand"],
    reason: "Exact EvidenceLink match."
  }],
  unresolvedReasons: [],
  inputHash: "a".repeat(64),
  ...overrides
});

const fact: Fact = {
  id: "fact_1",
  subjectEntityId: "entity_acme",
  predicate: "demand_growth",
  value: "increasing",
  period: "2026-Q3",
  sourceDocumentId: "doc_1",
  sourceLocator: "page:1",
  extractionStatus: "reviewed"
};

const claim: Claim = {
  id: "claim_demand",
  title: "Demand",
  statement: "Demand remains durable.",
  status: "active",
  evidenceStrength: "moderate",
  evidenceLinks: ["evidence_1"],
  risks: [],
  catalysts: [],
  invalidationConditions: [],
  openQuestions: [],
  version: 1,
  updatedAt: "2026-08-30T00:00:00Z"
};

const evidence: EvidenceLink = {
  id: "evidence_1",
  claimId: "claim_demand",
  factId: "fact_1",
  sourceDocumentId: "doc_1",
  stance: "supports",
  sourceLocator: "page:1",
  relevanceReason: "The source states the fact.",
  freshness: "current"
};

const document: SourceDocument = {
  id: "doc_1",
  title: "Disclosure",
  sourceClass: "primary",
  publisher: "Example Company",
  observedAt: "2026-08-30T00:00:00Z",
  originalPath: "sources/official/disclosure.txt",
  contentHash: "b".repeat(64),
  parseStatus: "parsed"
};

const assessment = (overrides: Record<string, unknown> = {}) => {
  const base = {
  id: "assessment_1",
  deltaId: "delta_1",
  deltaInputHash: "a".repeat(64),
  assessor: {
    kind: "codex_agent",
    model: "bounded-codex",
    schemaVersion: "impact-assessment.v1",
    promptVersion: "prompt.v1",
    rulesetVersion: "rules.v1"
  },
  classification: "strengthen",
  affectedClaimIds: ["claim_demand"],
  evidenceLinkIds: ["evidence_1"],
  proposedMateriality: "medium",
  rationale: "The bounded primary source supports the existing Claim.",
  followUpQuestions: [],
  ...overrides
  };
  return {
    ...base,
    outputHash: typeof overrides.outputHash === "string" ? overrides.outputHash : hashImpactAssessment(base)
  };
};

const input = (overrides: Record<string, unknown> = {}) => ({
  assessment: assessment(),
  delta: delta(),
  facts: [fact],
  claims: [claim],
  evidenceLinks: [evidence],
  documents: [document],
  materialityFloor: "medium" as const,
  ...overrides
});

describe("bounded impact assessment validator", () => {
  it("accepts a fully bounded directional assessment", () => {
    const result = validateImpactAssessment(input());

    expect(result.accepted).toBe(true);
    expect(result.finalMateriality).toBe("medium");
    expect(result.rejectionReasons).toEqual([]);
  });

  it("rejects an assessment that references an unknown delta or Claim", () => {
    const unknownDelta = validateImpactAssessment(input({ assessment: assessment({ deltaId: "delta_other" }) }));
    const unknownClaim = validateImpactAssessment(input({ assessment: assessment({ affectedClaimIds: ["claim_other"] }) }));

    expect(unknownDelta.accepted).toBe(false);
    expect(unknownDelta.rejectionReasons.join(" ")).toMatch(/delta/i);
    expect(unknownClaim.accepted).toBe(false);
    expect(unknownClaim.rejectionReasons.join(" ")).toMatch(/claim/i);
  });

  it("rejects a forged output hash even when its format is valid", () => {
    const result = validateImpactAssessment(input({
      assessment: assessment({ rationale: "The rationale was changed after hashing.", outputHash: "c".repeat(64) })
    }));

    expect(result.accepted).toBe(false);
    expect(result.rejectionReasons.join(" ")).toMatch(/hash/i);
  });

  it("rejects an assessment bound to a previous delta input hash", () => {
    const result = validateImpactAssessment(input({
      assessment: assessment({ deltaInputHash: "d".repeat(64) })
    }));

    expect(result.accepted).toBe(false);
    expect(result.rejectionReasons.join(" ")).toMatch(/input hash|delta.*hash|stale/i);
  });

  it("requires each directional affected Claim to have its own bounded EvidenceLink", () => {
    const otherClaim: Claim = { ...claim, id: "claim_other", title: "Other", evidenceLinks: [] };
    const result = validateImpactAssessment(input({
      delta: delta({ candidateClaimIds: ["claim_demand", "claim_other"] }),
      claims: [claim, otherClaim],
      assessment: assessment({ affectedClaimIds: ["claim_other"] })
    }));

    expect(result.accepted).toBe(false);
    expect(result.rejectionReasons.join(" ")).toMatch(/citation|EvidenceLink|Claim/i);
  });

  it("rejects evidence outside the bounded delta and invalid source locators", () => {
    const outside = {
      ...evidence,
      id: "evidence_other",
      factId: "fact_other",
      sourceDocumentId: "doc_other"
    } as EvidenceLink;
    const outsideResult = validateImpactAssessment(input({
      assessment: assessment({ evidenceLinkIds: ["evidence_other"] }),
      evidenceLinks: [evidence, outside]
    }));
    const invalidLocator = validateImpactAssessment(input({
      evidenceLinks: [{ ...evidence, sourceLocator: "" }]
    }));

    expect(outsideResult.accepted).toBe(false);
    expect(outsideResult.rejectionReasons.join(" ")).toMatch(/bounded|outside|fact|source/i);
    expect(invalidLocator.accepted).toBe(false);
    expect(invalidLocator.rejectionReasons.join(" ")).toMatch(/locator|evidence/i);
  });

  it("rejects missing assessor provenance and a materiality downgrade", () => {
    const missingProvenance = validateImpactAssessment(input({
      assessment: assessment({ assessor: { kind: "codex_agent", schemaVersion: "impact-assessment.v1", rulesetVersion: "rules.v1" } })
    }));
    const downgrade = validateImpactAssessment(input({
      assessment: assessment({ proposedMateriality: "low" }),
      materialityFloor: "high"
    }));

    expect(missingProvenance.accepted).toBe(false);
    expect(missingProvenance.rejectionReasons.join(" ")).toMatch(/provenance|schema|assessor/i);
    expect(downgrade.accepted).toBe(false);
    expect(downgrade.finalMateriality).toBe("high");
    expect(downgrade.rejectionReasons.join(" ")).toMatch(/materiality|floor/i);
  });

  it("rejects directional assessments for conflict or unresolved external signals", () => {
    const conflict = validateImpactAssessment(input({
      delta: delta({ conflictGroupIds: ["conflict_1"] })
    }));
    const external = validateImpactAssessment(input({
      delta: delta({ unresolvedReasons: [] }),
      documents: [{ ...document, sourceClass: "external_signal" }]
    }));
    const stale = validateImpactAssessment(input({
      evidenceLinks: [{ ...evidence, freshness: "stale" }]
    }));

    expect(conflict.accepted).toBe(false);
    expect(conflict.rejectionReasons.join(" ")).toMatch(/conflict|direction/i);
    expect(external.accepted).toBe(false);
    expect(external.rejectionReasons.join(" ")).toMatch(/external|unresolved|direction/i);
    expect(stale.accepted).toBe(false);
    expect(stale.rejectionReasons.join(" ")).toMatch(/stale|direction/i);
  });

  it("rejects direct active Claim mutation but accepts bounded uncertain and new-claim assessments", () => {
    const mutation = validateImpactAssessment(input({
      assessment: assessment({ mutatesActiveClaim: true })
    }));
    const uncertain = validateImpactAssessment(input({
      assessment: assessment({ classification: "uncertain", affectedClaimIds: [] })
    }));
    const newClaim = validateImpactAssessment(input({
      assessment: assessment({
        classification: "new_claim",
        affectedClaimIds: [],
        newClaimCandidate: {
          title: "A new bounded signal",
          statement: "The evidence may support a new research question.",
          reason: "No existing Claim is a safe target."
        }
      })
    }));

    expect(mutation.accepted).toBe(false);
    expect(mutation.rejectionReasons.join(" ")).toMatch(/active|mutation|schema/i);
    expect(uncertain.accepted).toBe(true);
    expect(newClaim.accepted).toBe(true);
  });
});
