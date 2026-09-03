import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CandidateDetail } from "../../lib/api";
import { candidateDetailFixture, HASH_B } from "../../test/fixtures";
import { EvidenceRail } from "./evidence-rail";

describe("EvidenceRail", () => {
  it("keeps verified source identity, parser context and the complete XBRL locator visible", () => {
    const candidate = candidateDetailFixture({
      provenance: {
        ...candidateDetailFixture().provenance,
        locator: {
          sourceHash: HASH_B,
          concept: "us-gaap:Revenue",
          contextId: "FY2025Q1",
          occurrence: 2,
          contextScope: "dimensional",
          dimensions: [{ kind: "explicit", dimension: "us-gaap:ProductAxis", member: "atlas:ComputeMember" }]
        }
      }
    });

    render(<EvidenceRail candidate={candidate} />);

    expect(screen.getByRole("complementary", { name: "证据轨 Evidence Rail" })).toHaveTextContent("Atlas Systems Form 10-Q");
    const link = screen.getByRole("link", { name: /查看一手来源/ });
    expect(link).toHaveAttribute("href", "https://example.com/filing");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("us-gaap:Revenue")).toBeInTheDocument();
    expect(screen.getByText("FY2025Q1")).toBeInTheDocument();
    expect(screen.getByText("dimensional")).toBeInTheDocument();
    expect(screen.getByText("us-gaap:ProductAxis").parentElement).toHaveTextContent("atlas:ComputeMember");
    expect(screen.getByText(HASH_B)).toBeInTheDocument();
    expect(screen.getAllByText("source_atlas_q1").length).toBeGreaterThan(0);
    expect(screen.getByText("artifact_revenue")).toBeInTheDocument();
    expect(screen.getByText("extracted/documents/source_atlas_q1/metadata.json")).toHaveClass("bounded-copy");
    expect(screen.getByText("Atlas Systems")).toHaveClass("bounded-copy");
    expect(screen.queryByText(/artifact body/i)).not.toBeInTheDocument();
  });

  it.each([
    ["table_cell", { sourceHash: HASH_B, table: "Income statement", row: "Revenue", column: "2025-Q1" }, ["Income statement", "Revenue", "2025-Q1"]],
    ["pdf_page_text", { sourceHash: HASH_B, pageNumber: 17 }, ["17"]],
    ["text_block", { sourceHash: HASH_B, section: "Risk factors", charStart: 12, charEnd: 48 }, ["Risk factors", "12–48"]]
  ] as const)("renders the complete %s locator", (artifactKind, locator, expected) => {
    const base = candidateDetailFixture();
    const candidate = { ...base, artifactKind, provenance: { ...base.provenance, locator } } as CandidateDetail;
    render(<EvidenceRail candidate={candidate} />);
    for (const value of expected) expect(screen.getAllByText(value).length).toBeGreaterThan(0);
  });

  it("does not turn a non-http source URL into an executable link", () => {
    const base = candidateDetailFixture();
    const candidate = { ...base, source: { ...base.source, sourceUrl: "javascript:alert(1)" } } as CandidateDetail;
    render(<EvidenceRail candidate={candidate} />);
    expect(screen.queryByRole("link", { name: /查看一手来源/ })).not.toBeInTheDocument();
    expect(screen.getByText("来源地址不可安全打开 Unsafe source URL")).toBeInTheDocument();
  });

  it.each(["http://example.com/filing", "https://user:password@example.com/filing"])("does not link unsafe source metadata: %s", (sourceUrl) => {
    const base = candidateDetailFixture();
    render(<EvidenceRail candidate={{ ...base, source: { ...base.source, sourceUrl } } as CandidateDetail} />);
    expect(screen.queryByRole("link", { name: /查看一手来源/ })).not.toBeInTheDocument();
    expect(screen.getByText("来源地址不可安全打开 Unsafe source URL")).toBeInTheDocument();
  });
});
