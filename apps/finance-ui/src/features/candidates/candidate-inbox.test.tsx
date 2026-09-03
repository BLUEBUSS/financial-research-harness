import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { StrictMode } from "react";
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
  getCandidates.mockReset();
  getCandidate.mockReset();
  reviewCandidate.mockReset();
  vi.mocked(api.promoteCandidate).mockReset();
  getCandidates.mockResolvedValue({ items: [candidateFixture()] });
  getCandidate.mockResolvedValue(candidateDetailFixture());
  reviewCandidate.mockResolvedValue({ id: "candidate_revenue", status: "accepted", version: 1, currentHash: "a".repeat(64), auditId: "review_1" });
});

describe("CandidateInbox", () => {
  it("loads the server-sorted ledger and sends strict status/promoted filter combinations", async () => {
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    const listbox = await screen.findByRole("listbox", { name: "事实候选 Fact candidates" });
    expect(screen.getByRole("group", { name: "候选筛选 Candidate filters" })).toBeInTheDocument();
    expect(within(listbox).getByText("26044000000")).toHaveClass("tabular-value");
    expect(within(listbox).getByText("high")).toBeInTheDocument();
    expect(getCandidates).toHaveBeenNthCalledWith(1, { limit: 50 }, expect.any(AbortSignal));

    fireEvent.click(screen.getByRole("button", { name: "已接受 Accepted" }));
    expect(screen.getByRole("button", { name: "已接受 Accepted" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(getCandidates).toHaveBeenLastCalledWith({ status: "accepted", promoted: false, limit: 50 }, expect.any(AbortSignal)));
    fireEvent.click(screen.getByRole("button", { name: "已晋升 Promoted" }));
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
    fireEvent.click(screen.getByRole("button", { name: tabName }));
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
      .mockImplementationOnce(() => stalePage.promise)
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_accepted", status: "accepted", predicate: "Accepted fact" })] });
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "已接受 Accepted" }));
    expect(await screen.findByText("Accepted fact")).toBeInTheDocument();
    await act(async () => stalePage.resolve({ items: [candidateFixture({ predicate: "Stale fact" })] }));
    expect(screen.queryByText("Stale fact")).not.toBeInTheDocument();
  });

  it("cancels a stale detail request when another candidate is selected", async () => {
    const staleDetail = deferred<api.CandidateDetail>();
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), candidateFixture({ id: "candidate_margin", predicate: "Gross profit" })] });
    getCandidate.mockReset();
    getCandidate
      .mockImplementationOnce(() => staleDetail.promise)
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

  it("rejects an opaque cursor cycle A to B to A without losing verified rows", async () => {
    getCandidates
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_a", predicate: "Fact A" })], nextCursor: "cursor_A" })
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_b", predicate: "Fact B" })], nextCursor: "cursor_B" })
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_c", predicate: "Fact C" })], nextCursor: "cursor_A" });
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByText("Fact A");
    fireEvent.click(screen.getByRole("button", { name: "加载更多 Load more" }));
    await screen.findByText("Fact B");
    fireEvent.click(screen.getByRole("button", { name: "加载更多 Load more" }));
    expect(await screen.findByText("候选响应未通过契约校验 Invalid response")).toBeInTheDocument();
    expect(screen.getByText("Fact A")).toBeInTheDocument();
    expect(screen.getByText("Fact B")).toBeInTheDocument();
    expect(screen.queryByText("Fact C")).not.toBeInTheDocument();
  });

  it.each<[api.CandidatePage, string]>([
    [{ items: [candidateFixture({ id: "candidate_existing" })], nextCursor: "cursor_2" }, "duplicate candidate ID"],
    [{ items: [candidateFixture({ id: "candidate_margin" })], nextCursor: "cursor_1" }, "non-advancing cursor"]
  ])("fails closed while retaining verified rows for an invalid appended page: %s", async (nextPage, _case) => {
    getCandidates
      .mockResolvedValueOnce({ items: [candidateFixture({ id: "candidate_existing" })], nextCursor: "cursor_1" })
      .mockResolvedValueOnce(nextPage);
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByText("Revenue");
    fireEvent.click(screen.getByRole("button", { name: "加载更多 Load more" }));
    expect(await screen.findByText("候选响应未通过契约校验 Invalid response")).toBeInTheDocument();
    expect(screen.getAllByText("Revenue")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "加载更多 Load more" })).not.toBeInTheDocument();
  });

  it("keeps the same candidate mutation locked after navigating away and back", async () => {
    const pending = deferred<api.CandidateReviewResult>();
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), candidateFixture({ id: "candidate_margin", predicate: "Gross profit" })] });
    getCandidate.mockImplementation(async (id) => id === "candidate_margin"
      ? candidateDetailFixture({ id, predicate: "Gross profit" })
      : candidateDetailFixture());
    reviewCandidate.mockReturnValueOnce(pending.promise);
    vi.stubGlobal("confirm", vi.fn(() => true));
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

  it("loads list and detail after StrictMode replays lifecycle effects", async () => {
    render(<StrictMode><CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} /></StrictMode>);
    const row = await screen.findByRole("option", { name: /Revenue/ });
    expect(screen.queryByText("正在载入候选 Loading candidates")).not.toBeInTheDocument();
    fireEvent.click(row);
    expect(await screen.findByRole("heading", { name: "Revenue" })).toBeInTheDocument();
    expect(screen.queryByText("正在核对候选与来源 Resolving candidate")).not.toBeInTheDocument();
  });

  it("discards an old cursor response after a promotion refreshes the list", async () => {
    const oldCursor = deferred<api.CandidatePage>();
    const accepted = candidateFixture({ status: "accepted" });
    getCandidates.mockImplementation(async (filterInput) => {
      const filter = filterInput as { cursor?: string };
      return filter.cursor ? oldCursor.promise : { items: [accepted], nextCursor: "cursor_1" };
    });
    getCandidate.mockResolvedValue(candidateDetailFixture({ status: "accepted" }));
    vi.mocked(api.promoteCandidate).mockResolvedValue({
      id: "fact_revenue",
      subjectEntityId: "entity_atlas",
      predicate: "Revenue",
      value: "26044000000",
      sourceDocumentId: "source_atlas_q1",
      pointer: "extracted/documents/source_atlas_q1/facts.jsonl"
    });
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    fireEvent.click(await screen.findByRole("option", { name: /Revenue/ }));
    await screen.findByRole("button", { name: "晋升事实 Promote Fact" });
    fireEvent.click(screen.getByRole("button", { name: "加载更多 Load more" }));
    fireEvent.click(screen.getByRole("button", { name: "晋升事实 Promote Fact" }));
    await waitFor(() => expect(getCandidates.mock.calls.filter(([filter]) => !(filter as { cursor?: string }).cursor).length).toBeGreaterThanOrEqual(2));
    await act(async () => oldCursor.resolve({ items: [candidateFixture({ id: "candidate_stale", predicate: "Stale cursor fact" })] }));
    expect(screen.queryByText("Stale cursor fact")).not.toBeInTheDocument();
  });

  it("keeps an in-flight mutation refresh valid across candidate-only history state", async () => {
    window.location.hash = "#review?candidate=candidate_revenue";
    const refreshedPage = deferred<api.CandidatePage>();
    const other = candidateFixture({ id: "candidate_other", predicate: "Gross profit" });
    getCandidates
      .mockResolvedValueOnce({ items: [candidateFixture(), other] })
      .mockImplementationOnce(() => refreshedPage.promise);
    getCandidate.mockImplementation(async (id) => id === "candidate_other"
      ? candidateDetailFixture({ id, predicate: "Gross profit" })
      : candidateDetailFixture());
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("heading", { name: "Revenue" });
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Verified." } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    await waitFor(() => expect(getCandidates).toHaveBeenCalledTimes(2));

    window.location.hash = "#review?candidate=candidate_other";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByRole("heading", { name: "Gross profit" })).toBeInTheDocument();
    await act(async () => refreshedPage.resolve({ items: [candidateFixture({ predicate: "Fresh revenue" }), other] }));
    expect(await screen.findByText("Fresh revenue")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Gross profit" })).toBeInTheDocument();
  });

  it("keeps a compatible deep-page selection outside the first 50 rows", async () => {
    window.location.hash = "#review?filter=accepted&candidate=candidate_deep";
    getCandidates.mockResolvedValue({
      items: Array.from({ length: 50 }, (_, index) => candidateFixture({ id: `candidate_page_${index}`, status: "accepted", predicate: `Page fact ${index}` })),
      nextCursor: "cursor_1"
    });
    getCandidate.mockResolvedValue(candidateDetailFixture({ id: "candidate_deep", status: "accepted", predicate: "Deep page fact" }));
    vi.mocked(api.promoteCandidate).mockResolvedValue({ id: "fact_deep", subjectEntityId: "entity_atlas", predicate: "Deep page fact", value: "1", sourceDocumentId: "source_atlas_q1", pointer: "extracted/documents/source_atlas_q1/facts.jsonl" });
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "Deep page fact" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#review?filter=accepted&candidate=candidate_deep");
    expect(screen.getAllByRole("option")).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "晋升事实 Promote Fact" }));
    await waitFor(() => expect(getCandidates).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("heading", { name: "Deep page fact" })).toBeInTheDocument();
    expect(window.location.hash).toContain("candidate_deep");
  });

  it.each([
    [new api.ResearchApiError("server", "NOT_FOUND"), "accepted"],
    [candidateDetailFixture({ id: "candidate_deep", status: "accepted" }), "pending"]
  ] as const)("removes an invalid or filter-incompatible deep selection", async (detailResult, filterId) => {
    window.location.hash = `#review?filter=${filterId}&candidate=candidate_deep`;
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture()] });
    if (detailResult instanceof Error) getCandidate.mockRejectedValueOnce(detailResult);
    else getCandidate.mockResolvedValueOnce(detailResult);
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await waitFor(() => expect(window.location.hash).toBe(`#review?filter=${filterId}`));
    expect(screen.queryByRole("heading", { name: /Revenue/ })).not.toBeInTheDocument();
  });

  it("shows parser and safe pointer at a glance without inventing a locator", async () => {
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    const row = await screen.findByRole("option", { name: /Revenue/ });
    expect(row).toHaveTextContent("xbrl-v2");
    expect(row).toHaveTextContent("candidates/state.json");
    expect(row).toHaveTextContent("详情查看 locator");
  });

  it("restores safe filter and selection state from the review hash and follows history changes", async () => {
    window.location.hash = "#review?filter=modified&candidate=candidate_revenue";
    getCandidate.mockResolvedValueOnce(candidateDetailFixture({ status: "modified" }));
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await waitFor(() => expect(getCandidates).toHaveBeenCalledWith({ status: "modified", promoted: false, limit: 50 }, expect.any(AbortSignal)));
    expect(await screen.findByRole("heading", { name: "Revenue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "已修改 Modified" })).toHaveAttribute("aria-pressed", "true");

    window.location.hash = "#review?filter=accepted";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(screen.getByRole("button", { name: "已接受 Accepted" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByRole("heading", { name: "Revenue" })).not.toBeInTheDocument();
  });

  it("normalizes unknown review query state without retaining secrets or free-form input", async () => {
    window.location.hash = "#review?filter=unknown&candidate=..%2Fescape&session=secret&reason=private";
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("listbox", { name: "事实候选 Fact candidates" });
    expect(window.location.hash).toBe("#review");
    expect(getCandidates).toHaveBeenCalledWith({ limit: 50 }, expect.any(AbortSignal));
  });

  it("does not rewrite history when navigation leaves the review route", async () => {
    window.location.hash = "#review?filter=accepted";
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("listbox", { name: "事实候选 Fact candidates" });
    window.location.hash = "#overview";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(window.location.hash).toBe("#overview");
  });

  it("confirms before discarding unsaved review input on selection, history and filter changes", async () => {
    window.location.hash = "#review?candidate=candidate_revenue";
    const other = candidateFixture({ id: "candidate_other", predicate: "Gross profit" });
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), other] });
    getCandidate.mockImplementation(async (id) => id === "candidate_other"
      ? candidateDetailFixture({ id, predicate: "Gross profit" })
      : candidateDetailFixture());
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("heading", { name: "Revenue" });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Unsaved reasoning" } });
    fireEvent.click(screen.getByRole("option", { name: /Gross profit/ }));
    expect(screen.getByRole("heading", { name: "Revenue" })).toBeInTheDocument();
    expect(window.location.hash).toContain("candidate_revenue");
    expect(confirm).toHaveBeenCalledTimes(1);

    window.location.hash = "#review?filter=accepted";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(window.location.hash).toContain("candidate_revenue");
    vi.mocked(confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "已接受 Accepted" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "已接受 Accepted" })).toHaveAttribute("aria-pressed", "true"));
    expect(window.location.hash).toBe("#review?filter=accepted");
  });

  it("blocks beforeunload while review input is dirty and resets dirty after submit", async () => {
    window.location.hash = "#review?candidate=candidate_revenue";
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("heading", { name: "Revenue" });
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Verified." } });
    const beforeSubmit = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeSubmit);
    expect(beforeSubmit.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    await screen.findByText("审核已提交 Review recorded");
    const afterSubmit = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(afterSubmit);
    expect(afterSubmit.defaultPrevented).toBe(false);
  });

  it("keeps dirty selection and focus stable for same-row, boundary and cancelled keyboard moves", async () => {
    window.location.hash = "#review?candidate=candidate_revenue";
    const other = candidateFixture({ id: "candidate_other", predicate: "Gross profit" });
    getCandidates.mockResolvedValueOnce({ items: [candidateFixture(), other] });
    getCandidate.mockImplementation(async (id) => id === "candidate_other"
      ? candidateDetailFixture({ id, predicate: "Gross profit" })
      : candidateDetailFixture());
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<CandidateInbox project={projectFixture()} sessionAvailable onEvidenceChange={vi.fn()} onProjectRefresh={vi.fn()} />);
    await screen.findByRole("heading", { name: "Revenue" });
    const first = screen.getByRole("option", { name: /Revenue/ });
    const second = screen.getByRole("option", { name: /Gross profit/ });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Unsaved" } });

    fireEvent.click(first);
    expect(confirm).not.toHaveBeenCalled();
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(confirm).not.toHaveBeenCalled();
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: "ArrowDown" });
    await waitFor(() => expect(first).toHaveFocus());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(second).toHaveAttribute("aria-selected", "false");
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    vi.mocked(confirm).mockReturnValue(true);
    fireEvent.keyDown(first, { key: "End" });
    await screen.findByRole("heading", { name: "Gross profit" });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Second unsaved" } });
    vi.mocked(confirm).mockReturnValue(false);
    const callsBeforeBoundary = confirm.mock.calls.length;
    fireEvent.keyDown(second, { key: "ArrowDown" });
    expect(confirm).toHaveBeenCalledTimes(callsBeforeBoundary);
    expect(second).toHaveFocus();
    expect(second).toHaveAttribute("aria-selected", "true");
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
    const second = screen.getByRole("option", { name: /Gross profit/ });
    expect(first).toHaveAttribute("tabindex", "0");
    expect(second).toHaveAttribute("tabindex", "-1");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    await waitFor(() => expect(second).toHaveAttribute("aria-selected", "true"));
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "Home" });
    await waitFor(() => expect(first).toHaveFocus());
    fireEvent.keyDown(first, { key: "End" });
    await waitFor(() => expect(second).toHaveFocus());
    fireEvent.keyDown(second, { key: "ArrowUp" });
    await waitFor(() => expect(first).toHaveFocus());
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
