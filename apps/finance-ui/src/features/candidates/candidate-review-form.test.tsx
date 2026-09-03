import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act, StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ResearchApiError, type CandidateReviewRequest } from "../../lib/api";
import { candidateDetailFixture } from "../../test/fixtures";
import { CandidateReviewForm } from "./candidate-review-form";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

describe("CandidateReviewForm", () => {
  it("requires a reviewer and reason before accepting and sends the current version/hash", async () => {
    const onReview = vi.fn(async (_request: CandidateReviewRequest) => undefined);
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={onReview} onPromote={vi.fn()} onRefresh={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请填写审核人和理由");
    expect(onReview).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "research_owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Official source verified." } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));

    await waitFor(() => expect(onReview).toHaveBeenCalledWith({
      action: "accept",
      reviewer: "research_owner",
      reason: "Official source verified.",
      expectedVersion: 1,
      expectedHash: "a".repeat(64)
    }));
  });

  it("builds a whitelisted replacement from the structured form or advanced JSON", async () => {
    const onReview = vi.fn(async (_request: CandidateReviewRequest) => undefined);
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={onReview} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Normalize label." } });
    fireEvent.click(screen.getByRole("button", { name: "修改 Modify" }));
    fireEvent.change(screen.getByLabelText("谓词 Predicate"), { target: { value: "Quarterly revenue" } });
    fireEvent.click(screen.getByRole("button", { name: "提交修改 Submit modification" }));
    await waitFor(() => expect(onReview).toHaveBeenLastCalledWith(expect.objectContaining({
      action: "modify",
      replacement: { predicate: "Quarterly revenue" }
    })));

    fireEvent.click(screen.getByText("高级 JSON Advanced JSON"));
    fireEvent.change(screen.getByLabelText("Replacement JSON"), { target: { value: '{"predicate":"Revenue","provenance":"forbidden"}' } });
    fireEvent.click(screen.getByRole("button", { name: "提交修改 Submit modification" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Replacement JSON 仅允许结构化事实字段");
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("rejects structured and advanced no-op modifications without calling the API", async () => {
    const onReview = vi.fn(async (_request: CandidateReviewRequest) => undefined);
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={onReview} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "No semantic change." } });
    fireEvent.click(screen.getByRole("button", { name: "修改 Modify" }));
    fireEvent.click(screen.getByRole("button", { name: "提交修改 Submit modification" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("修改内容必须产生语义变化");
    expect(screen.getByLabelText("谓词 Predicate")).toHaveAttribute("aria-invalid", "true");
    expect(onReview).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("高级 JSON Advanced JSON"));
    fireEvent.change(screen.getByLabelText("Replacement JSON"), { target: { value: '{"predicate":"Revenue"}' } });
    fireEvent.click(screen.getByRole("button", { name: "提交修改 Submit modification" }));
    expect(screen.getByLabelText("Replacement JSON")).toHaveAttribute("aria-invalid", "true");
    expect(onReview).not.toHaveBeenCalled();
  });

  it("marks reviewer and reason errors independently and focuses the first invalid field", () => {
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={vi.fn()} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    const reviewer = screen.getByLabelText("审核人 Reviewer");
    const reason = screen.getByLabelText("审核理由 Reason");
    expect(reviewer).toHaveAttribute("aria-invalid", "true");
    expect(reason).toHaveAttribute("aria-invalid", "true");
    expect(reviewer).toHaveAttribute("aria-describedby", "reviewer-error");
    expect(reason).toHaveAttribute("aria-describedby", "reason-error");
    expect(document.activeElement).toBe(reviewer);
  });

  it("marks and focuses only the first invalid structured field", async () => {
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={vi.fn()} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Correction." } });
    fireEvent.click(screen.getByRole("button", { name: "修改 Modify" }));
    fireEvent.change(screen.getByLabelText("单位 Unit"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "提交修改 Submit modification" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("单位");
    expect(screen.getByLabelText("单位 Unit")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("单位 Unit")).toHaveFocus();
    expect(screen.getByLabelText("谓词 Predicate")).not.toHaveAttribute("aria-invalid");
  });

  it("announces mutation progress and exposes busy state without leaking input", async () => {
    const pending = deferred<void>();
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={() => pending.promise} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Verified." } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    expect(screen.getByRole("form")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("正在提交审核… Submitting review…");
    expect(screen.getByRole("button", { name: "正在提交审核… Submitting review…" })).toBeDisabled();
    await act(async () => pending.resolve());
  });

  it("uses distinct live and button progress copy for Fact promotion", async () => {
    const pending = deferred<void>();
    render(<CandidateReviewForm candidate={candidateDetailFixture({ status: "accepted" })} sessionAvailable onReview={vi.fn()} onPromote={() => pending.promise} onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "晋升事实 Promote Fact" }));
    expect(screen.getByRole("status")).toHaveTextContent("正在晋升事实… Promoting Fact…");
    expect(screen.getByRole("button", { name: "正在晋升事实… Promoting Fact…" })).toBeDisabled();
    await act(async () => pending.resolve());
  });

  it("reports unsaved edits and clears dirty state only after a successful submit", async () => {
    const pending = deferred<void>();
    const onDirtyChange = vi.fn();
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={() => pending.promise} onPromote={vi.fn()} onRefresh={vi.fn()} onDirtyChange={onDirtyChange} />);
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Unsaved" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    expect(onDirtyChange).not.toHaveBeenCalledWith(false);
    await act(async () => pending.resolve());
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ["拒绝 Reject", "reject"],
    ["暂缓 Defer", "defer"]
  ] as const)("submits %s without optimistic success", async (label, action) => {
    const pending = deferred<void>();
    const onReview = vi.fn(() => pending.promise);
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={onReview} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Needs evidence." } });
    const button = screen.getByRole("button", { name: label });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("审核已提交 Review recorded")).not.toBeInTheDocument();
    pending.resolve();
    expect(await screen.findByText("审核已提交 Review recorded")).toBeInTheDocument();
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ action }));
  });

  it("disables every mutation without a valid session and explains why", () => {
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable={false} onReview={vi.fn()} onPromote={vi.fn()} onRefresh={vi.fn()} />);
    expect(screen.getByText("缺少本地会话，审核操作已停用 Session required")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "接受 Accept" })).toBeDisabled();
  });

  it.each([
    [new ResearchApiError("server", "STALE_STATE"), "研究状态已变化，请刷新后重试", true],
    [new ResearchApiError("recovery", "RECOVERY_REQUIRED"), "研究状态需要恢复，所有写操作已锁定", false],
    [new ResearchApiError("server", "DOMAIN_REJECTED"), "该操作未通过研究规则校验", false],
    [new ResearchApiError("server", "SESSION_INVALID"), "本地会话无效，请重新启动控制台", false]
  ] as const)("renders bounded mutation failures without clearing the form", async (error, message, refresh) => {
    const onReview = vi.fn(async () => { throw error; });
    const onRefresh = vi.fn();
    render(<CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={onReview} onPromote={vi.fn()} onRefresh={onRefresh} />);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Keep this input." } });
    fireEvent.click(screen.getByRole("button", { name: "接受 Accept" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByLabelText("审核理由 Reason")).toHaveValue("Keep this input.");
    if (refresh) {
      fireEvent.click(screen.getByRole("button", { name: "刷新候选 Refresh" }));
      expect(onRefresh).toHaveBeenCalledTimes(1);
    }
  });

  it("offers Fact promotion only for reviewed, unpromoted candidates", async () => {
    const candidate = candidateDetailFixture({ status: "accepted", version: 2, currentHash: "b".repeat(64) });
    const onPromote = vi.fn(async () => undefined);
    render(<CandidateReviewForm candidate={candidate} sessionAvailable onReview={vi.fn()} onPromote={onPromote} onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "晋升事实 Promote Fact" }));
    await waitFor(() => expect(onPromote).toHaveBeenCalledWith({ expectedVersion: 2, expectedHash: "b".repeat(64) }));
  });

  it("releases busy state and reports completion after StrictMode replays lifecycle effects", async () => {
    const pending = deferred<void>();
    const onReview = vi.fn(() => pending.promise);
    render(<StrictMode><CandidateReviewForm candidate={candidateDetailFixture()} sessionAvailable onReview={onReview} onPromote={vi.fn()} onRefresh={vi.fn()} /></StrictMode>);
    fireEvent.change(screen.getByLabelText("审核人 Reviewer"), { target: { value: "owner" } });
    fireEvent.change(screen.getByLabelText("审核理由 Reason"), { target: { value: "Verified." } });
    const accept = screen.getByRole("button", { name: "接受 Accept" });
    fireEvent.click(accept);
    expect(accept).toBeDisabled();
    await act(async () => pending.resolve());
    expect(await screen.findByText("审核已提交 Review recorded")).toBeInTheDocument();
    expect(accept).not.toBeDisabled();
  });
});
