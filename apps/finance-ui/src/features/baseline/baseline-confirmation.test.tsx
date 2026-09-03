import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaselineConfirmation } from "./baseline-confirmation";
import { HASH_A, HASH_B, projectFixture } from "../../test/fixtures";

const HASH_C = "c".repeat(64);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

function candidateView() {
  return {
    state: "candidate" as const,
    candidate: {
      id: "candidate_project_atlas",
      candidateHash: HASH_C,
      builtAt: "2026-09-01T02:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baseline-candidates/candidate_project_atlas.json"
    },
    claimBindings: [
      {
        claimId: "claim_demand", candidateVersion: 1, currentVersion: 1, currentHash: HASH_A,
        currentStatus: "draft" as const, evidenceStrength: "insufficient" as const,
        pointer: "research/claims/claim_demand.md"
      },
      {
        claimId: "claim_supply", candidateVersion: 1, currentVersion: 1, currentHash: HASH_B,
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
        openQuestions: ["How durable is customer concentration?"], invalidationConditions: ["Material demand contraction"],
        pointer: "research/claims/claim_demand.md"
      },
      {
        id: "claim_supply", title: "Supply remains constrained", statement: "Packaging capacity controls conversion.",
        status: "draft", evidenceStrength: "insufficient", version: 1,
        openQuestions: [], invalidationConditions: ["Packaging capacity expands faster than demand"],
        pointer: "research/claims/claim_supply.md"
      }
    ]
  });
}

function acceptedView() {
  const candidate = candidateView();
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
    claimBindings: candidate.claimBindings.map((binding) => ({
      ...binding, acceptedVersion: 2, currentVersion: 2, currentStatus: "active" as const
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

afterEach(() => {
  document.head.querySelector('meta[name="research-session"]')?.remove();
  window.location.hash = "";
});

describe("Baseline confirmation", () => {
  it("renders loading, none, candidate, and accepted as distinct ledger states", async () => {
    const pending = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => pending.promise));
    const loading = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在核对 Baseline");
    await act(async () => pending.resolve(jsonResponse({ state: "none", claimBindings: [] })));
    expect(await screen.findByText("尚无 Baseline candidate")).toBeInTheDocument();
    expect(screen.queryByText("ACCEPTED")).not.toBeInTheDocument();
    loading.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    const candidate = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
    expect(await screen.findByText("candidate_project_atlas")).toBeInTheDocument();
    expect(screen.getByText(HASH_C)).toBeInTheDocument();
    expect(screen.getByLabelText("Facts: 10")).toBeInTheDocument();
    candidate.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(acceptedView())));
    const acceptedProject = project();
    acceptedProject.project.acceptedBaselineId = "candidate_project_atlas";
    acceptedProject.claims = acceptedProject.claims.map((claim) => ({ ...claim, status: "active", version: 2 }));
    render(<BaselineConfirmation project={acceptedProject} sessionAvailable onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
    expect(await screen.findByText("已接纳 Accepted")).toBeInTheDocument();
    expect(screen.getByText("Primary filings and locators verified.")).toBeInTheDocument();
    expect(screen.getByText("initial_baseline_approval_1")).toBeInTheDocument();
    expect(screen.getAllByText("insufficient").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /确认并激活/ })).not.toBeInTheDocument();
  });

  it("joins every Claim binding to the exact overview Claim and fails closed on orphan or mismatch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    const valid = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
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
    const orphanView = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
    expect(screen.queryByRole("button", { name: /确认并激活/ })).not.toBeInTheDocument();
    orphanView.unmount();

    const extraClaimProject = project();
    extraClaimProject.claims.push({
      id: "claim_not_in_candidate", title: "Unbound Claim", statement: "Must not be silently omitted.",
      status: "draft", evidenceStrength: "insufficient", version: 1,
      openQuestions: [], invalidationConditions: [], pointer: "research/claims/claim_not_in_candidate.md"
    });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    render(<BaselineConfirmation project={extraClaimProject} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Baseline 数据不一致");
  });

  it("requires every Claim, explicit evidence acknowledgement, reviewer, and reason before approval", async () => {
    addSession();
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
    const submit = await screen.findByRole("button", { name: "确认并激活 Approve baseline" });
    fireEvent.click(submit);
    expect(screen.getByText("请确认全部 Claims")).toBeInTheDocument();
    expect(screen.getByLabelText("确认 Claim claim_demand")).toHaveFocus();
    fireEvent.click(screen.getByLabelText("确认 Claim claim_demand"));
    fireEvent.click(screen.getByLabelText("确认 Claim claim_supply"));
    fireEvent.click(submit);
    expect(screen.getByText("必须确认证据强度不会自动提高")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/我理解激活工作假设不等于提高证据强度/));
    fireEvent.click(submit);
    expect(screen.getByText("审核人必填且不得超过 128 字符")).toBeInTheDocument();
    expect(screen.getByLabelText("审核人 Reviewer")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.click(submit);
    expect(screen.getByText("审核理由必填且不得超过 2000 字符")).toBeInTheDocument();
    expect(screen.getByLabelText("审核理由 Reason")).toHaveFocus();
  });

  it("posts the exact complete Claim set and refetches Baseline plus overview only after success", async () => {
    const token = addSession();
    const pending = deferred<Response>();
    const onProjectRefresh = vi.fn();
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
    expect(screen.getByText("initial_baseline_approval_1")).toBeInTheDocument();
    expect(onProjectRefresh).toHaveBeenCalledTimes(1);
    expect(baselineReads).toBe(2);
  });

  it("disables mutation without a session and maps stale, recovery, validation, and session failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateView())));
    const noSession = render(<BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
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
      const view = render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={() => undefined} onDirtyChange={() => undefined} />);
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

  it("ignores a late StrictMode read and still refreshes the App after an approval finishes post-unmount", async () => {
    const stale = deferred<Response>();
    const current = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => current.promise);
    vi.stubGlobal("fetch", fetcher);
    render(<StrictMode><BaselineConfirmation project={project()} sessionAvailable={false} onProjectRefresh={() => undefined} onDirtyChange={() => undefined} /></StrictMode>);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await act(async () => current.resolve(jsonResponse({ state: "none", claimBindings: [] })));
    expect(await screen.findByText("尚无 Baseline candidate")).toBeInTheDocument();
    await act(async () => stale.resolve(jsonResponse(candidateView())));
    expect(screen.queryByText("candidate_project_atlas")).not.toBeInTheDocument();

    const token = addSession();
    expect(token).toHaveLength(64);
    const post = deferred<Response>();
    const refresh = vi.fn();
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
    render(<BaselineConfirmation project={project()} sessionAvailable onProjectRefresh={() => undefined} onDirtyChange={dirty} />);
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
