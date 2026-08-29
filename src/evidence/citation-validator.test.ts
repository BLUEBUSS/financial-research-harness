import { describe, expect, it } from "vitest";
import { validateClaimCitations } from "./citation-validator.js";
import type { Claim, EvidenceLink, SourceDocument } from "../domain/types.js";

const claim: Claim = {
  id: "claim_acme",
  title: "Demand remains durable",
  statement: "Demand is durable.",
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

const document: SourceDocument = {
  id: "doc_1",
  title: "Source",
  sourceClass: "primary",
  publisher: "Publisher",
  observedAt: "2026-08-30T00:00:00Z",
  originalPath: "sources/official/source.pdf",
  contentHash: "a".repeat(64),
  parseStatus: "parsed"
};

const link: EvidenceLink = {
  id: "evidence_1",
  claimId: "claim_acme",
  sourceDocumentId: "doc_1",
  stance: "supports",
  sourceLocator: "page:10",
  relevanceReason: "The document states the relevant fact.",
  freshness: "current"
};

describe("claim citation validator", () => {
  it("accepts a claim link when its document and locator resolve", () => {
    const result = validateClaimCitations({
      claim,
      evidenceLinks: [link],
      documents: [document],
      availableLocators: { doc_1: ["page:10"] }
    });

    expect(result.accepted).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("rejects an evidence link whose source locator cannot be resolved", () => {
    const result = validateClaimCitations({
      claim,
      evidenceLinks: [{ ...link, sourceLocator: "page:99" }],
      documents: [document],
      availableLocators: { doc_1: ["page:10"] }
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/locator|resolve/i);
  });

  it("rejects a link to an unknown source document", () => {
    const result = validateClaimCitations({
      claim,
      evidenceLinks: [{ ...link, sourceDocumentId: "doc_missing" }],
      documents: [document],
      availableLocators: {}
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/document|source/i);
  });
});
