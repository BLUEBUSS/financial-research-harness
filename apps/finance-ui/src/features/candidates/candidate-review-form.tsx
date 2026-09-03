import { useEffect, useRef, useState } from "react";
import {
  CandidateReplacementSchema,
  ResearchApiError,
  type CandidateDetail,
  type CandidateReviewRequest,
  type CandidateReplacement
} from "../../lib/api";

type ReviewAction = Exclude<CandidateReviewRequest["action"], "modify">;

interface CandidateReviewFormProps {
  candidate: CandidateDetail;
  sessionAvailable: boolean;
  recoveryLocked?: boolean;
  mutationLocked?: boolean;
  onReview: (request: CandidateReviewRequest) => Promise<void>;
  onPromote: (request: { expectedVersion: number; expectedHash: string }) => Promise<void>;
  onRefresh: () => void;
  onRecoveryLock?: () => void;
}

function mutationMessage(error: unknown): { text: string; refresh: boolean; recovery: boolean } {
  if (!(error instanceof ResearchApiError)) return { text: "本地接口未完成操作 Mutation failed", refresh: false, recovery: false };
  if (error.code === "STALE_STATE") return { text: "研究状态已变化，请刷新后重试", refresh: true, recovery: false };
  if (error.kind === "recovery" || error.code === "RECOVERY_REQUIRED" || error.code === "INTEGRITY_CHECK_FAILED") {
    return { text: "研究状态需要恢复，所有写操作已锁定", refresh: false, recovery: true };
  }
  if (error.code === "DOMAIN_REJECTED" || error.code === "INVALID_INPUT") return { text: "该操作未通过研究规则校验", refresh: false, recovery: false };
  if (error.code === "SESSION_REQUIRED" || error.code === "SESSION_INVALID" || error.code === "ORIGIN_FORBIDDEN") {
    return { text: "本地会话无效，请重新启动控制台", refresh: false, recovery: false };
  }
  return { text: "本地接口未完成操作 Mutation failed", refresh: false, recovery: false };
}

function structuredReplacement(form: HTMLFormElement): CandidateReplacement | undefined {
  const data = new FormData(form);
  const advanced = String(data.get("advancedReplacement") ?? "").trim();
  if (advanced) {
    try {
      const parsed = CandidateReplacementSchema.safeParse(JSON.parse(advanced));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
  const optional = (name: string) => String(data.get(name) ?? "").trim() || undefined;
  const value = {
    subjectEntityId: optional("subjectEntityId"),
    predicate: optional("predicate"),
    value: optional("value"),
    unit: optional("unit"),
    period: optional("period"),
    excerpt: optional("excerpt")
  };
  const parsed = CandidateReplacementSchema.safeParse(Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)));
  return parsed.success ? parsed.data : undefined;
}

