import { StrictMode } from "react";
import { createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app";
import { candidateDetailFixture, candidateFixture } from "./test/fixtures";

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
        currentHash: "a".repeat(64),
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
        currentHash: "b".repeat(64),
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

function baselinePayload(project = projectPayload()) {
  if (!project.project.acceptedBaselineId || !project.acceptedBaseline) return { state: "none", claimBindings: [] };
  return {
    state: "accepted",
    candidate: {
      id: project.project.acceptedBaselineId,
      candidateHash: "a".repeat(64),
      builtAt: "2026-08-30T08:00:00Z",
      counts: project.acceptedBaseline.counts,
      pointer: `.research/baseline-candidates/${project.project.acceptedBaselineId}.json`
    },
    accepted: {
      id: project.acceptedBaseline.id,
      acceptedAt: project.acceptedBaseline.acceptedAt,
      claimVersions: Object.fromEntries(project.claims.map((claim) => [claim.id, claim.version])),
      counts: project.acceptedBaseline.counts,
      pointer: project.acceptedBaseline.pointer
    },
    approval: {
      id: "initial_baseline_approval_1",
      reviewer: "project_owner",
      reason: "Primary sources verified.",
      approvedAt: project.acceptedBaseline.acceptedAt,
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    },
    claimBindings: project.claims.map((claim, index) => ({
      claimId: claim.id,
      candidateVersion: Math.max(1, claim.version - 1),
      candidateHash: String(index ? "d" : "c").repeat(64),
      acceptedVersion: claim.version,
      acceptedSnapshot: {
        title: claim.title,
        statement: claim.statement,
        status: claim.status,
        evidenceStrength: claim.evidenceStrength,
        version: claim.version,
        openQuestions: claim.openQuestions,
        invalidationConditions: claim.invalidationConditions,
        hash: claim.currentHash
      },
      currentVersion: claim.version,
      currentHash: claim.currentHash,
      currentStatus: claim.status,
      evidenceStrength: claim.evidenceStrength,
      pointer: claim.pointer
    }))
  };
}

function stubProject(payload: unknown = projectPayload()): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/baseline-candidate") return jsonResponse(baselinePayload(payload as ReturnType<typeof projectPayload>));
    if (url.startsWith("/api/candidates")) return jsonResponse({ items: [] });
    return jsonResponse(payload);
  }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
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
    expect(await screen.findByText("当前筛选没有候选 No candidates")).toBeInTheDocument();
    expect(screen.queryByText("候选清单将在下一阶段接入")).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main")));
    expect(document.querySelector(".route-announcement")).toHaveTextContent("候选审核 Review");
  });

  it("keeps selected candidate evidence in the global rail", async () => {
    const candidate = {
      id: "candidate_revenue",
      version: 1,
      status: "pending_review",
      candidateType: "structured",
      riskTier: "high",
      predicate: "Revenue",
      value: "26044000000",
      unit: "iso4217:USD",
      period: "2025-Q1",
      subjectEntityId: "entity_atlas",
      sourceClass: "primary",
      sourceDocumentId: "source_atlas_q1",
      parserVersion: "xbrl-v2",
      excerpt: "Bounded revenue excerpt.",
      expectedHash: "a".repeat(64),
      currentHash: "a".repeat(64),
      pointer: "candidates/state.json"
    };
    const detail = {
      ...candidate,
      artifactKind: "xbrl_fact",
      source: {
        id: "source_atlas_q1",
        title: "Atlas Form 10-Q",
        publisher: "Atlas Systems",
        sourceUrl: "https://example.com/filing",
        observedAt: "2026-05-20T00:00:00Z",
        parseStatus: "parsed",
        pointer: "extracted/documents/source_atlas_q1/metadata.json"
      },
      provenance: {
        artifactId: "artifact_revenue",
        sourceDocumentId: "source_atlas_q1",
        sourceHash: "b".repeat(64),
        sourceClass: "primary",
        parserName: "inline_xbrl",
        parserVersion: "xbrl-v2",
        locator: { sourceHash: "b".repeat(64), concept: "us-gaap:Revenue", contextId: "Q1", occurrence: 1, contextScope: "consolidated", dimensions: [] },
        sourcePointer: "extracted/documents/source_atlas_q1/metadata.json"
      }
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/project") return jsonResponse(projectPayload());
      if (url === "/api/candidates/candidate_revenue") return jsonResponse(detail);
      if (url.startsWith("/api/candidates?")) return jsonResponse({ items: [candidate] });
      return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
    }));
    render(<App />);
    await screen.findByText("Atlas Systems Research");
    fireEvent.click(screen.getByRole("link", { name: /候选审核/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Revenue/ }));
    expect(await within(screen.getByRole("complementary", { name: "证据轨 Evidence Rail" })).findByText("Atlas Form 10-Q")).toBeInTheDocument();
  });

  it("refreshes the App overview after a successful POST even when Review unmounts", async () => {
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = "c".repeat(64);
    document.head.append(meta);
    vi.stubGlobal("confirm", vi.fn(() => true));
    const pendingReview = deferred<Response>();
    let projectReads = 0;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/project") {
        projectReads += 1;
        return jsonResponse(projectPayload());
      }
      if (url.startsWith("/api/candidates?")) return jsonResponse({ items: [candidateFixture()] });
      if (url === "/api/candidates/candidate_revenue") return jsonResponse(candidateDetailFixture());
      if (url.endsWith("/review") && init?.method === "POST") return pendingReview.promise;
      return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
    }));
    render(<App />);
    await screen.findByText("Atlas Systems Research");
    fireEvent.click(screen.getByRole("link", { name: /候选审核/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Revenue/ }));
    await screen.findByRole("heading", { name: "Revenue" });
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Verified." } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    fireEvent.click(screen.getByRole("link", { name: /项目总览/ }));
    await screen.findByRole("heading", { name: "研究概览 Overview" });
    expect(window.location.hash).toBe("#overview");
    await act(async () => pendingReview.resolve(jsonResponse({
      id: "candidate_revenue",
      status: "accepted",
      version: 1,
      currentHash: "a".repeat(64),
      auditId: "review_1"
    })));
    await waitFor(() => expect(projectReads).toBeGreaterThanOrEqual(2));
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/unmounted|state update/i);
  });

  it("blocks internal route navigation while review input is unsaved unless confirmed", async () => {
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = "c".repeat(64);
    document.head.append(meta);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/project") return jsonResponse(projectPayload());
      if (url.startsWith("/api/candidates?")) return jsonResponse({ items: [candidateFixture()] });
      if (url === "/api/candidates/candidate_revenue") return jsonResponse(candidateDetailFixture());
      return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
    }));
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<App />);
    await screen.findByText("Atlas Systems Research");
    fireEvent.click(screen.getByRole("link", { name: /候选审核/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Revenue/ }));
    await screen.findByRole("heading", { name: "Revenue" });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Unsaved" } });
    fireEvent.click(screen.getByRole("link", { name: /项目总览/ }));
    expect(screen.getByRole("heading", { name: "候选审核 Review" })).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledTimes(1);
    vi.mocked(confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("link", { name: /项目总览/ }));
    expect(await screen.findByRole("heading", { name: "研究概览 Overview" })).toBeInTheDocument();
  });

  it("leaves modified, non-primary and non-self navigation clicks to the browser", async () => {
    stubProject();
    render(<App />);
    await screen.findByText("Atlas Systems Research");
    const reviewLink = screen.getByRole("link", { name: /候选审核/ });
    reviewLink.focus();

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
    expect(document.activeElement).toBe(reviewLink);
  });

  it("restores a valid section from the URL hash", async () => {
    window.location.hash = "#baseline";
    stubProject();

    render(<App />);

    expect(await screen.findByRole("heading", { name: "基线 Baseline" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /基线/ })).toHaveAttribute("aria-current", "page");
    expect(document.activeElement).not.toBe(screen.getByRole("main"));
  });

  it("loads the bounded Baseline route instead of projecting the overview summary", async () => {
    window.location.hash = "#baseline";
    const payload = projectPayload();
    const view = baselinePayload(payload);
    if (!view.approval) throw new Error("accepted Baseline fixture required");
    view.approval.reason = "Independent bounded Baseline record.";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/baseline-candidate" ? jsonResponse(view) : jsonResponse(payload)));

    render(<App />);

    expect(await screen.findByText("Independent bounded Baseline record.")).toBeInTheDocument();
    expect(screen.getByText("initial_baseline_approval_1")).toBeInTheDocument();
  });

  it("guards Baseline edits across link and direct hash navigation without writing form data to the URL", async () => {
    window.location.hash = "#baseline";
    const payload = projectPayload();
    const { acceptedBaseline: _accepted, ...pendingPayload } = payload;
    const { acceptedBaselineId: _acceptedId, ...pendingProject } = pendingPayload.project;
    const pending = { ...pendingPayload, project: pendingProject };
    pending.claims = pending.claims.map((claim) => ({ ...claim, status: "draft", version: 1 }));
    const candidate = {
      state: "candidate",
      approvable: true,
      candidate: { id: "candidate_project_atlas", candidateHash: "c".repeat(64), builtAt: "2026-09-01T02:00:00Z", counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 }, pointer: ".research/baseline-candidates/candidate_project_atlas.json" },
      claimBindings: pending.claims.map((claim) => ({ claimId: claim.id, candidateVersion: 1, candidateHash: claim.currentHash, candidateCurrent: true, currentVersion: 1, currentHash: claim.currentHash, currentStatus: "draft", evidenceStrength: claim.evidenceStrength, pointer: claim.pointer }))
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/baseline-candidate" ? jsonResponse(candidate) : jsonResponse(pending)));
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<App />);
    await screen.findByText("candidate_project_atlas");
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Sensitive local reason" } });
    expect(window.location.href).not.toContain("Sensitive");

    fireEvent.click(screen.getByRole("link", { name: /项目总览/ }));
    expect(screen.getByRole("heading", { name: "基线 Baseline" })).toBeInTheDocument();
    window.location.hash = "#overview";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(window.location.hash).toBe("#baseline"));
    expect(confirm).toHaveBeenCalledTimes(2);

    vi.mocked(confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("link", { name: /项目总览/ }));
    expect(await screen.findByRole("heading", { name: "研究概览 Overview" })).toBeInTheDocument();
  });

  it("uses accepted styling only when an accepted Baseline exists", async () => {
    stubProject();
    const acceptedView = render(<App />);
    expect(await screen.findByText("baseline_atlas_001")).toHaveClass("is-accepted");
    fireEvent.click(screen.getByRole("link", { name: /基线/ }));
    expect(await screen.findByText("已接纳 Accepted")).toHaveClass("seal-accepted");
    acceptedView.unmount();

    const payload = projectPayload();
    const { acceptedBaseline: _acceptedBaseline, ...withoutBaseline } = payload;
    const { acceptedBaselineId: _acceptedBaselineId, ...project } = withoutBaseline.project;
    stubProject({ ...withoutBaseline, project });
    render(<App />);
    expect(await screen.findByText("未建立 None")).toHaveClass("is-empty");
    fireEvent.click(screen.getByRole("link", { name: /基线/ }));
    expect(await screen.findByText("NONE")).toHaveClass("seal-empty");
  });

  it("ignores a late response from an aborted StrictMode request", async () => {
    const staleRequest = deferred<Response>();
    const currentRequest = deferred<Response>();
    const stalePayload = projectPayload();
    stalePayload.project.name = "Stale Research Project";
    const currentPayload = projectPayload();
    currentPayload.project.name = "Current Research Project";
    const fetcher = vi.fn()
      .mockImplementationOnce(() => staleRequest.promise)
      .mockImplementationOnce(() => currentRequest.promise);
    vi.stubGlobal("fetch", fetcher);

    render(<StrictMode><App /></StrictMode>);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await act(async () => currentRequest.resolve(jsonResponse(currentPayload)));
    expect(await screen.findByText("Current Research Project")).toBeInTheDocument();

    await act(async () => staleRequest.resolve(jsonResponse(stalePayload)));
    expect(screen.queryByText("Stale Research Project")).not.toBeInTheDocument();
    expect(screen.getByText("Current Research Project")).toBeInTheDocument();
  });

  it("marks bounded long-form dynamic copy for safe wrapping", async () => {
    const payload = projectPayload();
    const longAction = "A".repeat(2_000);
    const longClaimTitle = "B".repeat(2_000);
    payload.dogfood.baseline.nextRequiredAction = longAction;
    payload.claims[0]!.title = longClaimTitle;
    stubProject(payload);

    render(<App />);

    expect(await screen.findByText(longAction)).toHaveClass("bounded-copy");
    expect(screen.getByText(longClaimTitle).closest("div")).toHaveClass("bounded-copy");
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
