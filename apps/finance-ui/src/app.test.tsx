import { createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app";

function projectPayload() {
  return {
    project: {
      id: "project_atlas",
      name: "Atlas Systems Research",
      status: "active",
      acceptedBaselineId: "baseline_atlas_001",
      primaryEntity: {
        id: "entity_atlas",
        name: "Atlas Systems",
        type: "company",
        pointer: "research/entities/entity_atlas.md"
      }
    },
    acceptedBaseline: {
      id: "baseline_atlas_001",
      acceptedAt: "2026-08-30T09:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: "research/baselines/baseline_atlas_001.json"
    },
    claims: [
      {
        id: "claim_demand",
        title: "Demand remains durable",
        statement: "Infrastructure investment supports demand.",
        status: "active",
        evidenceStrength: "insufficient",
        version: 2,
        openQuestions: [],
        invalidationConditions: [],
        pointer: "research/claims/claim_demand.md"
      },
      {
        id: "claim_supply",
        title: "Supply remains constrained",
        statement: "Packaging capacity controls conversion.",
        status: "active",
        evidenceStrength: "insufficient",
        version: 2,
        openQuestions: [],
        invalidationConditions: [],
        pointer: "research/claims/claim_supply.md"
      }
    ],
    candidateLifecycle: {
      total: 10,
      pending: 0,
      accepted: 10,
      modified: 0,
      rejected: 0,
      deferred: 0,
      promoted: 10
    },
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
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function stubProject(payload: unknown = projectPayload()): void {
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(payload)));
}

afterEach(() => {
  document.head.querySelector('meta[name="research-session"]')?.remove();
});

describe("analyst ledger shell", () => {
  it("shows a bounded loading state before the project model arrives", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));

    render(<App />);

    expect(screen.getByRole("status")).toHaveTextContent("正在核对研究账本");
    expect(screen.getByRole("status")).toHaveTextContent("Connecting");
  });

  it("renders company-generic identity, accepted Baseline status, live counts and bilingual navigation", async () => {
    stubProject();

    render(<App />);

    expect(await screen.findByText("Atlas Systems Research")).toBeInTheDocument();
    expect(screen.getByText("project_atlas")).toBeInTheDocument();
    expect(screen.getByText("Atlas Systems")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("本地已连接");
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
    expect(screen.getByText("baseline_atlas_001")).toBeInTheDocument();
    expect(screen.getByText("Run the update window.")).toBeInTheDocument();
    expect(screen.getByLabelText("候选 Candidates: 10")).toBeInTheDocument();
    expect(screen.getByLabelText("论点 Claims: 2")).toBeInTheDocument();

    const navigation = screen.getByRole("navigation", { name: "研究区 Research sections" });
    expect(navigation).toHaveTextContent("项目总览");
    expect(navigation).toHaveTextContent("Overview");
    expect(navigation).toHaveTextContent("候选审核");
    expect(navigation).toHaveTextContent("Review");
    expect(navigation).toHaveTextContent("基线");
    expect(navigation).toHaveTextContent("Baseline");
    expect(screen.getByRole("complementary", { name: "证据轨 Evidence Rail" })).toHaveTextContent("当前未选中证据");
  });

  it("uses hash navigation and exposes the active section to assistive technology", async () => {
    stubProject();
    render(<App />);
    await screen.findByText("Atlas Systems Research");

    const reviewLink = screen.getByRole("link", { name: /候选审核/ });
    fireEvent.click(reviewLink);

    expect(window.location.hash).toBe("#review");
    expect(reviewLink).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "候选审核 Review" })).toBeInTheDocument();
    expect(screen.getByText("候选清单将在下一阶段接入")).toBeInTheDocument();
    expect(screen.queryByText("候选清单接口已连接")).not.toBeInTheDocument();
  });

  it("leaves modified, non-primary and non-self navigation clicks to the browser", async () => {
    stubProject();
    render(<App />);
    await screen.findByText("Atlas Systems Research");
    const reviewLink = screen.getByRole("link", { name: /候选审核/ });

    const dispatchWithoutFollowingLink = (init: MouseEventInit) => {
      const event = createEvent.click(reviewLink, { bubbles: true, cancelable: true, ...init });
      let preventedByNavigationHandler: boolean | undefined;
      document.addEventListener("click", (nativeEvent) => {
        preventedByNavigationHandler = nativeEvent.defaultPrevented;
        nativeEvent.preventDefault();
      }, { once: true });
      fireEvent(reviewLink, event);
      return preventedByNavigationHandler;
    };

    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(dispatchWithoutFollowingLink(init)).toBe(false);
    }

    reviewLink.setAttribute("target", "_blank");
    expect(dispatchWithoutFollowingLink({ button: 0 })).toBe(false);
  });

  it("restores a valid section from the URL hash", async () => {
    window.location.hash = "#baseline";
    stubProject();

    render(<App />);

    expect(await screen.findByRole("heading", { name: "基线 Baseline" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /基线/ })).toHaveAttribute("aria-current", "page");
  });

  it("distinguishes disconnected, recovery-required and invalid-response failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const disconnected = render(<App />);
    expect(await screen.findByRole("heading", { name: "连接中断 Disconnected" })).toBeInTheDocument();
    disconnected.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      error: {
        code: "RECOVERY_REQUIRED",
        message: "Stored research state requires recovery.",
        action: "recover",
        pointer: ".research/transactions/pending.json"
      }
    }, 503)));
    const recovery = render(<App />);
    expect(await screen.findByRole("heading", { name: "需要恢复 Recovery required" })).toBeInTheDocument();
    expect(screen.getByText(".research/transactions/pending.json")).toBeInTheDocument();
    recovery.unmount();

    stubProject({ ...projectPayload(), unboundedBody: "unexpected" });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "数据不可用 Data unavailable" })).toBeInTheDocument();
  });

  it("retries a disconnected read without ever implying that a mutation succeeded", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse(projectPayload()));
    vi.stubGlobal("fetch", fetcher);
    render(<App />);
    await screen.findByRole("heading", { name: "连接中断 Disconnected" });

    fireEvent.click(screen.getByRole("button", { name: "重新连接 Retry" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("本地已连接"));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/成功写入|Mutation succeeded/i)).not.toBeInTheDocument();
  });
});