export function CandidateReviewForm({
  candidate,
  sessionAvailable,
  recoveryLocked = false,
  mutationLocked = false,
  onReview,
  onPromote,
  onRefresh,
  onRecoveryLock
}: CandidateReviewFormProps) {
  const [modifyOpen, setModifyOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; kind: "error" | "success"; refresh?: boolean }>();
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const mutationsDisabled = !sessionAvailable || recoveryLocked || mutationLocked || busy;
  const reviewable = candidate.status === "pending_review" || candidate.status === "deferred";
  const promotable = (candidate.status === "accepted" || candidate.status === "modified") && !candidate.promotedFactId;

  const begin = () => {
    if (busyRef.current || mutationsDisabled) return false;
    busyRef.current = true;
    setBusy(true);
    setNotice(undefined);
    return true;
  };
  const finish = () => {
    busyRef.current = false;
    if (mounted.current) setBusy(false);
  };
  const common = () => {
    const form = formRef.current;
    if (!form) return undefined;
    const data = new FormData(form);
    const reviewer = String(data.get("reviewer") ?? "").trim();
    const reason = String(data.get("reason") ?? "").trim();
    if (!reviewer || reviewer.length > 128 || !reason || reason.length > 2_000) {
      setNotice({ kind: "error", text: "请填写审核人和理由，且不得超过字段上限" });
      return undefined;
    }
    return { reviewer, reason, expectedVersion: candidate.version, expectedHash: candidate.currentHash };
  };

  const submitReview = async (action: ReviewAction | "modify") => {
    const base = common();
    if (!base || !begin()) return;
    let request: CandidateReviewRequest;
    if (action === "modify") {
      const replacement = formRef.current ? structuredReplacement(formRef.current) : undefined;
      if (!replacement) {
        finish();
        if (mounted.current) setNotice({ kind: "error", text: "Replacement JSON 仅允许结构化事实字段，且必须包含至少一个有效字段" });
        return;
      }
      request = { action, ...base, replacement };
    } else {
      request = { action, ...base };
    }
    try {
      await onReview(request);
      if (mounted.current) setNotice({ kind: "success", text: "审核已提交 Review recorded" });
    } catch (error) {
      const message = mutationMessage(error);
      if (message.recovery) onRecoveryLock?.();
      if (mounted.current) setNotice({ kind: "error", text: message.text, refresh: message.refresh });
    } finally {
      finish();
    }
  };

  const submitPromotion = async () => {
    if (!begin()) return;
    try {
      await onPromote({ expectedVersion: candidate.version, expectedHash: candidate.currentHash });
      if (mounted.current) setNotice({ kind: "success", text: "事实已晋升 Fact promoted" });
    } catch (error) {
      const message = mutationMessage(error);
      if (message.recovery) onRecoveryLock?.();
      if (mounted.current) setNotice({ kind: "error", text: message.text, refresh: message.refresh });
    } finally {
      finish();
    }
  };

  return (
    <form ref={formRef} className="candidate-review-form" onSubmit={(event) => event.preventDefault()}>
      <fieldset disabled={busy || recoveryLocked}>
        <legend>人工审核 Human review</legend>
        {!sessionAvailable ? <p className="session-warning">缺少本地会话，审核操作已停用 Session required</p> : null}
        {recoveryLocked ? <p className="recovery-banner">研究状态需要恢复，所有写操作已锁定 Recovery required</p> : null}
        {mutationLocked ? <p className="mutation-pending">该候选已有操作正在提交 Mutation in progress</p> : null}
        {reviewable ? (
          <>
            <div className="reviewer-grid">
              <label>审核人 Reviewer<input name="reviewer" maxLength={128} autoComplete="off" /></label>
              <label>审核理由 Reason<textarea name="reason" required maxLength={2_000} rows={3} /></label>
            </div>
            {modifyOpen ? (
              <div className="modify-panel">
                <div className="modify-grid">
                  <label>主体 Entity<input name="subjectEntityId" maxLength={128} defaultValue={candidate.subjectEntityId} /></label>
                  <label>谓词 Predicate<input name="predicate" maxLength={2_000} defaultValue={candidate.predicate} /></label>
                  <label>数值 Value<input name="value" maxLength={2_000} defaultValue={candidate.value} /></label>
                  <label>单位 Unit<input name="unit" maxLength={2_000} defaultValue={candidate.unit} /></label>
                  <label>期间 Period<input name="period" maxLength={2_000} defaultValue={candidate.period} /></label>
                  <label className="excerpt-field">摘录 Excerpt<textarea name="excerpt" maxLength={600} rows={3} defaultValue={candidate.excerpt} /></label>
                </div>
                <details className="advanced-json">
                  <summary>高级 JSON Advanced JSON</summary>
                  <p>仅生成 replacement；provenance、locator 与 hash 不可编辑。</p>
                  <label>Replacement JSON<textarea name="advancedReplacement" rows={5} maxLength={12_000} spellCheck={false} /></label>
                </details>
              </div>
            ) : null}
            <div className="review-actions">
              <button type="button" disabled={mutationsDisabled} onClick={() => void submitReview("accept")}>接受 Accept</button>
              <button type="button" disabled={mutationsDisabled} onClick={() => setModifyOpen(true)}>修改 Modify</button>
              <button type="button" disabled={mutationsDisabled} onClick={() => void submitReview("reject")}>拒绝 Reject</button>
              {candidate.status === "pending_review" ? <button type="button" disabled={mutationsDisabled} onClick={() => void submitReview("defer")}>暂缓 Defer</button> : null}
              {modifyOpen ? <button type="button" className="primary-action" disabled={mutationsDisabled} onClick={() => void submitReview("modify")}>提交修改 Submit modification</button> : null}
            </div>
          </>
        ) : null}
        {promotable ? (
          <div className="promotion-block">
            <p>审核状态允许将该候选写入 Verified Facts。</p>
            <button type="button" className="primary-action" disabled={mutationsDisabled} onClick={() => void submitPromotion()}>晋升事实 Promote Fact</button>
          </div>
        ) : null}
        {!reviewable && !promotable ? <p className="final-state">该候选没有可用的重复操作 No repeat action</p> : null}
      </fieldset>
      {notice ? (
        <div className={`mutation-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"} tabIndex={-1}>
          <span>{notice.text}</span>
          {notice.refresh ? <button type="button" onClick={onRefresh}>刷新候选 Refresh</button> : null}
        </div>
      ) : null}
    </form>
  );
}
