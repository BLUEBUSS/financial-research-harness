import { describe, expect, it } from "vitest";
import { FactCandidateSchema } from "../domain/schemas.js";
import { buildFactCandidateQuality } from "./fact-candidate-quality.js";

const hash = "a".repeat(64);
const candidate = (id: string, status: "pending_review" = "pending_review") => FactCandidateSchema.parse({
  kind: "fact_candidate", id, version: 1, candidateType: "structured", riskTier: "high", status, subjectEntityId: "entity_example", predicate: "revenue", value: "123", unit: "USD", period: "2025-01-01", sourceClass: "primary", sourceArtifactIds: [`artifact_${id}`], provenance: [{ artifactId: `artifact_${id}`, sourceDocumentId: "doc_example", sourceHash: hash, sourceClass: "primary", locator: { sourceHash: hash, section: "Outlook", charStart: 0, charEnd: 4 }, parserName: "generic", parserVersion: "v1" }], ruleId: "rule_example", inputHash: hash, profileId: "profile_example", profileHash: hash, ruleHash: hash
});

describe("fact candidate quality metrics", () => {
  it("reports explicit numerators and denominators without mixing deferred reviews", () => {
    const report = buildFactCandidateQuality({
      reviews: [
        { candidate: candidate("candidate_accept"), outcome: "accepted", reason: "confirmed", locatorResolved: true, expected: { value: "123", unit: "USD", period: "2025-01-01", subjectEntityId: "entity_example" } },
        { candidate: candidate("candidate_modify"), outcome: "modified", reason: "corrected", locatorResolved: false, expected: { value: "124", unit: "USD", period: "2025-01-01", subjectEntityId: "entity_example" } },
        { candidate: candidate("candidate_reject"), outcome: "rejected", reason: "wrong source", locatorResolved: true },
        { candidate: candidate("candidate_defer"), outcome: "deferred", reason: "needs review", locatorResolved: true }
      ],
      parserCoverage: { expectedSlots: ["a", "b", "c", "d"], completedSlots: ["a", "b", "c"] },
      explicitFailureCount: 1
    });
    expect(report.candidatePrecision).toEqual({ numerator: 2, denominator: 3, ratio: 2 / 3 });
    expect(report.deferCount).toBe(1);
    expect(report.valueCorrectness).toEqual({ numerator: 1, denominator: 2, ratio: 0.5 });
    expect(report.unitCorrectness).toEqual({ numerator: 2, denominator: 2, ratio: 1 });
    expect(report.periodCorrectness).toEqual({ numerator: 2, denominator: 2, ratio: 1 });
    expect(report.entityCorrectness).toEqual({ numerator: 2, denominator: 2, ratio: 1 });
    expect(report.locatorResolution).toEqual({ numerator: 3, denominator: 4, ratio: 0.75 });
    expect(report.statusCounts).toEqual({ accepted: 1, modified: 1, rejected: 1, deferred: 1 });
    expect(report.reasonDistribution).toEqual({ confirmed: 1, corrected: 1, "wrong source": 1, "needs review": 1 });
    expect(report.parserCoverage).toEqual({ numerator: 3, denominator: 4, ratio: 0.75 });
    expect(report.explicitFailureCount).toBe(1);
  });

  it("does not fabricate a ratio for a zero-denominator metric or accept unknown outcomes", () => {
    const report = buildFactCandidateQuality({ reviews: [], parserCoverage: { expectedSlots: [], completedSlots: [] }, explicitFailureCount: 0 });
    expect(report.candidatePrecision).toEqual({ numerator: 0, denominator: 0, ratio: null });
    expect(report.parserCoverage).toEqual({ numerator: 0, denominator: 0, ratio: null });
    expect(() => buildFactCandidateQuality({ reviews: [{ candidate: candidate("candidate_unknown"), outcome: "unknown" as never, reason: "bad", locatorResolved: false }], parserCoverage: { expectedSlots: [], completedSlots: [] }, explicitFailureCount: 0 })).toThrow(/invalid|outcome|status/i);
    expect(() => buildFactCandidateQuality({ reviews: [], parserCoverage: { expectedSlots: ["a"], completedSlots: ["a", "unknown"] }, explicitFailureCount: 0 })).toThrow(/slot/i);
    expect(() => buildFactCandidateQuality({ reviews: [], parserCoverage: { expectedSlots: ["a", "a"], completedSlots: ["a"] }, explicitFailureCount: 0 })).toThrow(/duplicate/i);
  });
});
