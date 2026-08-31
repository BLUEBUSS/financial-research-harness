import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ExtractionProfileSchema, readExtractionProfile } from "./extraction-profile.js";

const profile = {
  kind: "financial-research-extraction-profile",
  version: 1,
  id: "profile_example",
  name: "Example company profile",
  maxExcerptChars: 600,
  rules: [
    {
      id: "rule_revenue",
      artifactKind: "xbrl_fact",
      entityIds: ["entity_example"],
      concepts: ["ex:Revenue"],
      labels: ["Revenue"],
      expectedUnits: ["USD"],
      allowedContextScopes: ["consolidated"],
      sourceDocumentIds: ["doc_example"],
      periodPolicy: "required",
      predicate: "revenue",
      riskTier: "high"
    },
    {
      id: "rule_demand",
      artifactKind: "text_block",
      entityIds: ["entity_example"],
      entityAliases: ["Example Company"],
      sections: ["Outlook"],
      keywords: ["demand", "capacity"],
      predicate: "demand_signal",
      riskTier: "medium",
      maxExcerptChars: 120
    }
  ]
};

describe("declarative extraction profile", () => {
  it("reads generic literal XBRL and narrative rules", async () => {
    const root = await mkdtemp(join(tmpdir(), "extraction-profile-"));
    const path = join(root, "profile.yaml");
    try {
      await writeFile(path, "kind: financial-research-extraction-profile\nversion: 1\nid: profile_example\nname: Example Profile\nrules:\n  - id: rule_demand\n    artifactKind: text_block\n    entityIds: [entity_example]\n    sections: [Outlook]\n    keywords: [demand]\n    predicate: demand_signal\n    riskTier: medium\n");
      const parsed = await readExtractionProfile(path);
      expect(parsed.rules).toHaveLength(1);
      expect(parsed.rules[0]).toMatchObject({ artifactKind: "text_block", keywords: ["demand"] });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects empty matches, unknown artifact kinds, regexes, and executable/path fields", () => {
    expect(() => ExtractionProfileSchema.parse(profile)).not.toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[1], keywords: [] }] })).toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[1], artifactKind: "unknown" }] })).toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[1], regex: "demand.*" }] })).toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[1], expression: "process.env.SECRET" }] })).toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[1], sourcePath: "../../secret" }] })).toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, maxExcerptChars: 601 })).toThrow();
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [profile.rules[0], { ...profile.rules[1], id: profile.rules[0].id }] })).toThrow(/unique/i);
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[0], entityIds: ["entity_a", "entity_b"] }, profile.rules[1]] })).toThrow(/one|entity/i);
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[0], periodPolicy: "exact" }, profile.rules[1]] })).toThrow(/expectedPeriods/i);
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[0], sourceDocumentIds: undefined }, profile.rules[1]] })).toThrow(/source/i);
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[1], entityIds: undefined }, profile.rules[0]] })).toThrow(/entity/i);
    expect(() => ExtractionProfileSchema.parse({ ...profile, rules: [{ ...profile.rules[0], allowedContextScopes: [] }, profile.rules[1]] })).toThrow(/context|scope/i);
  });

  it("loads the NVDA rules as data while keeping runtime profile handling generic", async () => {
    const parsed = await readExtractionProfile(resolve("fixtures/nvda/real/extraction-profile.yaml"));
    expect(parsed.rules).toHaveLength(6);
    expect(parsed.rules.map((rule) => rule.id)).toEqual(expect.arrayContaining(["rule_nvda_demand", "rule_nvda_supply", "rule_nvda_revenue", "rule_microsoft_ai_capex", "rule_tsmc_packaging"]));
    const revenue = parsed.rules.find((rule) => rule.id === "rule_nvda_revenue");
    expect(revenue).toMatchObject({ sourceDocumentIds: ["source_nvda_fy2024_10k", "source_nvda_fy2025_q1_10q", "source_nvda_fy2025_q2_10q"] });
  });
});
