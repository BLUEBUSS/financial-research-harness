import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getCandidate,
  getCandidates,
  CandidatePageSchema,
  promoteCandidate,
  ResearchApiError,
  reviewCandidate,
  type CandidateDetail,
  type CandidatePage,
  type CandidateReviewRequest,
  type CandidateStatus,
  type CandidateSummary,
  type ProjectOverview
} from "../../lib/api";
import { CandidateDetailPanel } from "./candidate-detail";
import { CandidateReviewForm } from "./candidate-review-form";

interface CandidateInboxProps {
  project: ProjectOverview;
  sessionAvailable: boolean;
  onEvidenceChange: (candidate: CandidateDetail | undefined, loading?: boolean) => void;
  onProjectRefresh: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

interface FilterDefinition {
  id: string;
  label: string;
  english: string;
  query: { status?: CandidateStatus; promoted?: boolean };
}

const FILTERS: readonly FilterDefinition[] = [
  { id: "all", label: "全部", english: "All", query: {} },
  { id: "pending", label: "待审核", english: "Pending", query: { status: "pending_review", promoted: false } },
  { id: "accepted", label: "已接受", english: "Accepted", query: { status: "accepted", promoted: false } },
  { id: "modified", label: "已修改", english: "Modified", query: { status: "modified", promoted: false } },
  { id: "rejected", label: "已拒绝", english: "Rejected", query: { status: "rejected", promoted: false } },
  { id: "deferred", label: "已暂缓", english: "Deferred", query: { status: "deferred", promoted: false } },
  { id: "promoted", label: "已晋升", english: "Promoted", query: { promoted: true } }
];
const SAFE_CANDIDATE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function reviewLocationFromHash(): { filterId: string; candidateId?: string; canonical: string } {
  const [route, rawQuery = ""] = window.location.hash.slice(1).split("?", 2);
  if (route !== "review") return { filterId: "all", canonical: "#review" };
  const params = new URLSearchParams(rawQuery);
  const requestedFilter = params.get("filter") ?? "all";
  const filterId = FILTERS.some((item) => item.id === requestedFilter) ? requestedFilter : "all";
  const requestedCandidate = params.get("candidate") ?? "";
  const candidateId = SAFE_CANDIDATE_ID.test(requestedCandidate) ? requestedCandidate : undefined;
  const canonicalParams = new URLSearchParams();
  if (filterId !== "all") canonicalParams.set("filter", filterId);
  if (candidateId) canonicalParams.set("candidate", candidateId);
  const query = canonicalParams.toString();
  return { filterId, ...(candidateId ? { candidateId } : {}), canonical: query ? `#review?${query}` : "#review" };
}

function writeReviewLocation(filterId: string, candidateId?: string): void {
  const params = new URLSearchParams();
  if (filterId !== "all") params.set("filter", filterId);
  if (candidateId) params.set("candidate", candidateId);
  const query = params.toString();
  const next = query ? `#review?${query}` : "#review";
  if (window.location.hash !== next) window.location.hash = next;
}

function replaceReviewLocation(filterId: string, candidateId?: string): string {
  const params = new URLSearchParams();
  if (filterId !== "all") params.set("filter", filterId);
  if (candidateId) params.set("candidate", candidateId);
  const query = params.toString();
  const next = query ? `#review?${query}` : "#review";
  window.history.replaceState(null, "", next);
  return next;
}

function candidateMatchesFilter(candidate: CandidateDetail, filterId: string): boolean {
  if (filterId === "all") return true;
  if (filterId === "promoted") return Boolean(candidate.promotedFactId);
  const statusByFilter: Record<string, CandidateStatus> = {
    pending: "pending_review",
    accepted: "accepted",
    modified: "modified",
    rejected: "rejected",
    deferred: "deferred"
  };
  return candidate.status === statusByFilter[filterId] && !candidate.promotedFactId;
}

type ListState =
  | { kind: "loading" }
  | { kind: "ready"; page: CandidatePage }
  | { kind: "error"; error: ResearchApiError; page?: CandidatePage };

type DetailState =
  | { kind: "empty" }
  | { kind: "loading"; candidateId: string }
  | { kind: "ready"; candidate: CandidateDetail }
  | { kind: "error"; candidateId: string; error: ResearchApiError };

function toApiError(error: unknown): ResearchApiError {
  return error instanceof ResearchApiError ? error : new ResearchApiError("invalid-response", "INVALID_RESPONSE");
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function CandidateRow({
  candidate,
  selected,
  tabbable,
  onSelect,
  onNavigate
}: {
  candidate: CandidateSummary;
  selected: boolean;
  tabbable: boolean;
  onSelect: () => void;
  onNavigate: (target: -1 | 1 | "first" | "last") => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      aria-label={`${candidate.predicate}, ${candidate.value}, ${candidate.riskTier} risk, ${candidate.status}`}
      className={`candidate-row ${selected ? "is-selected" : ""}`}
      data-candidate-id={candidate.id}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
        event.preventDefault();
        onNavigate(event.key === "Home" ? "first" : event.key === "End" ? "last" : event.key === "ArrowDown" ? 1 : -1);
      }}
    >
      <span className="candidate-row-lead">
        <span className={`risk-badge risk-${candidate.riskTier}`}>{candidate.riskTier}</span>
        <span className={`status-badge status-${candidate.status}`}>{candidate.status}</span>
        {candidate.promotedFactId ? <span className="promoted-badge">promoted</span> : null}
      </span>
      <strong className="bounded-copy">{candidate.predicate}</strong>
      <span className="candidate-row-value tabular-value bounded-copy">{candidate.value}<small>{candidate.unit ?? "—"}</small></span>
      <span className="candidate-row-period tabular-value bounded-copy">{candidate.period ?? "—"}</span>
      <span className="candidate-row-meta candidate-row-entity bounded-copy">{candidate.subjectEntityId ?? "—"}</span>
      <span className="candidate-row-meta candidate-row-source bounded-copy">{candidate.sourceClass} · {candidate.sourceDocumentId}</span>
      <span className="candidate-row-meta candidate-row-trace bounded-copy">{candidate.parserVersion} · {candidate.pointer} · 详情查看 locator</span>
    </button>
  );
}

