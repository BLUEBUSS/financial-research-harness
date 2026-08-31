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
    { id: "rule_revenue", artifactKind: "xbrl_fact", entityIds: ["entity_example"], sourceDocumentIds: ["doc_example"], concepts: ["ex:Revenue"], expectedUnits: ["USD"], allowedContextScopes: ["consolidated"], periodPolicy: "exact", expectedPeriods: ["2025-01-01"], predicate: "revenue", riskTier: "high" },
    { id: "rule_demand", artifactKind: "text_block", entityIds: ["entity_example"], entityAliases: ["Example Company"], sections: ["Outlook"], keywords: ["demand"], predicate: "demand_signal", riskTier: "medium", maxExcerptChars: 40 },
    { id: "rule_table", artifactKind: "table_cell", entityIds: ["entity_example"], tables: ["Metrics"], columns: ["Revenue"], predicate: "table_revenue", riskTier: "low" }
  ]
});

const artifact = (value: ParsedArtifact): ParsedArtifact => ParsedArtifactSchema.parse(value);
const artifacts: ParsedArtifact[] = [
  artifact({ kind: "xbrl_fact", id: "artifact_xbrl_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", concept: "ex:Revenue", label: "Revenue", normalizedValue: "9007199254740993", contextId: "ctx_1", contextScope: "consolidated", dimensions: [], unit: "USD", period: { kind: "instant", instant: "2025-01-01" }, locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 1, contextScope: "consolidated", dimensions: [] }, parserName: "inline-xbrl", parserVersion: "xbrl-v1", warnings: [] }),
  artifact({ kind: "text_block", id: "artifact_text_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", normalizedText: `Example Company demand ${"signal ".repeat(100)}`, locator: { sourceHash, section: "Outlook", charStart: 0, charEnd: 700 }, parserName: "generic-html", parserVersion: "html-v1", warnings: [] }),
  artifact({ kind: "table_cell", id: "artifact_table_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", normalizedText: "9007199254740993", table: "Metrics", rowLabel: "2025", columnLabel: "Revenue", locator: { sourceHash, table: "Metrics", row: "2025", column: "Revenue" }, parserName: "generic-html", parserVersion: "html-v1", warnings: [] })
];
const xbrlArtifact = artifacts.find((item): item is Extract<ParsedArtifact, { kind: "xbrl_fact" }> => item.kind === "xbrl_fact")!;
const textArtifact = artifacts.find((item): item is Extract<ParsedArtifact, { kind: "text_block" }> => item.kind === "text_block")!;
const tableArtifact = artifacts.find((item): item is Extract<ParsedArtifact, { kind: "table_cell" }> => item.kind === "table_cell")!;

