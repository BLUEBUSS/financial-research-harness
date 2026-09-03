import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import {
  approveInitialBaseline,
  getBaselineCandidate,
  ResearchApiError,
  type BaselineCandidateView,
  type InitialBaselineApprovalResult,
  type ProjectOverview
} from "../../lib/api";
import { useBeforeUnloadGuard } from "../../lib/use-unsaved-changes";

interface BaselineConfirmationProps {
  project: ProjectOverview;
  sessionAvailable: boolean;
  onProjectRefresh: () => Promise<ProjectOverview>;
  onDirtyChange?: (dirty: boolean) => void;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; view: BaselineCandidateView }
  | { kind: "error"; error: ResearchApiError };

type FieldName = "claims" | "acknowledgement" | "reviewer" | "reason";
type FieldErrors = Partial<Record<FieldName, string>>;

function asApiError(error: unknown): ResearchApiError {
  return error instanceof ResearchApiError ? error : new ResearchApiError("invalid-response", "INVALID_RESPONSE");
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function mutationMessage(error: unknown): { text: string; refresh?: boolean; recovery?: boolean } {
  if (!(error instanceof ResearchApiError)) return { text: "本地接口未完成审批 Baseline approval failed" };
  if (error.code === "STALE_STATE") return { text: "Baseline 或 Claim 已变化，请刷新后重试", refresh: true };
  if (error.kind === "recovery" || error.code === "RECOVERY_REQUIRED" || error.code === "INTEGRITY_CHECK_FAILED") {
    return { text: "研究状态需要恢复，Baseline 审批已锁定", recovery: true };
  }
  if (error.code === "DOMAIN_REJECTED" || error.code === "INVALID_INPUT") return { text: "审批未通过研究规则校验" };
  if (error.code === "SESSION_REQUIRED" || error.code === "SESSION_INVALID" || error.code === "ORIGIN_FORBIDDEN") {
    return { text: "本地会话无效，请重新启动控制台" };
  }
  if (error.kind === "disconnected") return { text: "本地 Research API 连接中断" };
  return { text: "本地接口未完成审批 Baseline approval failed" };
}

function checkedAssociation(project: ProjectOverview, view: Exclude<BaselineCandidateView, { state: "none" }>) {
  if (view.state === "candidate") {
    if (project.project.acceptedBaselineId !== undefined || project.acceptedBaseline !== undefined) return undefined;
  } else {
    const overviewBaseline = project.acceptedBaseline;
    if (project.project.acceptedBaselineId !== view.accepted.id
      || !overviewBaseline
      || overviewBaseline.id !== view.accepted.id
      || overviewBaseline.acceptedAt !== view.accepted.acceptedAt
      || overviewBaseline.pointer !== view.accepted.pointer
      || overviewBaseline.counts.claims !== view.accepted.counts.claims
      || overviewBaseline.counts.facts !== view.accepted.counts.facts
      || overviewBaseline.counts.relationships !== view.accepted.counts.relationships
      || overviewBaseline.counts.watchpoints !== view.accepted.counts.watchpoints) return undefined;
  }
  const claims = new Map<string, ProjectOverview["claims"][number]>();
  for (const claim of project.claims) {
    if (claims.has(claim.id)) return undefined;
    claims.set(claim.id, claim);
  }
  if (view.candidate.counts.claims !== view.claimBindings.length || claims.size !== view.claimBindings.length) return undefined;
  const joined = view.claimBindings.map((binding) => {
    const claim = claims.get(binding.claimId);
    if (!claim
      || claim.version !== binding.currentVersion
      || claim.status !== binding.currentStatus
      || claim.evidenceStrength !== binding.evidenceStrength
      || claim.currentHash !== binding.currentHash
      || claim.pointer !== binding.pointer) return undefined;
    if (view.state === "candidate" && binding.acceptedVersion !== undefined) return undefined;
    if (view.state === "accepted") {
      if (binding.acceptedVersion === undefined
        || view.accepted.claimVersions[binding.claimId] !== binding.acceptedVersion) return undefined;
    }
    return { binding, claim };
  });
  if (joined.some((item) => item === undefined)) return undefined;
  if (new Set(view.claimBindings.map((binding) => binding.claimId)).size !== view.claimBindings.length) return undefined;
  return joined as Array<{ binding: (typeof view.claimBindings)[number]; claim: ProjectOverview["claims"][number] }>;
}

function candidateConfirmationFingerprint(view: BaselineCandidateView): string | undefined {
  if (view.state !== "candidate") return undefined;
  return JSON.stringify({
    candidateId: view.candidate.id,
    candidateHash: view.candidate.candidateHash,
    bindings: [...view.claimBindings]
      .sort((left, right) => left.claimId === right.claimId ? 0 : left.claimId < right.claimId ? -1 : 1)
      .map((binding) => ({
        claimId: binding.claimId,
        candidateVersion: binding.candidateVersion,
        candidateHash: binding.candidateHash,
        currentVersion: binding.currentVersion,
        currentHash: binding.currentHash,
        currentStatus: binding.currentStatus,
        evidenceStrength: binding.evidenceStrength,
        pointer: binding.pointer
      }))
  });
}

function claimSnapshotDiverged(item: NonNullable<ReturnType<typeof checkedAssociation>>[number]): boolean {
  const snapshot = item.binding.acceptedSnapshot;
  if (!snapshot) return false;
  const current = item.claim;
  return current.currentHash !== snapshot.hash
    || current.version !== snapshot.version
    || current.status !== snapshot.status
    || current.evidenceStrength !== snapshot.evidenceStrength
    || current.title !== snapshot.title
    || current.statement !== snapshot.statement
    || JSON.stringify(current.openQuestions) !== JSON.stringify(snapshot.openQuestions)
    || JSON.stringify(current.invalidationConditions) !== JSON.stringify(snapshot.invalidationConditions);
}

function CountLedger({ counts }: { counts: { claims: number; facts: number; relationships: number; watchpoints: number } }) {
  return (
    <dl className="baseline-counts">
      <div aria-label={`Claims: ${counts.claims}`}><dt>Claims</dt><dd>{counts.claims}</dd></div>
      <div aria-label={`Facts: ${counts.facts}`}><dt>Facts</dt><dd>{counts.facts}</dd></div>
      <div aria-label={`Relationships: ${counts.relationships}`}><dt>Relations</dt><dd>{counts.relationships}</dd></div>
      <div aria-label={`Watchpoints: ${counts.watchpoints}`}><dt>Watchpoints</dt><dd>{counts.watchpoints}</dd></div>
    </dl>
  );
}

function Trace({ label, value }: { label: string; value: string }) {
  return <div className="baseline-trace"><dt>{label}</dt><dd className="tabular-value bounded-copy">{value}</dd></div>;
}

function ClaimRecord({
  item,
  selectable,
  checked,
  onChecked,
  error,
  inputRef,
  inputDescribedBy
}: {
  item: NonNullable<ReturnType<typeof checkedAssociation>>[number];
  selectable: boolean;
  checked?: boolean;
  onChecked?: (checked: boolean) => void;
  error?: string;
  inputRef?: Ref<HTMLInputElement>;
  inputDescribedBy?: string;
}) {
  const { claim, binding } = item;
  const acceptedSnapshot = binding.acceptedSnapshot;
  const displayed = acceptedSnapshot ?? claim;
  return (
    <fieldset className="baseline-claim-record" aria-label={`${displayed.title} Claim`}>
      <legend>
        {selectable ? (
          <label className="claim-confirmation">
            <input
              ref={inputRef}
              type="checkbox"
              aria-label={`确认 Claim ${claim.id}`}
              checked={checked}
              onChange={(event) => onChecked?.(event.currentTarget.checked)}
              aria-invalid={error ? true : undefined}
              aria-describedby={inputDescribedBy}
            />
            <span>确认纳入 Confirm Claim</span>
          </label>
        ) : <span className={acceptedSnapshot ? "accepted-mark" : "stale-mark"}>{acceptedSnapshot ? "已纳入 Accepted Claim" : "已过期 Stale Claim"}</span>}
      </legend>
      <div className="claim-record-heading">
        <div className="claim-record-copy"><span className="folio">{claim.id}</span><h2 className="bounded-copy">{displayed.title}</h2></div>
        <div className="claim-state-stack">
          <span className={`status-badge status-${displayed.status}`}>{displayed.status}</span>
          <span className={`evidence-badge evidence-${displayed.evidenceStrength}`}>{displayed.evidenceStrength}</span>
        </div>
      </div>
      <p className="claim-statement bounded-copy">{displayed.statement}</p>
      <dl className="claim-binding-ledger">
        <Trace label="Candidate version" value={`v${binding.candidateVersion}`} />
        <Trace label="Candidate hash" value={binding.candidateHash} />
        {acceptedSnapshot ? <><Trace label="Accepted version" value={`v${acceptedSnapshot.version}`} /><Trace label="Accepted hash" value={acceptedSnapshot.hash} /></> : <><Trace label="Current version" value={`v${binding.currentVersion}`} /><Trace label="Current hash" value={binding.currentHash} /><Trace label="Pointer" value={binding.pointer} /></>}
      </dl>
      <div className="claim-questions">
        <div><h3>待回答 Open questions</h3>{displayed.openQuestions.length ? <ul>{displayed.openQuestions.map((question) => <li className="bounded-copy" key={question}>{question}</li>)}</ul> : <p>无 None</p>}</div>
        <div><h3>失效条件 Invalidation</h3>{displayed.invalidationConditions.length ? <ul>{displayed.invalidationConditions.map((condition) => <li className="bounded-copy" key={condition}>{condition}</li>)}</ul> : <p>无 None</p>}</div>
      </div>
    </fieldset>
  );
}

function ReadFailure({ error, retry }: { error: ResearchApiError; retry: () => void }) {
  const recovery = error.kind === "recovery";
  const text = error.kind === "disconnected"
    ? "本地 Research API 连接中断 Disconnected"
    : recovery
      ? "研究状态需要恢复 Recovery required"
      : error.kind === "invalid-response"
        ? "Baseline 数据不一致，已停止解释 Invalid response"
        : "Baseline 暂不可用 Data unavailable";
  return (
    <div className={`baseline-failure ${recovery ? "is-recovery" : ""}`} role="alert">
      <strong>{text}</strong>
      <code>{error.code}</code>
      {error.pointer ? <code>{error.pointer}</code> : null}
      {!recovery ? <button type="button" onClick={retry}>刷新 Baseline Refresh</button> : null}
    </div>
  );
}

export function BaselineConfirmation({ project, sessionAvailable, onProjectRefresh, onDirtyChange }: BaselineConfirmationProps) {
  const [projectSnapshot, setProjectSnapshot] = useState(project);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selectedClaims, setSelectedClaims] = useState<ReadonlySet<string>>(() => new Set());
  const [acknowledged, setAcknowledged] = useState(false);
  const [reviewer, setReviewer] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [recoveryLocked, setRecoveryLocked] = useState(false);
  const [snapshotChanged, setSnapshotChanged] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string; refresh?: boolean; result?: InitialBaselineApprovalResult }>();
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const dirtyRef = useRef(false);
  const firstClaimRef = useRef<HTMLInputElement>(null);
  const acknowledgementRef = useRef<HTMLInputElement>(null);
  const reviewerRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const refreshGeneration = useRef(0);
  const refreshController = useRef<AbortController | undefined>(undefined);
  const confirmationFingerprint = useRef<string | undefined>(undefined);
  useBeforeUnloadGuard(dirtyRef);

  const updateDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    onDirtyChange?.(dirty);
  }, [onDirtyChange]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      refreshController.current?.abort();
    };
  }, []);

  useEffect(() => {
    setProjectSnapshot(project);
  }, [project]);

  useEffect(() => {
    const discard = () => {
      setSelectedClaims(new Set());
      setAcknowledged(false);
      setReviewer("");
      setReason("");
      setErrors({});
      setSnapshotChanged(false);
      updateDirty(false);
    };
    window.addEventListener("research-route-discard", discard);
    return () => window.removeEventListener("research-route-discard", discard);
  }, [updateDirty]);

  useEffect(() => {
    const generation = ++refreshGeneration.current;
    const controller = new AbortController();
    refreshController.current = controller;
    setState({ kind: "loading" });
    void getBaselineCandidate(controller.signal).then(
      (view) => {
        if (!controller.signal.aborted && mounted.current && refreshGeneration.current === generation) {
          confirmationFingerprint.current = candidateConfirmationFingerprint(view);
          setState({ kind: "ready", view });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error) || !mounted.current || refreshGeneration.current !== generation) return;
        const apiError = asApiError(error);
        if (apiError.kind === "recovery") setRecoveryLocked(true);
        setState({ kind: "error", error: apiError });
      }
    );
    return () => controller.abort();
  }, []);

  const refreshBoth = useCallback(async (preserveNotice = false) => {
    const generation = ++refreshGeneration.current;
    refreshController.current?.abort();
    const controller = new AbortController();
    refreshController.current = controller;
    if (mounted.current) {
      setState({ kind: "loading" });
      if (!preserveNotice) setNotice(undefined);
    }
    const [baselineResult, projectResult] = await Promise.allSettled([
      getBaselineCandidate(controller.signal),
      onProjectRefresh()
    ]);
    if (!mounted.current || controller.signal.aborted || refreshGeneration.current !== generation) return;
    const failure = projectResult.status === "rejected"
      ? projectResult.reason
      : baselineResult.status === "rejected"
        ? baselineResult.reason
        : undefined;
    if (failure !== undefined) {
      const apiError = asApiError(failure);
      if (apiError.kind === "recovery") setRecoveryLocked(true);
      setState({ kind: "error", error: apiError });
      return;
    }
    if (baselineResult.status !== "fulfilled" || projectResult.status !== "fulfilled") return;
    const nextFingerprint = candidateConfirmationFingerprint(baselineResult.value);
    if (confirmationFingerprint.current !== undefined && confirmationFingerprint.current !== nextFingerprint) {
      setSelectedClaims(new Set());
      setAcknowledged(false);
      setErrors((current) => ({ ...current, claims: undefined, acknowledgement: undefined }));
      setSnapshotChanged(nextFingerprint !== undefined);
    }
    confirmationFingerprint.current = nextFingerprint;
    setProjectSnapshot(projectResult.value);
    setState({ kind: "ready", view: baselineResult.value });
    setRecoveryLocked(false);
  }, [onProjectRefresh]);

  const view = state.kind === "ready" ? state.view : undefined;
  const association = useMemo(() => {
    if (!view || view.state === "none") return undefined;
    return checkedAssociation(projectSnapshot, view);
  }, [projectSnapshot, view]);
  const noneMismatch = view?.state === "none" && (projectSnapshot.project.acceptedBaselineId !== undefined || projectSnapshot.acceptedBaseline !== undefined);
  const staleClaimIds = view?.state === "candidate" ? view.claimBindings.filter((binding) => !binding.candidateCurrent).map((binding) => binding.claimId) : [];
  const divergences = view?.state === "accepted" && association ? association.filter(claimSnapshotDiverged) : [];

  const formChanged = () => updateDirty(true);
  const toggleClaim = (claimId: string, checked: boolean) => {
    setSelectedClaims((current) => {
      const next = new Set(current);
      if (checked) next.add(claimId); else next.delete(claimId);
      return next;
    });
    setErrors((current) => ({ ...current, claims: undefined }));
    formChanged();
  };

  const submit = async () => {
    if (busyRef.current || recoveryLocked || !sessionAvailable || !association || !view || view.state !== "candidate" || !view.approvable) return;
    const nextErrors: FieldErrors = {};
    if (selectedClaims.size !== association.length || association.some(({ binding }) => !selectedClaims.has(binding.claimId))) nextErrors.claims = "请确认全部 Claims";
    if (!acknowledged) nextErrors.acknowledgement = "必须确认证据强度不会自动提高";
    const cleanReviewer = reviewer.trim();
    const cleanReason = reason.trim();
    if (!cleanReviewer || cleanReviewer.length > 128) nextErrors.reviewer = "审核人必填且不得超过 128 字符";
    if (!cleanReason || cleanReason.length > 2_000) nextErrors.reason = "审核理由必填且不得超过 2000 字符";
    setErrors(nextErrors);
    const firstError = (["claims", "acknowledgement", "reviewer", "reason"] as const).find((field) => nextErrors[field]);
    if (firstError) {
      ({ claims: firstClaimRef, acknowledgement: acknowledgementRef, reviewer: reviewerRef, reason: reasonRef }[firstError].current)?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await approveInitialBaseline(view.candidate.id, {
        expectedCandidateHash: view.candidate.candidateHash,
        claimApprovals: association.map(({ binding }) => ({
          claimId: binding.claimId,
          expectedVersion: binding.currentVersion,
          expectedClaimHash: binding.currentHash,
          expectedEvidenceStrength: binding.evidenceStrength
        })),
        reviewer: cleanReviewer,
        reason: cleanReason
      });
      updateDirty(false);
      setSnapshotChanged(false);
      if (!mounted.current) {
        await onProjectRefresh();
        return;
      }
      setNotice({ kind: "success", text: "Baseline 已接纳 Approval committed", result });
      await refreshBoth(true);
    } catch (error) {
      const message = mutationMessage(error);
      if (message.recovery) setRecoveryLocked(true);
      if (mounted.current) setNotice({ kind: "error", text: message.text, refresh: message.refresh });
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <section className="page-section baseline-page" aria-labelledby="baseline-title" aria-busy={state.kind === "loading" || busy}>
      <div className="section-heading baseline-heading">
        <div><span className="folio">03 / CONTROLLED SNAPSHOT</span><h1 id="baseline-title">基线 <em>Baseline</em></h1></div>
        <p>Baseline 是经明确确认的研究快照。激活工作假设不会自动提高证据强度。</p>
      </div>
      {state.kind === "loading" ? <div className="baseline-loading" role="status" aria-live="polite">正在核对 Baseline… Verifying snapshot…</div> : null}
      {state.kind === "error" ? <ReadFailure error={state.error} retry={() => { void refreshBoth(); }} /> : null}
      {view?.state === "none" && !noneMismatch ? (
        <div className="baseline-none"><span className="register-seal seal-empty">NONE</span><strong>尚无 Baseline candidate</strong><p>当前没有可供确认的研究快照。此状态不代表已建立或已接纳 Baseline。</p><button className="baseline-refresh" type="button" onClick={() => { void refreshBoth(); }}>刷新 Baseline Refresh</button></div>
      ) : null}
      {noneMismatch ? <div className="baseline-failure" role="alert"><strong>Baseline 数据不一致，已停止解释</strong><p>项目总览与 Baseline 状态未能精确关联。</p></div> : null}
      {view && view.state !== "none" && !association ? (
        <div className="baseline-failure" role="alert"><strong>Baseline 数据不一致，已停止解释</strong><p>Claim ID、版本、状态、证据强度或 pointer 未能与项目总览精确关联。</p></div>
      ) : null}
      {view && view.state !== "none" && association ? (
        <>
          <article className={`baseline-snapshot ${view.state === "accepted" ? "is-accepted" : "is-candidate"}`}>
            <div className="baseline-snapshot-heading">
              <div><span className={`register-seal ${view.state === "accepted" ? "seal-accepted" : "seal-candidate"}`}>{view.state === "accepted" ? "已接纳 Accepted" : "待确认 Candidate"}</span><h2>{view.candidate.id}</h2></div>
              <CountLedger counts={view.state === "accepted" ? view.accepted.counts : view.candidate.counts} />
            </div>
            <dl className="baseline-metadata">
              <Trace label="Candidate hash" value={view.candidate.candidateHash} />
              <Trace label="Built at" value={view.candidate.builtAt} />
              <Trace label="Candidate pointer" value={view.candidate.pointer} />
              {view.state === "accepted" ? <><Trace label="Accepted at" value={view.accepted.acceptedAt} /><Trace label="Accepted pointer" value={view.accepted.pointer} /></> : null}
            </dl>
          </article>
          {snapshotChanged && view.state === "candidate" ? <p className="snapshot-changed" role="status" aria-live="polite">研究快照已变化，请重新逐条确认</p> : null}
          {view.state === "candidate" && !view.approvable ? (
            <>
              <div className="baseline-stale" role="alert">
                <strong>Baseline candidate 已过期</strong>
                <p>Stale Claims: <span className="bounded-copy">{staleClaimIds.join(", ")}</span></p>
                <p>返回 Agent 重新构建 Baseline candidate。</p>
              </div>
              <div className="baseline-claims">
                {association.map((item) => <ClaimRecord key={item.binding.claimId} item={item} selectable={false} />)}
              </div>
            </>
          ) : view.state === "candidate" ? (
            <fieldset className="baseline-claim-group" aria-describedby={`baseline-claims-description${errors.claims ? " baseline-claims-error" : ""}`}>
              <legend>逐条确认 Claims</legend>
              <p id="baseline-claims-description">每条 Claim 必须单独确认后才能激活。</p>
              {errors.claims ? <p className="field-error" id="baseline-claims-error">{errors.claims}</p> : null}
              <div className="baseline-claims">
                {association.map((item, index) => <ClaimRecord key={item.binding.claimId} item={item} selectable checked={selectedClaims.has(item.binding.claimId)} onChecked={(checked) => toggleClaim(item.binding.claimId, checked)} error={errors.claims} inputRef={index === 0 ? firstClaimRef : undefined} inputDescribedBy={`baseline-claims-description${errors.claims ? " baseline-claims-error" : ""}`} />)}
              </div>
            </fieldset>
          ) : (
            <div className="baseline-claims">
              {association.map((item) => <ClaimRecord key={item.binding.claimId} item={item} selectable={false} />)}
            </div>
          )}
          {view.state === "accepted" && divergences.length > 0 ? (
            <section className="current-divergence" aria-labelledby="current-divergence-title">
              <div><span className="folio">CURRENT / NOT ACCEPTED</span><h2 id="current-divergence-title">当前状态变化 <em>Current divergence</em></h2></div>
              <p>以下字段来自当前 Claim，不属于已接纳历史快照。</p>
              <div className="current-divergence-list">
                {divergences.map(({ binding, claim }) => (
                  <article key={binding.claimId} className="current-divergence-card">
                    <div className="claim-record-heading">
                      <div className="claim-record-copy"><span className="folio">{binding.claimId}</span><h3 className="bounded-copy">{claim.title}</h3></div>
                      <div className="claim-state-stack"><span className={`status-badge status-${claim.status}`}>{claim.status}</span><span className={`evidence-badge evidence-${claim.evidenceStrength}`}>{claim.evidenceStrength}</span></div>
                    </div>
                    <p className="bounded-copy current-statement">{claim.statement}</p>
                    <dl className="claim-binding-ledger"><Trace label="Current version" value={`v${claim.version}`} /><Trace label="Current hash" value={claim.currentHash} /><Trace label="Pointer" value={claim.pointer} /></dl>
                    <div className="claim-questions">
                      <div><h3>当前问题 Current questions</h3>{claim.openQuestions.length ? <ul>{claim.openQuestions.map((question) => <li className="bounded-copy" key={question}>{question}</li>)}</ul> : <p>无 None</p>}</div>
                      <div><h3>当前失效条件 Current invalidation</h3>{claim.invalidationConditions.length ? <ul>{claim.invalidationConditions.map((condition) => <li className="bounded-copy" key={condition}>{condition}</li>)}</ul> : <p>无 None</p>}</div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : null}
          {view.state === "candidate" && view.approvable ? (
            <form className="baseline-approval-form" aria-label="初始 Baseline 确认 Initial baseline approval" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
              <fieldset disabled={busy || recoveryLocked}>
                <legend>完整确认 Complete confirmation</legend>
                <label className="evidence-acknowledgement">
                  <input id="baseline-acknowledgement" ref={acknowledgementRef} type="checkbox" checked={acknowledged} onChange={(event) => { setAcknowledged(event.currentTarget.checked); setErrors((current) => ({ ...current, acknowledgement: undefined })); formChanged(); }} aria-invalid={errors.acknowledgement ? true : undefined} aria-describedby={`baseline-acknowledgement-description${errors.acknowledgement ? " baseline-acknowledgement-error" : ""}`} />
                  <span id="baseline-acknowledgement-description">我理解激活工作假设不等于提高证据强度；<strong>insufficient 仍表示证据不足</strong>。</span>
                </label>
                {errors.acknowledgement ? <small id="baseline-acknowledgement-error" className="field-error">{errors.acknowledgement}</small> : null}
                <div className="baseline-reviewer-grid">
                  <label htmlFor="baseline-reviewer">审核人 Reviewer<input id="baseline-reviewer" name="reviewer" ref={reviewerRef} value={reviewer} maxLength={128} autoComplete="off" onChange={(event) => { setReviewer(event.currentTarget.value); setErrors((current) => ({ ...current, reviewer: undefined })); formChanged(); }} aria-invalid={errors.reviewer ? true : undefined} aria-describedby={`baseline-reviewer-description${errors.reviewer ? " baseline-reviewer-error" : ""}`} /></label>
                  <small id="baseline-reviewer-description" className="screen-reader-only">记录执行本次 Baseline 审批的审核人。</small>
                  {errors.reviewer ? <small id="baseline-reviewer-error" className="field-error">{errors.reviewer}</small> : null}
                  <label htmlFor="baseline-reason">审核理由 Reason<textarea id="baseline-reason" name="reason" ref={reasonRef} value={reason} maxLength={2_000} rows={4} autoComplete="off" onChange={(event) => { setReason(event.currentTarget.value); setErrors((current) => ({ ...current, reason: undefined })); formChanged(); }} aria-invalid={errors.reason ? true : undefined} aria-describedby={`baseline-reason-description${errors.reason ? " baseline-reason-error" : ""}`} /></label>
                  <small id="baseline-reason-description" className="screen-reader-only">说明为何可以激活全部工作假设。</small>
                  {errors.reason ? <small id="baseline-reason-error" className="field-error">{errors.reason}</small> : null}
                </div>
                {!sessionAvailable ? <p className="session-warning">缺少本地会话，Baseline 审批已停用 Session required</p> : null}
                {recoveryLocked ? <p className="recovery-banner">研究状态需要恢复，Baseline 审批已锁定 Recovery required</p> : null}
                <button className="baseline-approve" type="submit" disabled={!sessionAvailable || recoveryLocked || busy}>{busy ? "正在提交… Approving…" : "确认并激活 Approve baseline"}</button>
              </fieldset>
            </form>
          ) : view.state === "accepted" ? (
            <section className="baseline-audit" aria-labelledby="baseline-audit-title">
              <div><span className="folio">IMMUTABLE APPROVAL</span><h2 id="baseline-audit-title">确认审计 Approval audit</h2></div>
              <dl>
                <Trace label="Approval ID" value={view.approval.id} />
                <Trace label="Reviewer" value={view.approval.reviewer} />
                <Trace label="Reason" value={view.approval.reason} />
                <Trace label="Approved at" value={view.approval.approvedAt} />
                <Trace label="Audit pointer" value={view.approval.auditPointer} />
                <Trace label="Journal pointer" value={view.approval.journalPointer} />
              </dl>
              <p className="evidence-caveat">insufficient 仍表示证据不足；Accepted 不代表 strong。</p>
            </section>
          ) : null}
        </>
      ) : null}
      {busy ? <p className="mutation-progress" role="status" aria-live="polite">正在提交 Baseline 审批…</p> : null}
      {notice ? (
        <div className={`mutation-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"} aria-live="polite">
          <span>{notice.text}</span>
          {notice.result ? <code>{notice.result.auditId}</code> : null}
          {notice.refresh ? <button type="button" onClick={() => { void refreshBoth(); }}>刷新 Baseline Refresh</button> : null}
        </div>
      ) : null}
    </section>
  );
}
