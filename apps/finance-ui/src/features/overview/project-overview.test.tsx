import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { projectFixture } from "../../test/fixtures";
import { ProjectOverviewPanel } from "./project-overview";

describe("ProjectOverviewPanel", () => {
  it("renders the real project counts, Claims and next action without inventing evidence strength", () => {
    const project = projectFixture({
      dogfood: {
        baseline: {
          stage: "baseline_complete",
          sourceCoverage: { selected: 2 },
          parserCoverage: { html: 2, xbrl: 2, pdf: 0, artifacts: 4 },
          parserVersions: { html: "html-v1", xbrl: "xbrl-v2", pdf: "pdf-v1" },
          warningCount: 0,
          diagnosticCount: 0,
          diagnosticCounts: {},
          nextRequiredAction: "Run the update window.",
          diagnosticsPointer: ".research/dogfood/diagnostics/baseline.json"
        }
      }
    });

    render(<ProjectOverviewPanel project={project} />);

    expect(screen.getByRole("heading", { name: "研究概览 Overview" })).toBeInTheDocument();
    expect(screen.getByLabelText("候选 Candidates: 2")).toBeInTheDocument();
    expect(screen.getByText("Run the update window.")).toBeInTheDocument();
    expect(screen.getByText("Demand remains durable").parentElement).toHaveTextContent("insufficient");
  });
});
