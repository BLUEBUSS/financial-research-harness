import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { candidateDetailFixture } from "../../test/fixtures";
import { CandidateDetailPanel } from "./candidate-detail";

describe("CandidateDetailPanel", () => {
  it("shows exact candidate semantics and only the bounded excerpt", () => {
    const candidate = candidateDetailFixture({ excerpt: "Official filing excerpt." });
    render(<CandidateDetailPanel candidate={candidate} />);

    expect(screen.getByRole("heading", { name: "Revenue" })).toBeInTheDocument();
    expect(screen.getByText("26044000000")).toHaveClass("tabular-value");
    expect(screen.getByText("iso4217:USD")).toBeInTheDocument();
    expect(screen.getByText("2025-Q1")).toHaveClass("bounded-copy");
    expect(screen.getByText("Official filing excerpt.")).toBeInTheDocument();
    expect(screen.getByText("primary")).toBeInTheDocument();
  });
});
