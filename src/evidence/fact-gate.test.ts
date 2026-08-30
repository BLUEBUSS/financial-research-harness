import { describe, expect, it } from "vitest";
import { validateFact } from "./fact-gate.js";
import type { SourceDocument } from "../domain/types.js";

const source = (sourceClass: SourceDocument["sourceClass"]): SourceDocument => ({
  id: "doc_1",
  title: "Source",
  sourceClass,
  publisher: "Publisher",
  observedAt: "2026-08-30T00:00:00Z",
  originalPath: "sources/external/source.html",
  contentHash: "a".repeat(64),
  parseStatus: "parsed"
});

const validFact = {
  id: "fact_1",
  subjectEntityId: "entity_acme",
  predicate: "revenue",
  value: 100,
  unit: "USD",
  period: "2026-Q2",
  asOf: "2026-06-30T00:00:00Z",
  sourceDocumentId: "doc_1",
  sourceLocator: "page:10",
  extractionStatus: "extracted" as const
};

describe("fact quality gate", () => {
  it("rejects a fact without a source locator without throwing", () => {
    const result = validateFact({
      fact: { ...validFact, sourceLocator: "" },
      sourceDocument: source("primary")
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/source locator/i);
  });

  it("rejects numerical facts with ambiguous period or unit", () => {
    const result = validateFact({
      fact: { ...validFact, period: undefined, unit: undefined },
      sourceDocument: source("primary")
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/period|unit/i);
  });

  it("treats canonical decimal strings as numerical facts", () => {
    const result = validateFact({
      fact: { ...validFact, value: "123", period: undefined, unit: undefined },
      sourceDocument: source("primary")
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/period|unit/i);
  });

  it("rejects stale facts when they are presented as current", () => {
    const result = validateFact({
      fact: { ...validFact, asOf: "2024-06-30T00:00:00Z" },
      sourceDocument: source("primary"),
      presentedAsCurrent: true,
      currentAsOf: "2026-08-30T00:00:00Z"
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/stale|current/i);
  });

  it("rejects a fact whose subject identity does not match the requested entity", () => {
    const result = validateFact({
      fact: validFact,
      sourceDocument: source("primary"),
      expectedSubjectEntityId: "entity_other"
    });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/subject|identity/i);
  });

  it("does not let an external signal become a verified fact", () => {
    const result = validateFact({ fact: validFact, sourceDocument: source("external_signal") });

    expect(result.accepted).toBe(false);
    expect(result.errors.join(" ")).toMatch(/external signal|verified/i);
  });
});
