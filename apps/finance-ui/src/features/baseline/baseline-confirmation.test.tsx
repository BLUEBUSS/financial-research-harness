import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaselineConfirmation } from "./baseline-confirmation";
import { ResearchApiError, type BaselineCandidateView } from "../../lib/api";
import { HASH_A, HASH_B, projectFixture } from "../../test/fixtures";

const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);
const HASH_E = "e".repeat(64);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

function candidateView() {
  return {
    state: "candidate" as const,
    approvable: true,
    candidate: {
      id: "candidate_project_atlas",
      candidateHash: HASH_C,
      builtAt: "2026-09-01T02:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baseline-candidates/candidate_project_atlas.json"
    },
    claimBindings: [
      {
        claimId: "claim_demand", candidateVersion: 1, candidateHash: HASH_A, candidateCurrent: true, currentVersion: 1, currentHash: HASH_A,
        currentStatus: "draft" as const, evidenceStrength: "insufficient" as const,
        pointer: "research/claims/claim_demand.md"
      },
      {
        claimId: "claim_supply", candidateVersion: 1, candidateHash: HASH_B, candidateCurrent: true, currentVersion: 1, currentHash: HASH_B,
        currentStatus: "draft" as const, evidenceStrength: "insufficient" as const,
        pointer: "research/claims/claim_supply.md"
      }
    ]
  };
}

function project() {
  return projectFixture({
    project: {
      id: "project_atlas", name: "Atlas Systems Research", status: "active",
      primaryEntity: { id: "entity_atlas", name: "Atlas Systems", type: "company", pointer: "research/entities/entity_atlas.md" }
    },
    acceptedBaseline: undefined,
    claims: [
      {
        id: "claim_demand", title: "Demand remains durable", statement: "Infrastructure investment supports demand.",
        status: "draft", evidenceStrength: "insufficient", version: 1,
        currentHash: HASH_A,
        openQuestions: ["How durable is customer concentration?"], invalidationConditions: ["Material demand contraction"],
        pointer: "research/claims/claim_demand.md"
      },
      {
        id: "claim_supply", title: "Supply remains constrained", statement: "Packaging capacity controls conversion.",
        status: "draft", evidenceStrength: "insufficient", version: 1,
        currentHash: HASH_B,
        openQuestions: [], invalidationConditions: ["Packaging capacity expands faster than demand"],
        pointer: "research/claims/claim_supply.md"
      }
    ]
  });
}