function ListFailure({ error, retry }: { error: ResearchApiError; retry: () => void }) {
  const copy = error.kind === "disconnected"
    ? "候选接口连接中断 Candidate API disconnected"
    : error.kind === "recovery"
      ? "研究状态需要恢复，审核已锁定 Recovery required"
      : error.kind === "invalid-response"
        ? "候选响应未通过契约校验 Invalid response"
        : "候选列表不可用 Candidate list unavailable";
  return (
    <div className={`inbox-failure failure-${error.kind}`} role="alert">
      <strong>{copy}</strong>
      {error.pointer ? <code className="bounded-copy">{error.pointer}</code> : null}
      {error.kind !== "recovery" ? <button type="button" onClick={retry}>重试 Retry</button> : null}
    </div>
  );
}

export function CandidateInbox({ project, sessionAvailable, onEvidenceChange, onProjectRefresh, onDirtyChange }: CandidateInboxProps) {
  const [filterId, setFilterId] = useState(() => reviewLocationFromHash().filterId);
  const filter = FILTERS.find((item) => item.id === filterId) ?? FILTERS[0]!;
  const [listState, setListState] = useState<ListState>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<string | undefined>(() => reviewLocationFromHash().candidateId);
  const [detailState, setDetailState] = useState<DetailState>({ kind: "empty" });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [recoveryLocked, setRecoveryLocked] = useState(false);
  const [mutatingCandidateIds, setMutatingCandidateIds] = useState<ReadonlySet<string>>(() => new Set());
  const [reviewDirty, setReviewDirty] = useState(false);
  const mounted = useRef(true);
  const activeFilter = useRef(filterId);
  const selectedIdRef = useRef<string | undefined>(undefined);
  const loadMoreController = useRef<AbortController | undefined>(undefined);
  const mutatingCandidateIdsRef = useRef(new Set<string>());
  const listGeneration = useRef(0);
  const loadMoreGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const seenCursors = useRef(new Set<string>());
  const reviewDirtyRef = useRef(false);
  const currentReviewHash = useRef(reviewLocationFromHash().canonical);

  const invalidateLoadMore = useCallback(() => {
    loadMoreGeneration.current += 1;
    loadMoreController.current?.abort();
    loadMoreController.current = undefined;
    if (mounted.current) setLoadingMore(false);
  }, []);

  const updateDirty = useCallback((dirty: boolean) => {
    reviewDirtyRef.current = dirty;
    if (mounted.current) setReviewDirty(dirty);
    onDirtyChange?.(dirty);
  }, [onDirtyChange]);

  const confirmDiscard = useCallback(() => {
    if (!reviewDirtyRef.current) return true;
    if (!window.confirm("存在未保存的审核输入，是否放弃？ Discard unsaved review input?")) return false;
    updateDirty(false);
    return true;
  }, [updateDirty]);

  const clearInvalidSelection = useCallback((activeFilterId: string) => {
    detailGeneration.current += 1;
    selectedIdRef.current = undefined;
    setSelectedId(undefined);
    setDetailState({ kind: "empty" });
    onEvidenceChange(undefined);
    currentReviewHash.current = replaceReviewLocation(activeFilterId);
  }, [onEvidenceChange]);

  useEffect(() => {
    mounted.current = true;
    const initialLocation = reviewLocationFromHash();
    if (window.location.hash.startsWith("#review") && window.location.hash !== initialLocation.canonical) {
      window.history.replaceState(null, "", initialLocation.canonical);
    }
    currentReviewHash.current = initialLocation.canonical;
    return () => {
      mounted.current = false;
      loadMoreGeneration.current += 1;
      loadMoreController.current?.abort();
    };
  }, []);

  useEffect(() => {
    const preventUnsavedUnload = (event: BeforeUnloadEvent) => {
      if (!reviewDirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnsavedUnload);
    return () => window.removeEventListener("beforeunload", preventUnsavedUnload);
  }, []);

  useEffect(() => {
    const discard = () => updateDirty(false);
    window.addEventListener("research-review-discard", discard);
    return () => window.removeEventListener("research-review-discard", discard);
  }, [updateDirty]);

  useEffect(() => {
    const restoreLocation = () => {
      if (window.location.hash.slice(1).split("?", 1)[0] !== "review") {
        if (!confirmDiscard()) {
          window.history.replaceState(null, "", currentReviewHash.current);
          window.dispatchEvent(new HashChangeEvent("hashchange"));
        }
        return;
      }
      const location = reviewLocationFromHash();
      if (location.canonical !== currentReviewHash.current && !confirmDiscard()) {
        window.history.replaceState(null, "", currentReviewHash.current);
        return;
      }
      if (window.location.hash !== location.canonical) window.history.replaceState(null, "", location.canonical);
      currentReviewHash.current = location.canonical;
      if (location.filterId === activeFilter.current && location.candidateId === selectedIdRef.current) return;
      const filterChanged = location.filterId !== activeFilter.current;
      if (filterChanged) {
        listGeneration.current += 1;
        invalidateLoadMore();
        setFilterId(location.filterId);
      }
      detailGeneration.current += 1;
      selectedIdRef.current = location.candidateId;
      setSelectedId(location.candidateId);
      if (!location.candidateId) {
        setDetailState({ kind: "empty" });
        onEvidenceChange(undefined);
      }
    };
    window.addEventListener("hashchange", restoreLocation);
    return () => window.removeEventListener("hashchange", restoreLocation);
  }, [confirmDiscard, invalidateLoadMore, onEvidenceChange]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    activeFilter.current = filterId;
    invalidateLoadMore();
    setDetailState({ kind: "empty" });
    setListState({ kind: "loading" });
    onEvidenceChange(undefined);
  }, [filterId, invalidateLoadMore, onEvidenceChange]);

  useEffect(() => {
    const generation = ++listGeneration.current;
    invalidateLoadMore();
    seenCursors.current = new Set();
    const controller = new AbortController();
    setListState((current) => current.kind === "ready" || (current.kind === "error" && current.page) ? current : { kind: "loading" });
    setLoadingMore(false);
    const requestedFilter = filterId;
    void getCandidates({ ...filter.query, limit: 50 }, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted && mounted.current && listGeneration.current === generation && activeFilter.current === requestedFilter) {
          setListState({ kind: "ready", page });
          if (page.nextCursor) seenCursors.current.add(page.nextCursor);
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error) || !mounted.current || listGeneration.current !== generation || activeFilter.current !== requestedFilter) return;
        const apiError = toApiError(error);
        if (apiError.kind === "recovery") setRecoveryLocked(true);
        setListState((current) => {
          const page = current.kind === "ready" ? current.page : current.kind === "error" ? current.page : undefined;
          return { kind: "error", error: apiError, ...(page ? { page } : {}) };
        });
      }
    );
    return () => controller.abort();
  }, [filterId, filter.query, invalidateLoadMore, onEvidenceChange, refreshVersion]);

  useEffect(() => {
    if (!selectedId) return;
    const generation = ++detailGeneration.current;
    const controller = new AbortController();
    const requestedId = selectedId;
    const requestedFilter = filterId;
    setDetailState({ kind: "loading", candidateId: requestedId });
    onEvidenceChange(undefined, true);
    void getCandidate(requestedId, controller.signal).then(
      (candidate) => {
        if (controller.signal.aborted || !mounted.current || detailGeneration.current !== generation || selectedIdRef.current !== requestedId) return;
        if (candidate.id !== requestedId || !candidateMatchesFilter(candidate, requestedFilter)) {
          clearInvalidSelection(requestedFilter);
          return;
        }
        setDetailState({ kind: "ready", candidate });
        onEvidenceChange(candidate);
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error) || !mounted.current || detailGeneration.current !== generation || selectedIdRef.current !== requestedId) return;
        const apiError = toApiError(error);
        if (apiError.kind === "invalid-response" || apiError.code === "NOT_FOUND" || apiError.code === "INVALID_INPUT") {
          clearInvalidSelection(requestedFilter);
          return;
        }
        if (apiError.kind === "recovery") setRecoveryLocked(true);
        setDetailState({ kind: "error", candidateId: requestedId, error: apiError });
        onEvidenceChange(undefined);
      }
    );
    return () => controller.abort();
  }, [clearInvalidSelection, filterId, onEvidenceChange, refreshVersion, selectedId]);

  const retry = useCallback(() => {
    listGeneration.current += 1;
    invalidateLoadMore();
    setRefreshVersion((value) => value + 1);
  }, [invalidateLoadMore]);
  const mutationCommitted = useCallback(() => {
    onProjectRefresh();
    if (!mounted.current) return;
    listGeneration.current += 1;
    invalidateLoadMore();
    setRefreshVersion((value) => value + 1);
  }, [invalidateLoadMore, onProjectRefresh]);
  const runCandidateMutation = useCallback(async <T,>(candidateId: string, operation: () => Promise<T>): Promise<T> => {
    if (mutatingCandidateIdsRef.current.has(candidateId)) throw new ResearchApiError("server", "REQUEST_IN_FLIGHT");
    mutatingCandidateIdsRef.current.add(candidateId);
    if (mounted.current) setMutatingCandidateIds(new Set(mutatingCandidateIdsRef.current));
    try {
      return await operation();
    } finally {
      mutatingCandidateIdsRef.current.delete(candidateId);
      if (mounted.current) setMutatingCandidateIds(new Set(mutatingCandidateIdsRef.current));
    }
  }, []);
  const review = useCallback(async (request: CandidateReviewRequest) => {
    if (!selectedId) throw new ResearchApiError("server", "INVALID_INPUT");
    await runCandidateMutation(selectedId, () => reviewCandidate(selectedId, request));
    mutationCommitted();
  }, [mutationCommitted, runCandidateMutation, selectedId]);
  const promote = useCallback(async (request: { expectedVersion: number; expectedHash: string }) => {
    if (!selectedId) throw new ResearchApiError("server", "INVALID_INPUT");
    await runCandidateMutation(selectedId, () => promoteCandidate(selectedId, request));
    mutationCommitted();
  }, [mutationCommitted, runCandidateMutation, selectedId]);

  const visiblePage = listState.kind === "ready" ? listState.page : listState.kind === "error" ? listState.page : undefined;
  const items = visiblePage?.items ?? [];
  const selectedIsVisible = selectedId !== undefined && items.some((candidate) => candidate.id === selectedId);
  const itemIndex = useMemo(() => new Map(items.map((candidate, index) => [candidate.id, index])), [items]);
  const focusCandidate = (candidateId: string | undefined) => {
    if (candidateId) document.querySelector<HTMLElement>(`[data-candidate-id="${candidateId}"]`)?.focus();
  };
  const selectCandidate = (candidateId: string): boolean => {
    const currentId = selectedIdRef.current;
    if (candidateId === currentId) {
      focusCandidate(currentId);
      return true;
    }
    if (!confirmDiscard()) {
      focusCandidate(currentId);
      return false;
    }
    invalidateLoadMore();
    detailGeneration.current += 1;
    selectedIdRef.current = candidateId;
    writeReviewLocation(filterId, candidateId);
    currentReviewHash.current = window.location.hash;
    setSelectedId(candidateId);
    focusCandidate(candidateId);
    return true;
  };
  const selectByIndex = (index: number): boolean => {
    if (index < 0 || index >= items.length) {
      focusCandidate(selectedIdRef.current);
      return false;
    }
    const candidate = items[index];
    return candidate ? selectCandidate(candidate.id) : false;
  };

  const loadMore = async () => {
    if (listState.kind !== "ready" || !listState.page.nextCursor || loadingMore) return;
    const controller = new AbortController();
    invalidateLoadMore();
    loadMoreController.current = controller;
    const requestedFilter = filterId;
    const requestedCursor = listState.page.nextCursor;
    const requestedListGeneration = listGeneration.current;
    const requestedLoadMoreGeneration = ++loadMoreGeneration.current;
    setLoadingMore(true);
    try {
      const page = await getCandidates({ ...filter.query, limit: 50, cursor: requestedCursor }, controller.signal);
      const verifiedPage = CandidatePageSchema.safeParse(page);
      const existingIds = new Set(listState.page.items.map((candidate) => candidate.id));
      if (!seenCursors.current.has(requestedCursor) || !verifiedPage.success || (page.nextCursor !== undefined && seenCursors.current.has(page.nextCursor)) || page.items.some((candidate) => existingIds.has(candidate.id))) {
        throw new ResearchApiError("invalid-response", "INVALID_RESPONSE");
      }
      if (!controller.signal.aborted && mounted.current && activeFilter.current === requestedFilter
        && listGeneration.current === requestedListGeneration && loadMoreGeneration.current === requestedLoadMoreGeneration) {
        setListState((current) => {
          if (current.kind !== "ready" || current.page.nextCursor !== requestedCursor) return current;
          return { kind: "ready", page: { items: [...current.page.items, ...page.items], ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) } };
        });
        if (page.nextCursor) seenCursors.current.add(page.nextCursor);
      }
    } catch (error) {
      if (!controller.signal.aborted && !isAbort(error) && mounted.current && activeFilter.current === requestedFilter
        && listGeneration.current === requestedListGeneration && loadMoreGeneration.current === requestedLoadMoreGeneration) {
        const apiError = toApiError(error);
        if (apiError.kind === "recovery") setRecoveryLocked(true);
        setListState({ kind: "error", error: apiError, page: listState.page });
      }
    } finally {
      if (!controller.signal.aborted && mounted.current && activeFilter.current === requestedFilter
        && listGeneration.current === requestedListGeneration && loadMoreGeneration.current === requestedLoadMoreGeneration) setLoadingMore(false);
    }
  };

  return (
    <section className="page-section review-page" aria-labelledby="review-title">
      <div className="section-heading review-heading">
        <div><span className="folio">02 / CANDIDATE REGISTER</span><h1 id="review-title">候选审核 <em>Review</em></h1></div>
        <p>{project.candidateLifecycle.pending} 条候选等待判断。所有写入均在服务器确认后呈现。</p>
      </div>
      {reviewDirty ? <div className="unsaved-banner" role="status">存在未保存审核输入 Unsaved review input</div> : null}
      {recoveryLocked ? <div className="recovery-banner" role="alert">研究状态需要恢复，审核已锁定 Recovery required</div> : null}
      <div className="filter-tabs" role="group" aria-label="候选筛选 Candidate filters">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={filterId === item.id}
            onClick={() => {
              if (item.id === filterId || !confirmDiscard()) return;
              listGeneration.current += 1;
              invalidateLoadMore();
              detailGeneration.current += 1;
              selectedIdRef.current = undefined;
              writeReviewLocation(item.id);
              currentReviewHash.current = window.location.hash;
              setSelectedId(undefined);
              setFilterId(item.id);
            }}
          >{item.label} <small>{item.english}</small></button>
        ))}
      </div>
      <div className="candidate-workbench">
        <div className="candidate-list-panel">
          <div className="candidate-columns" aria-hidden="true"><span>STATE</span><span>PREDICATE</span><span>VALUE</span><span>PERIOD</span></div>
          {listState.kind === "loading" ? <div className="inbox-loading" role="status">正在载入候选 Loading candidates</div> : null}
          {listState.kind === "error" ? <ListFailure error={listState.error} retry={retry} /> : null}
          {listState.kind === "ready" && items.length === 0 ? <div className="inbox-empty">当前筛选没有候选 No candidates</div> : null}
          {visiblePage && items.length > 0 ? (
            <div className="candidate-list" role="listbox" aria-label="事实候选 Fact candidates">
              {items.map((candidate, index) => (
                <CandidateRow
                  key={candidate.id}
                  candidate={candidate}
                  selected={candidate.id === selectedId}
                  tabbable={candidate.id === selectedId || (!selectedIsVisible && index === 0)}
                  onSelect={() => selectCandidate(candidate.id)}
                  onNavigate={(target) => selectByIndex(target === "first" ? 0 : target === "last" ? items.length - 1 : (itemIndex.get(candidate.id) ?? 0) + target)}
                />
              ))}
            </div>
          ) : null}
          {listState.kind === "ready" && listState.page.nextCursor ? (
            <button className="load-more" type="button" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? "载入中 Loading" : "加载更多 Load more"}
            </button>
          ) : null}
        </div>
        <div className="candidate-detail-panel">
          {detailState.kind === "empty" ? <div className="detail-empty"><strong>选择一条候选</strong><span>Select a candidate to inspect and review.</span></div> : null}
          {detailState.kind === "loading" ? <div className="detail-loading" role="status">正在核对候选与来源 Resolving candidate</div> : null}
          {detailState.kind === "error" ? <ListFailure error={detailState.error} retry={retry} /> : null}
          {detailState.kind === "ready" ? (
            <>
              <CandidateDetailPanel candidate={detailState.candidate} />
              <CandidateReviewForm
                key={`${detailState.candidate.id}:${detailState.candidate.version}:${detailState.candidate.currentHash}`}
                candidate={detailState.candidate}
                sessionAvailable={sessionAvailable}
                recoveryLocked={recoveryLocked}
                mutationLocked={mutatingCandidateIds.has(detailState.candidate.id)}
                onReview={review}
                onPromote={promote}
                onRefresh={retry}
                onRecoveryLock={() => setRecoveryLocked(true)}
                onDirtyChange={updateDirty}
              />
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
