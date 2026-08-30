import { describe, expect, it } from "vitest";
import { ExtractionProfileSchema } from "./extraction-profile.js";
import { generateCandidates } from "./generate-candidates.js";
import { ParsedArtifactSchema, type ParsedArtifact } from "../domain/schemas.js";

const sourceHash = "e".repeat(64);
const profile = ExtractionProfileSchema.parse({
  kind: "financial-research-extraction-profile",
  version: 1,
  id: "profile_example",
  name: "Example profile",
  maxExcerptChars: 600,
  rules: [
    { id: "rule_revenue", artifactKind: "xbrl_fact", entityIds: ["entity_example"], concepts: ["ex:Revenue"], expectedUnits: ["USD"], periodPolicy: "exact", expectedPeriods: ["2025-01-01"], predicate: "revenue", riskTier: "high" },
    { id: "rule_demand", artifactKind: "text_block", entityIds: ["entity_example"], entityAliases: ["Example Company"], sections: ["Outlook"], keywords: ["demand"], predicate: "demand_signal", riskTier: "medium", maxExcerptChars: 40 },
    { id: "rule_table", artifactKind: "table_cell", entityIds: ["entity_example"], tables: ["Metrics"], columns: ["Revenue"], predicate: "table_revenue", riskTier: "low" }
  ]
});

const artifact = (value: ParsedArtifact): ParsedArtifact => ParsedArtifactSchema.parse(value);
const artifacts: ParsedArtifact[] = [
  artifact({ kind: "xbrl_fact", id: "artifact_xbrl_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", concept: "ex:Revenue", label: "Revenue", normalizedValue: "9007199254740993", contextId: "ctx_1", unit: "USD", period: { kind: "instant", instant: "2025-01-01" }, locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 1 }, parserName: "inline-xbrl", parserVersion: "xbrl-v1", warnings: [] }),
  artifact({ kind: "text_block", id: "artifact_text_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", normalizedText: `Example Company demand ${"signal ".repeat(100)}`, locator: { sourceHash, section: "Outlook", charStart: 0, charEnd: 700 }, parserName: "generic-html", parserVersion: "html-v1", warnings: [] }),
  artifact({ kind: "table_cell", id: "artifact_table_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", normalizedText: "9007199254740993", table: "Metrics", rowLabel: "2025", columnLabel: "Revenue", locator: { sourceHash, table: "Metrics", row: "2025", column: "Revenue" }, parserName: "generic-html", parserVersion: "html-v1", warnings: [] })
];
const xbrlArtifact = artifacts.find((item): item is Extract<ParsedArtifact, { kind: "xbrl_fact" }> => item.kind === "xbrl_fact")!;

describe("deterministic fact candidate generation", () => {
  it("generates structured and bounded narrative candidates with provenance", () => {
    const result = generateCandidates({ artifacts, profile, inputHash: sourceHash });
    expect(result.candidates).toHaveLength(3);
    const xbrl = result.candidates.find((candidate) => candidate.ruleId === "rule_revenue")!;
    expect(xbrl).toMatchObject({ value: "9007199254740993", unit: "USD", period: "2025-01-01", sourceArtifactIds: ["artifact_xbrl_1"], sourceClass: "primary" });
    expect(xbrl.provenance[0]).toMatchObject({ artifactId: "artifact_xbrl_1", sourceHash, locator: { occurrence: 1 }, parserName: "inline-xbrl" });
    const narrative = result.candidates.find((candidate) => candidate.ruleId === "rule_demand")!;
    expect(narrative.excerpt!.length).toBeLessThanOrEqual(40);
    expect(narrative).toMatchObject({ predicate: "demand_signal", subjectEntityId: "entity_example" });
    expect(Object.keys(narrative)).not.toEqual(expect.arrayContaining(["claimImpact", "materiality", "direction", "supports", "opposes"]));
  });

  it("keeps ids stable and diagnoses unit/period mismatches and conflicting values", () => {
    const first = generateCandidates({ artifacts, profile, inputHash: sourceHash });
    const second = generateCandidates({ artifacts, profile, inputHash: sourceHash });
    expect(second.candidates).toEqual(first.candidates);
    const conflict = artifact({ ...xbrlArtifact, id: "artifact_xbrl_2", normalizedValue: "9007199254740994", locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 2 } });
    const mismatch = artifact({ ...xbrlArtifact, id: "artifact_xbrl_3", unit: "EUR", locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 3 } });
    const result = generateCandidates({ artifacts: [...artifacts, conflict, mismatch], profile, inputHash: sourceHash });
    expect(result.diagnostics.join(" ")).toMatch(/conflict|unit/i);
    expect(result.candidates.filter((candidate) => candidate.ruleId === "rule_revenue" && candidate.conflictGroupId)).toHaveLength(2);
    expect(result.candidates.some((candidate) => candidate.sourceArtifactIds.includes("artifact_xbrl_3"))).toBe(false);
  });

  it("does not silently emit candidates for wrong periods or missing literal matches", () => {
    const result = generateCandidates({ artifacts: [artifact({ ...xbrlArtifact, period: { kind: "instant", instant: "2026-01-01" } })], profile, inputHash: sourceHash });
    expect(result.candidates).toEqual([]);
    expect(result.diagnostics.join(" ")).toMatch(/period/i);
  });
});