describe("deterministic fact candidate generation", () => {
  it("generates structured and bounded narrative candidates with provenance", () => {
    const result = generateCandidates({ artifacts, profile, inputHash: sourceHash });
    expect(result.candidates).toHaveLength(3);
    const xbrl = result.candidates.find((candidate) => candidate.ruleId === "rule_revenue")!;
    expect(xbrl).toMatchObject({ value: "9007199254740993", unit: "USD", period: "2025-01-01", sourceArtifactIds: ["artifact_xbrl_1"], sourceClass: "primary" });
    expect(xbrl.provenance[0]).toMatchObject({ artifactId: "artifact_xbrl_1", sourceHash, locator: { occurrence: 1 }, parserName: "inline-xbrl" });
    const narrative = result.candidates.find((candidate) => candidate.ruleId === "rule_demand")!;
    expect(narrative.excerpt!.length).toBeLessThanOrEqual(40);
    expect(narrative.excerpt).toContain("demand");
    expect(narrative).toMatchObject({ matchedKeyword: "demand", matchedOffset: expect.any(Number) });
    expect(narrative).toMatchObject({ predicate: "demand_signal", subjectEntityId: "entity_example" });
    expect(Object.keys(narrative)).not.toEqual(expect.arrayContaining(["claimImpact", "materiality", "direction", "supports", "opposes"]));
  });

  it("keeps ids stable and diagnoses unit/period mismatches and conflicting values", () => {
    const first = generateCandidates({ artifacts, profile, inputHash: sourceHash });
    const second = generateCandidates({ artifacts, profile, inputHash: sourceHash });
    expect(second.candidates).toEqual(first.candidates);
    const conflict = artifact({ ...xbrlArtifact, id: "artifact_xbrl_2", normalizedValue: "9007199254740994", locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 2, contextScope: "consolidated", dimensions: [] } });
    const mismatch = artifact({ ...xbrlArtifact, id: "artifact_xbrl_3", unit: "EUR", locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 3, contextScope: "consolidated", dimensions: [] } });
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

  it("does not assign a scoped rule to another source document", () => {
    const microsoftArtifact = artifact({ ...xbrlArtifact, id: "artifact_microsoft", sourceDocumentId: "doc_microsoft" });
    const result = generateCandidates({ artifacts: [microsoftArtifact], profile, inputHash: sourceHash });
    expect(result.candidates).toEqual([]);
    expect(result.diagnostics.join(" ")).toMatch(/source|scope/i);
  });

  it("changes candidate identity when the profile or rule content changes", () => {
    const changedProfile = ExtractionProfileSchema.parse({ ...profile, rules: profile.rules.map((rule) => rule.id === "rule_revenue" ? { ...rule, riskTier: "medium" } : rule) });
    const first = generateCandidates({ artifacts, profile, inputHash: sourceHash }).candidates.find((candidate) => candidate.ruleId === "rule_revenue")!;
    const second = generateCandidates({ artifacts, profile: changedProfile, inputHash: sourceHash }).candidates.find((candidate) => candidate.ruleId === "rule_revenue")!;
    expect(second.id).not.toBe(first.id);
    expect(second.profileHash).not.toBe(first.profileHash);
    expect(second.ruleHash).not.toBe(first.ruleHash);
  });

  it("anchors a late keyword inside the bounded narrative excerpt", () => {
    const text = `Example Company ${"context ".repeat(150)} demand appears here.`;
    const late = artifact({ ...textArtifact, normalizedText: text, locator: { sourceHash, section: "Outlook", charStart: 0, charEnd: text.length } });
    const result = generateCandidates({ artifacts: [late], profile, inputHash: sourceHash });
    const narrative = result.candidates.find((candidate) => candidate.ruleId === "rule_demand")!;
    expect(narrative.excerpt).toContain("demand");
    expect(narrative.excerpt!.length).toBeLessThanOrEqual(40);
  });

  it("derives and validates table periods and units from literal configuration", () => {
    const tableProfile = ExtractionProfileSchema.parse({ ...profile, rules: [{ id: "rule_table_exact", artifactKind: "table_cell", entityIds: ["entity_example"], sourceDocumentIds: ["doc_example"], tables: ["Metrics"], columns: ["Revenue"], expectedUnits: ["USD"], periodPolicy: "exact", periodSource: { kind: "row" }, expectedPeriods: ["2025"], predicate: "table_revenue", riskTier: "high" }] });
    const table = artifact({ ...tableArtifact, unit: "USD", period: "2025" }) as Extract<ParsedArtifact, { kind: "table_cell" }>;
    expect(generateCandidates({ artifacts: [table], profile: tableProfile, inputHash: sourceHash }).candidates).toHaveLength(1);
    const wrong = artifact({ ...table, id: "artifact_table_wrong", period: "2026" });
    const result = generateCandidates({ artifacts: [wrong], profile: tableProfile, inputHash: sourceHash });
    expect(result.candidates).toEqual([]);
    expect(result.diagnostics.join(" ")).toMatch(/period/i);
  });

  it("generates bounded narrative candidates from page-addressable PDF text", () => {
    const pdfProfile = ExtractionProfileSchema.parse({ ...profile, rules: [{ id: "rule_pdf", artifactKind: "pdf_page_text", entityIds: ["entity_example"], sourceDocumentIds: ["doc_example"], entityAliases: ["Example"], sections: ["pdf"], keywords: ["capacity"], predicate: "capacity_signal", riskTier: "medium", maxExcerptChars: 50 }] });
    const pdfArtifact = artifact({ kind: "pdf_page_text", id: "artifact_pdf_1", sourceDocumentId: "doc_example", sourceHash, sourceClass: "primary", normalizedText: "Example capacity remains available.", pageNumber: 1, locator: { sourceHash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1", warnings: [] });
    const result = generateCandidates({ artifacts: [pdfArtifact], profile: pdfProfile, inputHash: sourceHash });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ predicate: "capacity_signal", matchedKeyword: "capacity", sourceArtifactIds: ["artifact_pdf_1"] });
  });

  it("diagnoses a PDF narrative source-scope mismatch instead of silently accepting it", () => {
    const pdfProfile = ExtractionProfileSchema.parse({ ...profile, rules: [{ id: "rule_pdf_scope", artifactKind: "pdf_page_text", entityIds: ["entity_example"], sourceDocumentIds: ["doc_example"], entityAliases: ["Example"], sections: ["pdf"], keywords: ["capacity"], predicate: "capacity_signal", riskTier: "medium", maxExcerptChars: 50 }] });
    const pdfArtifact = artifact({ kind: "pdf_page_text", id: "artifact_pdf_other", sourceDocumentId: "doc_other", sourceHash, sourceClass: "primary", normalizedText: "Example capacity remains available.", pageNumber: 1, locator: { sourceHash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1", warnings: [] });
    const result = generateCandidates({ artifacts: [pdfArtifact], profile: pdfProfile, inputHash: sourceHash });
    expect(result.candidates).toEqual([]);
    expect(result.diagnostics.join(" ")).toMatch(/source|scope/i);
  });

  it("excludes dimensional facts with a diagnostic when a rule allows consolidated only", () => {
    const dimensional = artifact({ ...xbrlArtifact, id: "artifact_dimensional", contextScope: "dimensional", dimensions: [{ kind: "explicit", dimension: "ex:RegionAxis", member: "ex:USMember" }], locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 1, contextScope: "dimensional", dimensions: [{ kind: "explicit", dimension: "ex:RegionAxis", member: "ex:USMember" }] } });
    const result = generateCandidates({ artifacts: [dimensional], profile, inputHash: sourceHash });
    expect(result.candidates).toEqual([]);
    expect(result.diagnostics.join(" ")).toMatch(/context|dimensional/i);
  });

  it("generates ten consolidated Revenues and GrossProfit candidates across synthetic 10-K and Q1 scopes", () => {
    const financialProfile = ExtractionProfileSchema.parse({ kind: "financial-research-extraction-profile", version: 1, id: "profile_financial", name: "Financial calibration", rules: [
      { id: "rule_revenues", artifactKind: "xbrl_fact", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_10k", "source_q1"], concepts: ["us-gaap:Revenues"], expectedUnits: ["iso4217:USD"], allowedContextScopes: ["consolidated"], periodPolicy: "required", predicate: "revenues", riskTier: "high" },
      { id: "rule_gross_profit", artifactKind: "xbrl_fact", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_10k", "source_q1"], concepts: ["us-gaap:GrossProfit"], expectedUnits: ["iso4217:USD"], allowedContextScopes: ["consolidated"], periodPolicy: "required", predicate: "gross_profit", riskTier: "high" }
    ] });
    const periods10k = ["2022", "2023", "2024"];
    const periodsQ1 = ["2024-Q1", "2023-Q1"];
    const make = (id: string, sourceDocumentId: string, concept: string, value: string, period: string): ParsedArtifact => artifact({ kind: "xbrl_fact", id, sourceDocumentId, sourceHash, sourceClass: "primary", concept, normalizedValue: value, contextId: `${sourceDocumentId}_${period}`, contextScope: "consolidated", dimensions: [], unit: "iso4217:USD", period: { kind: "instant", instant: period }, locator: { sourceHash, concept, contextId: `${sourceDocumentId}_${period}`, occurrence: 1, contextScope: "consolidated", dimensions: [] }, parserName: "inline-xbrl", parserVersion: "xbrl-v2", warnings: [] });
    const financialArtifacts: ParsedArtifact[] = [...periods10k.flatMap((period, index) => [make(`revenue10k${index}`, "source_10k", "us-gaap:Revenues", `${100 + index}`, period), make(`gross10k${index}`, "source_10k", "us-gaap:GrossProfit", `${70 + index}`, period)]), ...periodsQ1.flatMap((period, index) => [make(`revenueq1${index}`, "source_q1", "us-gaap:Revenues", `${40 + index}`, period), make(`grossq1${index}`, "source_q1", "us-gaap:GrossProfit", `${28 + index}`, period)])];
    const result = generateCandidates({ artifacts: financialArtifacts, profile: financialProfile, inputHash: sourceHash });
    expect(result.candidates).toHaveLength(10);
    expect(result.candidates.every((candidate) => candidate.unit === "iso4217:USD" && candidate.period && candidate.subjectEntityId === "entity_nvidia" && candidate.provenance[0]?.locator)).toBe(true);
  });

  it("folds repeated equivalent XBRL candidates to ten stable consolidated candidates", () => {
    const financialProfile = ExtractionProfileSchema.parse({ kind: "financial-research-extraction-profile", version: 1, id: "profile_real_shape", name: "Real-shaped calibration", rules: [
      { id: "rule_revenues", artifactKind: "xbrl_fact", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_10k", "source_q1"], concepts: ["us-gaap:Revenues"], expectedUnits: ["iso4217:USD"], allowedContextScopes: ["consolidated"], periodPolicy: "required", predicate: "revenues", riskTier: "high" },
      { id: "rule_gross_profit", artifactKind: "xbrl_fact", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_10k", "source_q1"], concepts: ["us-gaap:GrossProfit"], expectedUnits: ["iso4217:USD"], allowedContextScopes: ["consolidated"], periodPolicy: "required", predicate: "gross_profit", riskTier: "high" }
    ] });
    const periods = ["FY2022", "FY2023", "FY2024", "2024-Q1", "2023-Q1"];
    const make = (id: string, sourceDocumentId: string, concept: string, value: string, period: string, occurrence: number): ParsedArtifact => artifact({ kind: "xbrl_fact", id, sourceDocumentId, sourceHash, sourceClass: "primary", concept, normalizedValue: value, contextId: `${sourceDocumentId}_${period}`, contextScope: "consolidated", dimensions: [], unit: "iso4217:USD", period: { kind: "instant", instant: period }, locator: { sourceHash, concept, contextId: `${sourceDocumentId}_${period}`, occurrence, contextScope: "consolidated", dimensions: [] }, parserName: "inline-xbrl", parserVersion: "xbrl-v2", warnings: [] });
    const financialArtifacts: ParsedArtifact[] = periods.flatMap((period, periodIndex) => {
      const sourceDocumentId = periodIndex < 3 ? "source_10k" : "source_q1";
      return [
        ...[1, 2, 3, 4].map((occurrence) => make(`revenue_${periodIndex}_${occurrence}`, sourceDocumentId, "us-gaap:Revenues", `${100 + periodIndex}`, period, occurrence)),
        make(`gross_${periodIndex}`, sourceDocumentId, "us-gaap:GrossProfit", `${70 + periodIndex}`, period, 1)
      ];
    });
    const first = generateCandidates({ artifacts: financialArtifacts, profile: financialProfile, inputHash: sourceHash });
    const shuffled = generateCandidates({ artifacts: financialArtifacts.slice().reverse(), profile: financialProfile, inputHash: sourceHash });
    expect(first.candidates).toHaveLength(10);
    expect(first.coverage).toMatchObject({ rawCandidateCount: 25, equivalentDuplicatesCollapsed: 15, finalCandidateCount: 10 });
    expect(shuffled.candidates).toEqual(first.candidates);
    expect(first.candidates.filter((candidate) => candidate.predicate === "revenues").every((candidate) => candidate.provenance[0]?.locator.occurrence === 1)).toBe(true);
    expect(first.diagnostics.join(" ")).toMatch(/xbrl_equivalent_duplicate_collapsed|retainedCandidate|retainedArtifact/i);

    const conflict = make("revenue_conflict", "source_10k", "us-gaap:Revenues", "999", "FY2022", 5);
    const conflicted = generateCandidates({ artifacts: [...financialArtifacts, conflict], profile: financialProfile, inputHash: sourceHash });
    expect(conflicted.candidates).toHaveLength(11);
    expect(conflicted.candidates.filter((candidate) => candidate.period === "FY2022" && candidate.predicate === "revenues").every((candidate) => candidate.conflictGroupId)).toBe(true);
  });
});
