import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BaselineSchema,
  ChangeClassificationSchema,
  ClaimSchema,
  EntitySchema,
  FactSchema,
  InstrumentIdentitySchema,
  SourceDocumentSchema,
  UpdateProposalSchema
} from "./schemas.js";

describe("research domain schemas", () => {
  it("preserves a complete instrument identity", () => {
    const identity = InstrumentIdentitySchema.parse({
      assetClass: "equity",
      symbol: "ACME",
      venue: "EXAMPLE",
      currency: "USD",
      stableId: "isin:EXAMPLE123"
    });

    expect(identity).toEqual({
      assetClass: "equity",
      symbol: "ACME",
      venue: "EXAMPLE",
      currency: "USD",
      stableId: "isin:EXAMPLE123"
    });
  });

  it("rejects a fact without a source locator", () => {
    expect(() =>
      FactSchema.parse({
        id: "fact_1",
        subjectEntityId: "entity_company",
        predicate: "revenue",
        value: 1,
        sourceDocumentId: "doc_1",
        extractionStatus: "extracted"
      })
    ).toThrow();
  });

  it("allows a claim without counter-evidence while keeping trust signals separate", () => {
    const claim = ClaimSchema.parse({
      id: "claim_1",
      title: "Demand remains durable",
      statement: "The company has durable demand.",
      status: "active",
      evidenceStrength: "moderate",
      userConviction: "high",
      convictionReason: "Confirmed by the user after review.",
      evidenceLinks: ["evidence_1"],
      risks: [],
      catalysts: [],
      invalidationConditions: [],
      openQuestions: [],
      version: 1,
      updatedAt: "2026-08-29T00:00:00Z"
    });

    expect(claim.counterEvidence).toBeUndefined();
    expect(claim.evidenceStrength).toBe("moderate");
    expect(claim.userConviction).toBe("high");
  });

  it("parses every approved change classification", () => {
    const classifications = [
      "strengthen",
      "weaken",
      "invalidate",
      "no_material_impact",
      "uncertain",
      "new_claim",
      "gap_closed"
    ] as const;

    for (const classification of classifications) {
      expect(ChangeClassificationSchema.parse(classification)).toBe(classification);
    }
  });

  it("rejects unsafe source paths and preserves accepted baseline identity", () => {
    expect(() =>
      SourceDocumentSchema.parse({
        id: "doc_1",
        title: "Source",
        sourceClass: "primary",
        publisher: "Publisher",
        observedAt: "2026-08-29T00:00:00Z",
        originalPath: "../outside.pdf",
        contentHash: "a".repeat(64),
        parseStatus: "pending"
      })
    ).toThrow();

    expect(
      BaselineSchema.parse({
        id: "baseline_1",
        projectId: "project_1",
        acceptedAt: "2026-08-29T00:00:00Z",
        claimVersions: { claim_1: 2 },
        factIds: ["fact_1"],
        relationshipIds: [],
        watchpointIds: []
      }).claimVersions
    ).toEqual({ claim_1: 2 });
  });

  it("keeps the runtime domain generic rather than encoding a reference company", () => {
    const domainDir = join(import.meta.dirname, ".");
    const runtimeFiles = readdirSync(domainDir).filter((file) => !file.endsWith(".test.ts"));
    const runtimeText = runtimeFiles
      .map((file) => readFileSync(join(domainDir, file), "utf8"))
      .join("\n");

    expect(runtimeText).not.toMatch(/NVDA|NVIDIA|NASDAQ/i);
  });

  it("rejects unsupported non-Claim proposal targets in v0.1", () => {
    expect(() =>
      UpdateProposalSchema.parse({
        id: "proposal_1",
        changeId: "change_1",
        targetObjectType: "relationship",
        targetObjectId: "relationship_1",
        before: {},
        after: {},
        rationale: "Unsupported target.",
        evidenceLinks: [],
        status: "pending"
      })
    ).toThrow();
  });
});
