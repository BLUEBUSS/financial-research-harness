import { useEffect, useRef, useState } from "react";
import {
  CandidateReplacementSchema,
  ResearchApiError,
  type CandidateDetail,
  type CandidateReviewRequest,
  type CandidateReplacement
} from "../../lib/api";

type ReviewAction = Exclude<CandidateReviewRequest["action"], "modify">;
type EditableField = "subjectEntityId" | "predicate" | "value" | "unit" | "period" | "excerpt";
type ValidationField = "reviewer" | "reason" | "advancedReplacement" | EditableField;
type FieldErrors = Partial<Record<ValidationField, string>>;

const EDITABLE_FIELDS: readonly EditableField[] = ["subjectEntityId", "predicate", "value", "unit", "period", "excerpt"];
const EDITABLE_LABELS: Record<EditableField, string> = {
  subjectEntityId: "主体 Entity",
  predicate: "谓词 Predicate",
  value: "数值 Value",
  unit: "单位 Unit",
  period: "期间 Period",
  excerpt: "摘录 Excerpt"
};

interface CandidateReviewFormProps {
  candidate: CandidateDetail;
  sessionAvailable: boolean;
  recoveryLocked?: boolean;
  mutationLocked?: boolean;
  onReview: (request: CandidateReviewRequest) => Promise<void>;
  onPromote: (request: { expectedVersion: number; expectedHash: string }) => Promise<void>;
  onRefresh: () => void;
  onRecoveryLock?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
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

function semanticDiff(candidate: CandidateDetail, replacement: CandidateReplacement): CandidateReplacement | undefined {
  const candidateFields = candidate as CandidateDetail & Record<EditableField, string | undefined>;
  const changed = Object.fromEntries(
    Object.entries(replacement).filter(([key, value]) => candidateFields[key as EditableField] !== value)
  );
  const parsed = CandidateReplacementSchema.safeParse(changed);
  return parsed.success ? parsed.data : undefined;
}

function structuredReplacement(form: HTMLFormElement, candidate: CandidateDetail): {
  replacement?: CandidateReplacement;
  field?: EditableField | "advancedReplacement";
  message?: string;
} {
  const data = new FormData(form);
  const advanced = String(data.get("advancedReplacement") ?? "").trim();
  if (advanced) {
    try {
      const parsed = CandidateReplacementSchema.safeParse(JSON.parse(advanced));
      if (!parsed.success) return { field: "advancedReplacement", message: "Replacement JSON 仅允许结构化事实字段" };
      const replacement = semanticDiff(candidate, parsed.data);
      return replacement
        ? { replacement }
        : { field: "advancedReplacement", message: "修改内容必须产生语义变化" };
    } catch {
      return { field: "advancedReplacement", message: "Replacement JSON 仅允许结构化事实字段" };
    }
  }
  const optional = (name: string) => String(data.get(name) ?? "").trim() || undefined;
  const value: Record<EditableField, string | undefined> = {
    subjectEntityId: optional("subjectEntityId"),
    predicate: optional("predicate"),
    value: optional("value"),
    unit: optional("unit"),
    period: optional("period"),
    excerpt: optional("excerpt")
  };
  if (EDITABLE_FIELDS.some((field) => candidate[field] !== undefined && value[field] === undefined)) {
    const field = EDITABLE_FIELDS.find((candidateField) => candidate[candidateField] !== undefined && value[candidateField] === undefined)!;
    return { field, message: `${EDITABLE_LABELS[field]} 不能在当前协议中清空` };
  }
  const parsed = CandidateReplacementSchema.safeParse(Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)));
  if (!parsed.success) {
    const field = parsed.error.issues.map((issue) => issue.path[0]).find((item): item is EditableField => typeof item === "string" && EDITABLE_FIELDS.includes(item as EditableField)) ?? "predicate";
    return { field, message: `${EDITABLE_LABELS[field]} 无效` };
  }
  const replacement = semanticDiff(candidate, parsed.data);
  return replacement ? { replacement } : { field: "predicate", message: "修改内容必须产生语义变化" };
}

