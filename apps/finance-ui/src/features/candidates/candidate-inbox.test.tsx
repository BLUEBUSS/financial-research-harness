import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../lib/api";
import { candidateDetailFixture, candidateFixture, projectFixture } from "../../test/fixtures";
import { CandidateInbox } from "./candidate-inbox";

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof api>();
  return {
    ...actual,
    getCandidates: vi.fn(),
    getCandidate: vi.fn(),
    reviewCandidate: vi.fn(),
    promoteCandidate: vi.fn()
  };
});

const getCandidates = vi.mocked(api.getCandidates);
const getCandidate = vi.mocked(api.getCandidate);
const reviewCandidate = vi.mocked(api.reviewCandidate);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

beforeEach(() => {
  getCandidates.mockResolvedValue({ items: [candidateFixture()] });
  getCandidate.mockResolvedValue(candidateDetailFixture());
  reviewCandidate.mockResolvedValue({ id: "candidate_revenue", status: "accepted", version: 1, currentHash: "a".repeat(64), auditId: "review_1" });
});

describe("CandidateInbox", () => {
  it("loads the server-sorted ledger and sends strict status/promoted filter combinations", async () => {
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    const listbox = await screen.findByRole("listbox", { name: "事实候选 Fact candidates" });
    expect(within(listbox).getByText("26044000000")).toHaveClass("tabular-value");
    expect(within(listbox).getByText("high")).toBeInTheDocument();
    expect(getCandidates).toHaveBeenNthCalledWith(1, { limit: 50 }, expect.any(AbortSignal));

    fireEvent.click(screen.getByRole("tab", { name: "已接受 Accepted" }));
    await waitFor(() => expect(getCandidates).toHaveBeenLastCalledWith({ status: "accepted", promoted: false, limit: 50 }, expect.any(AbortSignal)));
    fireEvent.click(screen.getByRole("tab", { name: "已晋升 Promoted" }));
    await waitFor(() => expect(getCandidates).toHaveBeenLastCalledWith({ promoted: true, limit: 50 }, expect.any(AbortSignal)));
  });

  it.each([
    ["待审核 Pending", { status: "pending_review", promoted: false, limit: 50 }],
    ["已修改 Modified", { status: "modified", promoted: false, limit: 50 }],
    ["已拒绝 Rejected", { status: "rejected", promoted: false, limit: 50 }],
    ["已暂缓 Deferred", { status: "deferred", promoted: false, limit: 50 }]
  ] as const)("binds %s to a non-promoted lifecycle query", async (tabName, query) => {
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("listbox", { name: "事实候选 Fact candidates" });
    fireEvent.click(screen.getByRole("tab", { name: tabName }));
    await waitFor(() => expect(getCandidates).toHaveBeenLastCalledWith(query, expect.any(AbortSignal)));
  });

  it("appends the next cursor page and keeps the active filter bound", async () => {
    getCandidates
      .mockResolvedValueOnce({ items: [candidateFixture()], nextCursor: "cursor_1" })
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_margin", predicate: "Gross profit" })] });
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByText("Revenue");
    fireEvent.click(screen.getByRole("button", { name: "加载更多 Load more" }));
    expect(await screen.findByText("Gross profit")).toBeInTheDocument();
    expect(getCandidates).toHaveBeenLastCalledWith({ limit: 50, cursor: "cursor_1" }, expect.any(AbortSignal));
  });

  it("cancels stale filter and detail reads, clears selection, and never paints late data", async () => {
    const stalePage = deferred<api.CandidatePage>();
    getCandidates.mockReset();
    getCandidates
      .mockImplementationOnce((_filter, signal) => new Promise((resolve, reject) => {
        stalePage.promise.then(resolve, reject);
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }))
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_accepted", status: "accepted", predicate: "Accepted fact" })] });
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "已接受 Accepted" }));
    expect(await screen.findByText("Accepted fact")).toBeInTheDocument();
    await act(async () => stalePage.resolve({ items: [candidateFixture({ predicate: "Stale fact" })] }));
    expect(screen.queryByText("Stale fact")).not.toBeInTheDocument();
  });

  it("cancels a stale detail request when another candidate is selected", async () => {
    const staleDetail = deferred<api.CandidateDetail>();
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), candidateFixture({ id: "candidate_margin", predicate: "Gross profit" })] });
    getCandidate.mockReset();
    getCandidate
      .mockImplementationOnce((_id, signal) => new Promise((resolve, reject) => {
        staleDetail.promise.then(resolve, reject);
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }))
      .mockResolvedValueOnce(candidateDetailFixture({ id: "candidate_margin", predicate: "Gross profit" }));
    const onEvidenceChange = vi.fn();
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={onEvidenceChange} onProjectRefresh={vi.fn()} />);
    fireEvent.click(await screen.findByRole("option", { name: /Revenue/ }));
    fireEvent.click(screen.getByRole("option", { name: /Gross profit/ }));
    expect(await screen.findByRole("heading", { name: "Gross profit" })).toBeInTheDocument();
    await act(async () => staleDetail.resolve(candidateDetailFixture({ predicate: "Stale detail" })));
    expect(screen.queryByText("Stale detail")).not.toBeInTheDocument();
    expect(onEvidenceChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "candidate_margin" }));
  });

  it("retains the current ledger when loading another page disconnects", async () => {
    getCandidates
      .mockResolvedValueOnce({ items: [candidateFixture()], nextCursor: "cursor_1" })
      .mockRejectedValueOnce(new api.ResearchApiError("disconnected", "API_UNAVAILABLE"));
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByText("Revenue");
    fireEvent.click(screen.getByRole("button", { name: "加载更多 Load more" }));
    expect(await screen.findByText("候选接口连接中断 Candidate API disconnected")).toBeInTheDocument();
    expect(screen.getByText("Revenue")).toBeInTheDocument();
  });

  it("keeps the same candidate mutation locked after navigating away and back", async () => {
    const pending = deferred<api.CandidateReviewResult>();
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), candidateFixture({ id: "candidate_margin", predicate: "Gross profit" })] });
    getCandidate.mockImplementation(async (id) => id === "candidate_margin"
      ? candidateDetailFixture({ id, predicate: "Gross profit" })
      : candidateDetailFixture());
    reviewCandidate.mockReturnValueOnce(pending.promise);
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    fireEvent.click(await screen.findByRole("option", { name: /Revenue/ }));
    await screen.findByRole("heading", { name: "Revenue" });
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Reviewed." } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    fireEvent.click(screen.getByRole("option", { name: /Gross profit/ }));
    await screen.findByRole("heading", { name: "Gross profit" });
    fireEvent.click(screen.getByRole("option", { name: /Revenue/ }));
    await screen.findByRole("heading", { name: "Revenue" });
    expect(screen.getByRole("button", { name: "接受 Accept" })).toBeDisabled();
    await act(async () => pending.resolve({ id: "candidate_revenue", status: "accepted", version: 1, currentHash: "a".repeat(64), auditId: "review_1" }));
  });

  it("loads a selected detail, marks aria-selected and publishes it to the persistent rail", async () => {
    const onEvidenceChange = vi.fn();
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={onEvidenceChange} onProjectRefresh={vi.fn()} />);
    const row = await screen.findByRole("option", { name: /Revenue/ });
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("heading", { name: "Revenue" })).toBeInTheDocument();
    await waitFor(() => expect(onEvidenceChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "candidate_revenue" })));
  });

  it("supports arrow-key selection and explicit empty/disconnected/recovery states", async () => {
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), candidateFixture({ id: "candidate_margin", predicate: "Gross profit" })] });
    const view = render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    const first = await screen.findByRole("option", { name: /Revenue/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /Gross profit/ })).toHaveAttribute("aria-selected", "true");
    view.unmount();

    getCandidates.mockResolvedValueOnce({ items: [] });
    const empty = render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    expect(await screen.findByText("当前筛选没有候选 No candidates")).toBeInTheDocument();
    empty.unmount();

    getCandidates.mockRejectedValueOnce(new api.ResearchApiError("disconnected", "API_UNAVAILABLE"));
    const disconnected = render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    expect(await screen.findByText("候选接口连接中断 Candidate API disconnected")).toBeInTheDocument();
    disconnected.unmount();

    getCandidates.mockRejectedValueOnce(new api.ResearchApiError("recovery", "RECOVERY_REQUIRED"));
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    expect((await screen.findAllByText("研究状态需要恢复，审核已锁定 Recovery required")).length).toBeGreaterThan(0);
  });
});