function acceptedView() {
  const { approvable: _approvable, ...candidate } = candidateView();
  return {
    ...candidate,
    state: "accepted" as const,
    accepted: {
      id: candidate.candidate.id,
      acceptedAt: "2026-09-01T03:00:00Z",
      claimVersions: { claim_demand: 2, claim_supply: 2 },
      counts: candidate.candidate.counts,
      pointer: ".research/baselines/candidate_project_atlas.json"
    },
    approval: {
      id: "initial_baseline_approval_1",
      reviewer: "project_owner",
      reason: "Primary filings and locators verified.",
      approvedAt: "2026-09-01T03:00:00Z",
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    },
    claimBindings: candidate.claimBindings.map(({ candidateCurrent: _candidateCurrent, ...binding }, index) => ({
      ...binding,
      acceptedVersion: 2,
      acceptedSnapshot: {
        title: index === 0 ? "Demand remains durable" : "Supply remains constrained",
        statement: index === 0 ? "Infrastructure investment supports demand." : "Packaging capacity controls conversion.",
        status: "active" as const,
        evidenceStrength: "insufficient" as const,
        version: 2,
        openQuestions: index === 0 ? ["How durable is customer concentration?"] : [],
        invalidationConditions: index === 0 ? ["Material demand contraction"] : ["Packaging capacity expands faster than demand"],
        hash: index === 0 ? HASH_D : HASH_E
      },
      currentVersion: 2,
      currentHash: index === 0 ? HASH_D : HASH_E,
      currentStatus: "active" as const
    }))
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function addSession(): string {
  const token = "d".repeat(64);
  const meta = document.createElement("meta");
  meta.name = "research-session";
  meta.content = token;
  document.head.append(meta);
  return token;
}

const noProjectRefresh = async () => project();

afterEach(() => {
  document.head.querySelector('meta[name="research-session"]')?.remove();
  window.location.hash = "";
});

describe("Baseline confirmation", () => {
  it("renders loading, none, candidate, and accepted as distinct ledger states", async () => {
    const pending = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => pending.promise));
    const loading = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在核对 Baseline");
    await act(async () => pending.resolve(jsonResponse({ state: "none", claimBindings: [] })));
    expect(await screen.findByText("尚无 Baseline candidate")).toBeInTheDocument();
    expect(screen.queryByText("ACCEPTED")).not.toBeInTheDocument();
    loading.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    const candidate = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByText("candidate_project_atlas")).toBeInTheDocument();
    expect(screen.getByText(HASH_C)).toBeInTheDocument();
    expect(screen.getByLabelText("Facts: 10")).toBeInTheDocument();
    candidate.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(acceptedView())));
    const acceptedProject = project();
    acceptedProject.project.acceptedBaselineId = "candidate_project_atlas";
    acceptedProject.claims = acceptedProject.claims.map((claim, index) => ({ ...claim, status: "active", version: 2, currentHash: index === 0 ? HASH_D : HASH_E }));
    const acceptedRecord = acceptedView().accepted;
    acceptedProject.acceptedBaseline = {
      id: acceptedRecord.id, acceptedAt: acceptedRecord.acceptedAt, counts: acceptedRecord.counts, pointer: acceptedRecord.pointer
    };
    render(<BaselineConfirmation project={acceptedProject} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByText("已接纳 Accepted")).toBeInTheDocument();
    expect(screen.getByText("Primary filings and locators verified.")).toBeInTheDocument();
    expect(screen.getByText("initial_baseline_approval_1")).toBeInTheDocument();
    expect(screen.getAllByText("insufficient").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /确认并激活/ })).not.toBeInTheDocument();
  });

  it("joins every Claim binding to the exact overview Claim and fails closed on orphan or mismatch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    const valid = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    const demand = await screen.findByRole("group", { name: /Demand remains durable/ });
    expect(demand).toHaveTextContent("Infrastructure investment supports demand.");
    expect(demand).toHaveTextContent("draft");
    expect(demand).toHaveTextContent("insufficient");
    expect(demand).toHaveTextContent(HASH_A);
    expect(demand).toHaveTextContent("How durable is customer concentration?");
    expect(demand).toHaveTextContent("Material demand contraction");
    valid.unmount();

    const orphan = candidateView();
    orphan.claimBindings[0]!.claimId = "claim_orphan";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(orphan)));
    const orphanView = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
    expect(screen.queryByRole("button", { name: /确认并激活/ })).not.toBeInTheDocument();
    orphanView.unmount();

    const extraClaimProject = project();
    extraClaimProject.claims.push({
      id: "claim_not_in_candidate", title: "Unbound Claim", statement: "Must not be silently omitted.",
      status: "draft", evidenceStrength: "insufficient", version: 1,
      currentHash: "e".repeat(64),
      openQuestions: [], invalidationConditions: [], pointer: "research/claims/claim_not_in_candidate.md"
    });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    render(<BaselineConfirmation project={extraClaimProject} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
  });

  it("fails closed when the overview Claim hash differs despite matching visible fields", async () => {
    const mismatched = project();
    mismatched.claims[0]!.currentHash = "f".repeat(64);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));

    render(<BaselineConfirmation project={mismatched} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
    expect(screen.queryByRole("button", { name: "确认并激活 Approve baseline" })).not.toBeInTheDocument();
  });

  it("fails closed when an accepted Baseline disagrees with the overview identity or pointer", async () => {
    const acceptedProject = project();
    acceptedProject.project.acceptedBaselineId = "candidate_project_atlas";
    acceptedProject.claims = acceptedProject.claims.map((claim, index) => ({ ...claim, status: "active", version: 2, currentHash: index === 0 ? HASH_D : HASH_E }));
    acceptedProject.acceptedBaseline = {
      id: "candidate_project_atlas", acceptedAt: "2026-09-01T03:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baselines/wrong.json"
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(acceptedView())));
    const wrongPointer = render(<BaselineConfirmation project={acceptedProject} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
    wrongPointer.unmount();

    acceptedProject.acceptedBaseline = undefined;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(acceptedView())));
    render(<BaselineConfirmation project={acceptedProject} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
  });

  it("renders the accepted historical snapshot separately from current Claim divergence", async () => {
    const currentProject = project();
    currentProject.project.acceptedBaselineId = "candidate_project_atlas";
    currentProject.acceptedBaseline = {
      id: "candidate_project_atlas", acceptedAt: "2026-09-01T03:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baselines/candidate_project_atlas.json"
    };
    currentProject.claims = currentProject.claims.map((claim, index) => index === 0 ? {
      ...claim,
      title: `Current challenged demand ${"T".repeat(300)}`,
      statement: `Current statement ${"S".repeat(500)}`,
      status: "challenged",
      evidenceStrength: "strong",
      version: 3,
      currentHash: "f".repeat(64),
      openQuestions: [`Current question ${"Q".repeat(300)}`],
      invalidationConditions: [`Current invalidation ${"I".repeat(300)}`]
    } : { ...claim, status: "active", version: 2, currentHash: HASH_E });
    const view = structuredClone(acceptedView()) as BaselineCandidateView;
    if (view.state !== "accepted") throw new Error("accepted view required");
    view.claimBindings[0] = {
      ...view.claimBindings[0]!, currentVersion: 3, currentHash: "f".repeat(64), currentStatus: "challenged", evidenceStrength: "strong"
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(view)));

    render(<BaselineConfirmation project={currentProject} sessionAvailable onProjectRefresh={async () => currentProject} onDirtyChange={() => undefined} />);

    const acceptedClaim = await screen.findByRole("group", { name: /Demand remains durable Claim/ });
    expect(acceptedClaim).toHaveTextContent("Infrastructure investment supports demand.");
    expect(acceptedClaim).toHaveTextContent("active");
    expect(acceptedClaim).toHaveTextContent("insufficient");
    expect(acceptedClaim).not.toHaveTextContent("Current challenged demand");
    const divergence = screen.getByRole("region", { name: "当前状态变化 Current divergence" });
    expect(divergence).toHaveTextContent("Current challenged demand");
    expect(divergence).toHaveTextContent("Current statement");
    expect(divergence).toHaveTextContent("challenged");
    expect(divergence).toHaveTextContent("strong");
    expect(within(divergence).getByText(/Current challenged demand/)).toHaveClass("bounded-copy");
    expect(within(divergence).getByText(/Current statement/)).toHaveClass("bounded-copy");
  });

  it("blocks a stale pending candidate and directs the analyst back to the Agent", async () => {
    const currentProject = project();
    currentProject.claims[0] = { ...currentProject.claims[0]!, currentHash: "f".repeat(64) };
    const stale = candidateView();
    stale.approvable = false;
    stale.claimBindings[0] = { ...stale.claimBindings[0]!, currentHash: "f".repeat(64), candidateCurrent: false };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(stale)));

    render(<BaselineConfirmation project={currentProject} sessionAvailable onProjectRefresh={async () => currentProject} onDirtyChange={() => undefined} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline candidate 已过期");
    expect(screen.getByRole("alert")).toHaveTextContent("claim_demand");
    expect(screen.getByRole("alert")).toHaveTextContent("返回 Agent 重新构建 Baseline candidate");
    expect(screen.queryByRole("button", { name: "确认并激活 Approve baseline" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("requires every Claim, explicit evidence acknowledgement, reviewer, and reason before approval", async () => {
    addSession();
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    const submit = await screen.findByRole("button", { name: "确认并激活 Approve baseline" });
    fireEvent.click(submit);
    expect(screen.getByText("请确认全部 Claims")).toBeInTheDocument();
    const claimGroup = screen.getByRole("group", { name: "逐条确认 Claims" });
    expect(claimGroup).toHaveAttribute("aria-describedby", expect.stringContaining("baseline-claims-error"));
    const firstClaim = screen.getByLabelText("确认 Claim claim_demand");
    expect(firstClaim).toHaveFocus();
    expect(firstClaim).toHaveAttribute("aria-describedby", expect.stringContaining("baseline-claims-error"));
    expect(document.getElementById("baseline-claims-error")).toHaveTextContent("请确认全部 Claims");
    fireEvent.click(screen.getByLabelText("确认 Claim claim_demand"));
    fireEvent.click(screen.getByLabelText("确认 Claim claim_supply"));
    fireEvent.click(submit);
    expect(screen.getByText("必须确认证据强度不会自动提高")).toBeInTheDocument();
    const acknowledgement = screen.getByLabelText(/我理解激活工作假设不等于提高证据强度/);
    expect(acknowledgement).toHaveFocus();
    expect(acknowledgement).toHaveAttribute("aria-describedby", "baseline-acknowledgement-description baseline-acknowledgement-error");
    fireEvent.click(acknowledgement);
    fireEvent.click(submit);
    expect(screen.getByText("审核人必填且不得超过 128 字符")).toBeInTheDocument();
    const reviewer = screen.getByLabelText("审核人 Reviewer");
    expect(reviewer).toHaveFocus();
    expect(reviewer).toHaveAttribute("aria-describedby", "baseline-reviewer-description baseline-reviewer-error");
    expect(reviewer).toHaveAttribute("name", "reviewer");
    expect(reviewer).toHaveAttribute("autocomplete", "off");
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.click(submit);
    expect(screen.getByText("审核理由必填且不得超过 2000 字符")).toBeInTheDocument();
    const reason = screen.getByLabelText("审核理由 Reason");
    expect(reason).toHaveFocus();
    expect(reason).toHaveAttribute("aria-describedby", "baseline-reason-description baseline-reason-error");
    expect(reason).toHaveAttribute("name", "reason");
    expect(reason).toHaveAttribute("autocomplete", "off");
  });

  it("posts the exact complete Claim set and refetches Baseline plus overview only after success", async () => {
    const token = addSession();
    const pending = deferred<Response>();
    const refreshedProject = project();
    refreshedProject.project.acceptedBaselineId = "candidate_project_atlas";
    refreshedProject.acceptedBaseline = {
      id: "candidate_project_atlas", acceptedAt: "2026-09-01T03:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baselines/candidate_project_atlas.json"
    };
    refreshedProject.claims = refreshedProject.claims.map((claim, index) => ({ ...claim, status: "active", version: 2, currentHash: index === 0 ? HASH_D : HASH_E }));
    const onProjectRefresh = vi.fn(async () => refreshedProject);
    let baselineReads = 0;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === "/api/baseline-candidate" && init?.method === "GET") {
        baselineReads += 1;
        return jsonResponse(baselineReads === 1 ? candidateView() : acceptedView());
      }
      if (url.endsWith("/approve-initial")) return pending.promise;
      return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
    });
    vi.stubGlobal("fetch", fetcher);
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={onProjectRefresh} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "project_owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Primary filings verified." } });
    const submit = screen.getByRole("button", { name: "确认并激活 Approve baseline" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/approve-initial"))).toHaveLength(1);
    expect(onProjectRefresh).not.toHaveBeenCalled();
    const [, init] = fetcher.mock.calls.find(([url]) => String(url).endsWith("/approve-initial"))!;
    expect(new Headers(init?.headers).get("X-Research-Session")).toBe(token);
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedCandidateHash: HASH_C,
      claimApprovals: [
        { claimId: "claim_demand", expectedVersion: 1, expectedClaimHash: HASH_A, expectedEvidenceStrength: "insufficient" },
        { claimId: "claim_supply", expectedVersion: 1, expectedClaimHash: HASH_B, expectedEvidenceStrength: "insufficient" }
      ],
      reviewer: "project_owner",
      reason: "Primary filings verified."
    });
    await act(async () => pending.resolve(jsonResponse({
      candidateId: "candidate_project_atlas", acceptedBaselineId: "candidate_project_atlas", candidateHash: HASH_C,
      claimVersions: { claim_demand: 2, claim_supply: 2 }, counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      auditId: "initial_baseline_approval_1",
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    })));
    expect(await screen.findByText("Baseline 已接纳 Approval committed")).toBeInTheDocument();
    expect(screen.getAllByText("initial_baseline_approval_1")).toHaveLength(2);
    expect(onProjectRefresh).toHaveBeenCalledTimes(1);
    expect(baselineReads).toBe(2);
  });

  it("disables mutation without a session and maps stale, recovery, validation, and session failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    const noSession = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
    expect(await screen.findByText(/缺少本地会话，Baseline 审批已停用/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认并激活 Approve baseline" })).toBeDisabled();
    noSession.unmount();

    for (const [status, code, expected] of [
      [409, "STALE_STATE", "Baseline 或 Claim 已变化"],
      [503, "RECOVERY_REQUIRED", "研究状态需要恢复"],
      [422, "DOMAIN_REJECTED", "审批未通过研究规则校验"],
      [401, "SESSION_REQUIRED", "本地会话无效"]
    ] as const) {
      addSession();
      const fetcher = vi.fn<typeof fetch>(async (input) => String(input).endsWith("/approve-initial")
        ? jsonResponse({ error: { code, message: "safe", ...(status === 409 ? { action: "refresh" } : status === 503 ? { action: "recover" } : {}) } }, status)
        : jsonResponse(candidateView()));
      vi.stubGlobal("fetch", fetcher);
      const view = render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} />);
      await screen.findByText("candidate_project_atlas");
      for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
      fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
      fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Reviewed." } });
      fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(expected);
      if (status === 409) {
        expect(screen.getByLabelText("审核人 Reviewer")).toHaveValue("owner");
        expect(screen.getByRole("button", { name: "刷新 Baseline Refresh" })).toBeInTheDocument();
      }
      if (status === 503) expect(screen.getByRole("button", { name: "确认并激活 Approve baseline" })).toBeDisabled();
      view.unmount();
      document.head.querySelector('meta[name="research-session"]')?.remove();
    }
  });

  it("clears Claim confirmations when a 409 refresh returns a changed snapshot", async () => {
    addSession();
    const nextProject = project();
    nextProject.claims[0] = {
      ...nextProject.claims[0]!, version: 2, currentHash: "e".repeat(64), statement: "Updated demand statement."
    };
    const nextView = candidateView();
    nextView.candidate.candidateHash = "f".repeat(64);
    nextView.claimBindings[0] = {
      ...nextView.claimBindings[0]!, candidateVersion: 2, candidateHash: "e".repeat(64), currentVersion: 2, currentHash: "e".repeat(64)
    };
    const projectRefresh = deferred<ReturnType<typeof project>>();
    const baselineRefresh = deferred<Response>();
    let baselineReads = 0;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/approve-initial")) return jsonResponse({ error: { code: "STALE_STATE", message: "safe", action: "refresh" } }, 409);
      baselineReads += 1;
      return baselineReads === 1 ? jsonResponse(candidateView()) : baselineRefresh.promise;
    });
    vi.stubGlobal("fetch", fetcher);
    const onProjectRefresh = vi.fn(() => projectRefresh.promise);
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={onProjectRefresh} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Preserve this stale review." } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    const refresh = await screen.findByRole("button", { name: "刷新 Baseline Refresh" });
    fireEvent.click(refresh);
    expect(onProjectRefresh).toHaveBeenCalledTimes(1);
    await act(async () => baselineRefresh.resolve(jsonResponse(nextView)));
    expect(screen.getByRole("status")).toHaveTextContent("正在核对 Baseline");
    await act(async () => projectRefresh.resolve(nextProject));

    expect(await screen.findByText("Updated demand statement.")).toBeInTheDocument();
    expect(screen.getAllByText("e".repeat(64))).toHaveLength(2);
    expect(screen.getByLabelText("审核人 Reviewer")).toHaveValue("owner");
    expect(screen.getByLabelText("审核理由 Reason")).toHaveValue("Preserve this stale review.");
    expect(screen.getByLabelText("确认 Claim claim_demand")).not.toBeChecked();
    expect(screen.getByLabelText(/我理解激活工作假设不等于提高证据强度/)).not.toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("研究快照已变化，请重新逐条确认");
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith("/approve-initial"))).toHaveLength(1);
  });

  it("preserves Claim confirmations when a 409 refresh returns the identical snapshot", async () => {
    addSession();
    let baselineReads = 0;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/approve-initial")) return jsonResponse({ error: { code: "STALE_STATE", message: "safe", action: "refresh" } }, 409);
      baselineReads += 1;
      return jsonResponse(candidateView());
    });
    vi.stubGlobal("fetch", fetcher);
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={async () => project()} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Preserve identical snapshot." } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    fireEvent.click(await screen.findByRole("button", { name: "刷新 Baseline Refresh" }));

    expect(await screen.findByLabelText("确认 Claim claim_demand")).toBeChecked();
    expect(screen.getByLabelText(/我理解激活工作假设不等于提高证据强度/)).toBeChecked();
    expect(screen.getByLabelText("审核人 Reviewer")).toHaveValue("owner");
    expect(screen.getByLabelText("审核理由 Reason")).toHaveValue("Preserve identical snapshot.");
    expect(screen.queryByText("研究快照已变化，请重新逐条确认")).not.toBeInTheDocument();
    expect(baselineReads).toBe(2);
  });

  it("does not carry Candidate A confirmations through none into Candidate B", async () => {
    addSession();
    const candidateB = candidateView();
    candidateB.candidate.id = "candidate_project_atlas_b";
    candidateB.candidate.candidateHash = "f".repeat(64);
    let baselineReads = 0;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/approve-initial")) return jsonResponse({ error: { code: "STALE_STATE", message: "safe", action: "refresh" } }, 409);
      baselineReads += 1;
      if (baselineReads === 1) return jsonResponse(candidateView());
      if (baselineReads === 2) return jsonResponse({ state: "none", claimBindings: [] });
      return jsonResponse(candidateB);
    });
    vi.stubGlobal("fetch", fetcher);
    const refreshProject = vi.fn(async () => project());
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={refreshProject} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Preserve identity, not authorization." } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    fireEvent.click(await screen.findByRole("button", { name: "刷新 Baseline Refresh" }));
    expect(await screen.findByText("尚无 Baseline candidate")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "刷新 Baseline Refresh" }));
    expect(await screen.findByText("candidate_project_atlas_b")).toBeInTheDocument();
    expect(screen.getByLabelText("确认 Claim claim_demand")).not.toBeChecked();
    expect(screen.getByLabelText(/我理解激活工作假设不等于提高证据强度/)).not.toBeChecked();
    expect(screen.getByLabelText("审核人 Reviewer")).toHaveValue("owner");
    expect(screen.getByLabelText("审核理由 Reason")).toHaveValue("Preserve identity, not authorization.");
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith("/approve-initial"))).toHaveLength(1);
    expect(refreshProject).toHaveBeenCalledTimes(2);
  });

  it("shows the failing side when either half of a paired refresh fails", async () => {
    addSession();
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      if (String(input).endsWith("/approve-initial")) return jsonResponse({ error: { code: "STALE_STATE", message: "safe", action: "refresh" } }, 409);
      reads += 1;
      return jsonResponse(candidateView());
    }));
    const projectFailure = vi.fn(async () => { throw new ResearchApiError("disconnected", "API_UNAVAILABLE"); });
    const view = render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={projectFailure} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Reviewed." } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    fireEvent.click(await screen.findByRole("button", { name: "刷新 Baseline Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("连接中断");
    view.unmount();

    let secondReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      if (String(input).endsWith("/approve-initial")) return jsonResponse({ error: { code: "STALE_STATE", message: "safe", action: "refresh" } }, 409);
      secondReads += 1;
      return secondReads === 1
        ? jsonResponse(candidateView())
        : jsonResponse({ error: { code: "RECOVERY_REQUIRED", message: "safe", action: "recover", pointer: ".research/journal.json" } }, 503);
    }));
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={async () => project()} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Reviewed." } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    fireEvent.click(await screen.findByRole("button", { name: "刷新 Baseline Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("研究状态需要恢复");
  });

  it("ignores a late StrictMode read and still refreshes the App after an approval finishes post-unmount", async () => {
    const stale = deferred<Response>();
    const current = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => current.promise);
    vi.stubGlobal("fetch", fetcher);
    render(<StrictMode><BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={noProjectRefresh} onDirtyChange={() => undefined} /></StrictMode>);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await act(async () => current.resolve(jsonResponse({ state: "none", claimBindings: [] })));
    expect(await screen.findByText("尚无 Baseline candidate")).toBeInTheDocument();
    await act(async () => stale.resolve(jsonResponse(candidateView())));
    expect(screen.queryByText("candidate_project_atlas")).not.toBeInTheDocument();

    const token = addSession();
    expect(token).toHaveLength(64);
    const post = deferred<Response>();
    const refresh = vi.fn(async () => project());
    vi.stubGlobal("fetch", vi.fn(async (input) => String(input).endsWith("/approve-initial") ? post.promise : jsonResponse(candidateView())));
    const mounted = render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={refresh} onDirtyChange={() => undefined} />);
    await screen.findByText("candidate_project_atlas");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Reviewed." } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    mounted.unmount();
    await act(async () => post.resolve(jsonResponse({
      candidateId: "candidate_project_atlas", acceptedBaselineId: "candidate_project_atlas", candidateHash: HASH_C,
      claimVersions: { claim_demand: 2, claim_supply: 2 }, counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      auditId: "initial_baseline_approval_1", auditPointer: ".research/audits/approval.json", journalPointer: ".research/journals/approval.json"
    })));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it("marks edits dirty, blocks beforeunload, and clears dirty only after success", async () => {
    addSession();
    const dirty = vi.fn();
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      if (String(input).endsWith("/approve-initial")) return jsonResponse({
        candidateId: "candidate_project_atlas", acceptedBaselineId: "candidate_project_atlas", candidateHash: HASH_C,
        claimVersions: { claim_demand: 2, claim_supply: 2 }, counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
        auditId: "initial_baseline_approval_1", auditPointer: ".research/audits/approval.json", journalPointer: ".research/journals/approval.json"
      });
      reads += 1;
      return jsonResponse(reads === 1 ? candidateView() : acceptedView());
    }));
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={noProjectRefresh} onDirtyChange={dirty} />);
    await screen.findByText("candidate_project_atlas");
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Unsaved" } });
    expect(dirty).toHaveBeenLastCalledWith(true);
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.click(screen.getByRole("button", { name: "确认并激活 Approve baseline" }));
    expect(await screen.findByText("Baseline 已接纳 Approval committed")).toBeInTheDocument();
    expect(dirty).toHaveBeenLastCalledWith(false);
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});
