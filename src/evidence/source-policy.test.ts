import { describe, expect, it } from "vitest";
import { assessSourcePolicy } from "./source-policy.js";
import type { SourceDocument } from "../domain/types.js";

const source = (overrides: Partial<SourceDocument> & { stance?: "supports" | "opposes" }): SourceDocument & {
  stance?: "supports" | "opposes";
} => ({
  id: "doc_default",
  title: "Report",
  sourceClass: "external_signal",
  publisher: "Publisher",
  sourceUrl: "https://example.com/report",
  observedAt: "2026-08-30T00:00:00Z",
  originalPath: "sources/external/report.html",
  contentHash: "a".repeat(64),
  parseStatus: "pending",
  ...overrides
});

describe("source policy", () => {
  it("accepts an official document as primary evidence", () => {
    const result = assessSourcePolicy({
      documents: [source({ id: "doc_filing", sourceClass: "primary", publisher: "Company" })]
    });

    expect(result.classification).toBe("primary");
    expect(result.independentSourceCount).toBe(1);
  });

  it("does not promote same-upstream articles to two independent sources", () => {
    const result = assessSourcePolicy({
      documents: [
        source({ id: "doc_a", publisher: "Outlet A", upstreamSourceId: "upstream_1" }),
        source({ id: "doc_b", publisher: "Outlet B", upstreamSourceId: "upstream_1" })
      ]
    });

    expect(result.classification).toBe("external_signal");
    expect(result.independentSourceCount).toBe(1);
    expect(result.explanation).toMatch(/upstream/i);
  });

  it("promotes two resolved independent external sources but preserves the label", () => {
    const result = assessSourcePolicy({
      documents: [
        source({ id: "doc_a", publisher: "Outlet A", upstreamSourceId: "upstream_a" }),
        source({ id: "doc_b", publisher: "Outlet B", upstreamSourceId: "upstream_b" })
      ]
    });

    expect(result.classification).toBe("verified_external");
    expect(result.independentSourceCount).toBe(2);
    expect(result.label).toBe("external verification");
  });

  it("keeps unresolved external lineage at signal level", () => {
    const result = assessSourcePolicy({
      documents: [
        source({ id: "doc_a", sourceUrl: undefined }),
        source({ id: "doc_b", sourceUrl: undefined })
      ]
    });

    expect(result.classification).toBe("external_signal");
    expect(result.independentSourceCount).toBe(0);
  });

  it("does not upgrade two URLs from the same publisher without explicit lineage", () => {
    const result = assessSourcePolicy({
      documents: [
        source({ id: "doc_a", sourceUrl: "https://example.com/report-a", publisher: "Same Publisher" }),
        source({ id: "doc_b", sourceUrl: "https://example.com/report-b", publisher: "Same Publisher" })
      ]
    });

    expect(result.classification).toBe("external_signal");
    expect(result.independentSourceCount).toBe(0);
  });

  it("marks conflicting high-quality sources as conflicted", () => {
    const result = assessSourcePolicy({
      documents: [
        source({ id: "doc_a", sourceClass: "primary", publisher: "Company", stance: "supports" }),
        source({ id: "doc_b", sourceClass: "primary", publisher: "Company", stance: "opposes", title: "Correction" })
      ]
    });

    expect(result.classification).toBe("conflicted");
    expect(result.explanation).toMatch(/conflict/i);
  });
});
