import { describe, expect, it } from "vitest";
import { groupIndependentSources, normalizeSourceUrl } from "./independence.js";
import type { SourceDocument } from "../domain/types.js";

const source = (overrides: Partial<SourceDocument>): SourceDocument => ({
  id: "doc_default",
  title: "External report",
  sourceClass: "external_signal",
  publisher: "Publisher",
  sourceUrl: "https://example.com/report",
  observedAt: "2026-08-30T00:00:00Z",
  originalPath: "sources/external/report.html",
  contentHash: "a".repeat(64),
  parseStatus: "pending",
  ...overrides
});

describe("source independence", () => {
  it("normalizes tracking parameters without erasing the source identity", () => {
    expect(normalizeSourceUrl("https://Example.com/report?utm_source=feed&id=1#section")).toBe(
      "https://example.com/report?id=1"
    );
  });

  it("groups articles that cite the same upstream source", () => {
    const groups = groupIndependentSources([
      source({ id: "doc_a", publisher: "Outlet A", upstreamSourceId: "upstream_1" }),
      source({ id: "doc_b", publisher: "Outlet B", upstreamSourceId: "upstream_1" })
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.sourceIds).toEqual(["doc_a", "doc_b"]);
  });

  it("keeps sources with unresolved lineage visibly unresolved", () => {
    const groups = groupIndependentSources([
      source({ id: "doc_a", sourceUrl: undefined, upstreamSourceId: undefined }),
      source({ id: "doc_b", sourceUrl: undefined, upstreamSourceId: undefined })
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.lineageResolved)).toBe(false);
  });

  it("does not treat different URLs from one publisher as independent without lineage evidence", () => {
    const groups = groupIndependentSources([
      source({ id: "doc_a", sourceUrl: "https://example.com/report-a" }),
      source({ id: "doc_b", sourceUrl: "https://example.com/report-b" })
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.sourceIds).toEqual(["doc_a", "doc_b"]);
    expect(groups[0]?.lineageResolved).toBe(false);
  });
});