export function CandidateReviewForm({
  candidate,
  sessionAvailable,
  recoveryLocked = false,
  mutationLocked = false,
  onReview,
  onPromote,
  onRefresh,
  onRecoveryLock,
  onDirtyChange
}: CandidateReviewFormProps) {
  const [modifyOpen, setModifyOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<ReviewAction | "modify" | "promote">();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<{ text: string; kind: "error" | "success"; refresh?: boolean }>();
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const reviewerRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const mutationsDisabled = !sessionAvailable || recoveryLocked || mutationLocked || busy;
  const reviewable = candidate.status === "pending_review" || candidate.status === "deferred";
  const promotable = (candidate.status === "accepted" || candidate.status === "modified") && !candidate.promotedFactId;
  const progressText = busyAction === "promote" ? "正在晋升事实… Promoting Fact…" : "正在提交审核… Submitting review…";

  const begin = (action: ReviewAction | "modify" | "promote") => {
    if (busyRef.current || mutationsDisabled) return false;
    busyRef.current = true;
    setBusy(true);
    setBusyAction(action);
    setNotice(undefined);
    return true;
  };
  const finish = () => {
    busyRef.current = false;
    if (mounted.current) {
      setBusy(false);
      setBusyAction(undefined);
    }
  };
  const common = () => {
    const form = formRef.current;
    if (!form) return undefined;
    const data = new FormData(form);
    const reviewer = String(data.get("reviewer") ?? "").trim();
    const reason = String(data.get("reason") ?? "").trim();
    const errors: FieldErrors = {};
    if (!reviewer || reviewer.length > 128) errors.reviewer = "审核人必填且不得超过 128 字符";
    if (!reason || reason.length > 2_000) errors.reason = "审核理由必填且不得超过 2000 字符";
    if (errors.reviewer || errors.reason) {
      setFieldErrors(errors);
      setNotice({ kind: "error", text: "请填写审核人和理由，且不得超过字段上限" });
      (errors.reviewer ? reviewerRef.current : reasonRef.current)?.focus();
      return undefined;
    }
    setFieldErrors({});
    return { reviewer, reason, expectedVersion: candidate.version, expectedHash: candidate.currentHash };
  };

  const submitReview = async (action: ReviewAction | "modify") => {
    const base = common();
    if (!base) return;
    let request: CandidateReviewRequest;
    if (action === "modify") {
      const result = formRef.current ? structuredReplacement(formRef.current, candidate) : { field: "predicate" as const, message: "结构化修改字段无效" };
      if (!result.replacement) {
        const field = result.field ?? "predicate";
        setFieldErrors({ [field]: result.message ?? "结构化修改字段无效" });
        setNotice({ kind: "error", text: result.message ?? "结构化修改字段无效" });
        const target = formRef.current?.elements.namedItem(field);
        if (target instanceof HTMLElement) target.focus();
        return;
      }
      setFieldErrors({});
      request = { action, ...base, replacement: result.replacement };
    } else {
      request = { action, ...base };
    }
    if (!begin(action)) return;
    try {
      await onReview(request);
      onDirtyChange?.(false);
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
    if (!begin("promote")) return;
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
    <form ref={formRef} className="candidate-review-form" aria-label="候选审核 Candidate review" aria-busy={busy || mutationLocked} onChange={() => onDirtyChange?.(true)} onSubmit={(event) => event.preventDefault()}>
      <fieldset disabled={busy || recoveryLocked}>
        <legend>人工审核 Human review</legend>
        {!sessionAvailable ? <p className="session-warning">缺少本地会话，审核操作已停用 Session required</p> : null}
        {recoveryLocked ? <p className="recovery-banner">研究状态需要恢复，所有写操作已锁定 Recovery required</p> : null}
        {mutationLocked ? <p className="mutation-pending">该候选已有操作正在提交 Mutation in progress</p> : null}
        {reviewable ? (
          <>
            <div className="reviewer-grid">
              <label>审核人 Reviewer
                <input ref={reviewerRef} aria-label="审核人 Reviewer" name="reviewer" maxLength={128} autoComplete="off" aria-invalid={fieldErrors.reviewer ? true : undefined} aria-describedby={fieldErrors.reviewer ? "reviewer-error" : undefined} />
                {fieldErrors.reviewer ? <small id="reviewer-error" className="field-error">{fieldErrors.reviewer}</small> : null}
              </label>
              <label>审核理由 Reason
                <textarea ref={reasonRef} aria-label="审核理由 Reason" name="reason" required maxLength={2_000} rows={3} aria-invalid={fieldErrors.reason ? true : undefined} aria-describedby={fieldErrors.reason ? "reason-error" : undefined} />
                {fieldErrors.reason ? <small id="reason-error" className="field-error">{fieldErrors.reason}</small> : null}
              </label>
            </div>
            {modifyOpen ? (
              <div className="modify-panel">
                <div className="modify-grid">
                  <label>主体 Entity<input aria-label="主体 Entity" name="subjectEntityId" maxLength={128} defaultValue={candidate.subjectEntityId} aria-invalid={fieldErrors.subjectEntityId ? true : undefined} aria-describedby={fieldErrors.subjectEntityId ? "subjectEntityId-error" : undefined} />{fieldErrors.subjectEntityId ? <small id="subjectEntityId-error" className="field-error">{fieldErrors.subjectEntityId}</small> : null}</label>
                  <label>谓词 Predicate<input aria-label="谓词 Predicate" name="predicate" maxLength={2_000} defaultValue={candidate.predicate} aria-invalid={fieldErrors.predicate ? true : undefined} aria-describedby={fieldErrors.predicate ? "predicate-error" : undefined} />{fieldErrors.predicate ? <small id="predicate-error" className="field-error">{fieldErrors.predicate}</small> : null}</label>
                  <label>数值 Value<input aria-label="数值 Value" name="value" maxLength={2_000} defaultValue={candidate.value} aria-invalid={fieldErrors.value ? true : undefined} aria-describedby={fieldErrors.value ? "value-error" : undefined} />{fieldErrors.value ? <small id="value-error" className="field-error">{fieldErrors.value}</small> : null}</label>
                  <label>单位 Unit<input aria-label="单位 Unit" name="unit" maxLength={2_000} defaultValue={candidate.unit} aria-invalid={fieldErrors.unit ? true : undefined} aria-describedby={fieldErrors.unit ? "unit-error" : undefined} />{fieldErrors.unit ? <small id="unit-error" className="field-error">{fieldErrors.unit}</small> : null}</label>
                  <label>期间 Period<input aria-label="期间 Period" name="period" maxLength={2_000} defaultValue={candidate.period} aria-invalid={fieldErrors.period ? true : undefined} aria-describedby={fieldErrors.period ? "period-error" : undefined} />{fieldErrors.period ? <small id="period-error" className="field-error">{fieldErrors.period}</small> : null}</label>
                  <label className="excerpt-field">摘录 Excerpt<textarea aria-label="摘录 Excerpt" name="excerpt" maxLength={600} rows={3} defaultValue={candidate.excerpt} aria-invalid={fieldErrors.excerpt ? true : undefined} aria-describedby={fieldErrors.excerpt ? "excerpt-error" : undefined} />{fieldErrors.excerpt ? <small id="excerpt-error" className="field-error">{fieldErrors.excerpt}</small> : null}</label>
                </div>
                <details className="advanced-json">
                  <summary>高级 JSON Advanced JSON</summary>
                  <p>仅生成 replacement；provenance、locator 与 hash 不可编辑。</p>
                  <label>Replacement JSON<textarea aria-label="Replacement JSON" name="advancedReplacement" rows={5} maxLength={12_000} spellCheck={false} aria-invalid={fieldErrors.advancedReplacement ? true : undefined} aria-describedby={fieldErrors.advancedReplacement ? "advanced-replacement-error" : undefined} /></label>
                  {fieldErrors.advancedReplacement ? <small id="advanced-replacement-error" className="field-error">{fieldErrors.advancedReplacement}</small> : null}
                </details>
              </div>
            ) : null}
            <div className="review-actions">
              <button type="button" disabled={mutationsDisabled} onClick={() => void submitReview("accept")}>{busyAction === "accept" ? progressText : "接受 Accept"}</button>
              <button type="button" disabled={mutationsDisabled} onClick={() => setModifyOpen(true)}>修改 Modify</button>
              <button type="button" disabled={mutationsDisabled} onClick={() => void submitReview("reject")}>{busyAction === "reject" ? progressText : "拒绝 Reject"}</button>
              {candidate.status === "pending_review" ? <button type="button" disabled={mutationsDisabled} onClick={() => void submitReview("defer")}>{busyAction === "defer" ? progressText : "暂缓 Defer"}</button> : null}
              {modifyOpen ? <button type="button" className="primary-action" disabled={mutationsDisabled} onClick={() => void submitReview("modify")}>{busyAction === "modify" ? progressText : "提交修改 Submit modification"}</button> : null}
            </div>
          </>
        ) : null}
        {promotable ? (
          <div className="promotion-block">
            <p>审核状态允许将该候选写入 Verified Facts。</p>
            <button type="button" className="primary-action" disabled={mutationsDisabled} onClick={() => void submitPromotion()}>{busyAction === "promote" ? progressText : "晋升事实 Promote Fact"}</button>
          </div>
        ) : null}
        {!reviewable && !promotable ? <p className="final-state">该候选没有可用的重复操作 No repeat action</p> : null}
      </fieldset>
      {busy || mutationLocked ? <p className="mutation-progress" role="status" aria-live="polite">{progressText}</p> : null}
      {notice ? (
        <div className={`mutation-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"} tabIndex={-1}>
          <span>{notice.text}</span>
          {notice.refresh ? <button type="button" onClick={onRefresh}>刷新候选 Refresh</button> : null}
        </div>
      ) : null}
    </form>
  );
}
