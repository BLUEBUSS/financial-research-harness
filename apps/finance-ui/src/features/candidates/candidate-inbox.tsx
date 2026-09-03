import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getCandidate,
  getCandidates,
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
  onSelect,
  onNavigate
}: {
  candidate: CandidateSummary;
  selected: boolean;
  onSelect: () => void;
  onNavigate: (direction: -1 | 1) => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-label={`${candidate.predicate}, ${candidate.value}, ${candidate.riskTier} risk, ${candidate.status}`}
      className={`candidate-row ${selected ? "is-selected" : ""}`}
      data-candidate-id={candidate.id}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        onNavigate(event.key === "ArrowDown" ? 1 : -1);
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

export function CandidateInbox({ project, sessionAvailable, onEvidenceChange, onProjectRefresh }: CandidateInboxProps) {
  const [filterId, setFilterId] = useState("all");
  const filter = FILTERS.find((item) => item.id === filterId) ?? FILTERS[0]!;
  const [listState, setListState] = useState<ListState>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<string>();
  const [detailState, setDetailState] = useState<DetailState>({ kind: "empty" });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [recoveryLocked, setRecoveryLocked] = useState(false);
  const [mutatingCandidateIds, setMutatingCandidateIds] = useState<ReadonlySet<string>>(() => new Set());
  const mounted = useRef(true);
  const activeFilter = useRef(filterId);
  const selectedIdRef = useRef<string | undefined>(undefined);
  const loadMoreController = useRef<AbortController | undefined>(undefined);
  const mutatingCandidateIdsRef = useRef(new Set<string>());
  const listGeneration = useRef(0);
  const loadMoreGeneration = useRef(0);

  const invalidateLoadMore = useCallback(() => {
    loadMoreGeneration.current += 1;
    loadMoreController.current?.abort();
    loadMoreController.current = undefined;
    if (mounted.current) setLoadingMore(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      loadMoreGeneration.current += 1;
      loadMoreController.current?.abort();
    };
  }, []);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    activeFilter.current = filterId;
    invalidateLoadMore();
    setSelectedId(undefined);
    setDetailState({ kind: "empty" });
    setListState({ kind: "loading" });
    onEvidenceChange(undefined);
  }, [filterId, invalidateLoadMore, onEvidenceChange]);

  useEffect(() => {
    const generation = ++listGeneration.current;
    invalidateLoadMore();
    const controller = new AbortController();
    setListState((current) => current.kind === "ready" || (current.kind === "error" && current.page) ? current : { kind: "loading" });
    setLoadingMore(false);
    const requestedFilter = filterId;
    void getCandidates({ ...filter.query, limit: 50 }, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted && mounted.current && listGeneration.current === generation && activeFilter.current === requestedFilter) {
          setListState({ kind: "ready", page });
          const selected = selectedIdRef.current;
          if (selected && !page.items.some((candidate) => candidate.id === selected)) {
            setSelectedId(undefined);
            setDetailState({ kind: "empty" });
            onEvidenceChange(undefined);
          }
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
    const controller = new AbortController();
    const requestedId = selectedId;
    setDetailState({ kind: "loading", candidateId: requestedId });
    onEvidenceChange(undefined, true);
    void getCandidate(requestedId, controller.signal).then(
      (candidate) => {
        if (controller.signal.aborted || !mounted.current || selectedIdRef.current !== requestedId) return;
        if (candidate.id !== requestedId) {
          const error = new ResearchApiError("invalid-response", "INVALID_RESPONSE");
          setDetailState({ kind: "error", candidateId: requestedId, error });
          onEvidenceChange(undefined);
          return;
        }
        setDetailState({ kind: "ready", candidate });
        onEvidenceChange(candidate);
        queueMicrotask(() => document.getElementById("candidate-detail-title")?.focus({ preventScroll: true }));
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error) || !mounted.current || selectedIdRef.current !== requestedId) return;
        const apiError = toApiError(error);
        if (apiError.kind === "recovery") setRecoveryLocked(true);
        setDetailState({ kind: "error", candidateId: requestedId, error: apiError });
        onEvidenceChange(undefined);
      }
    );
    return () => controller.abort();
  }, [onEvidenceChange, refreshVersion, selectedId]);

  const retry = useCallback(() => {
    listGeneration.current += 1;
    invalidateLoadMore();
    setRefreshVersion((value) => value + 1);
  }, [invalidateLoadMore]);
  const mutationCommitted = useCallback(() => {
    if (!mounted.current) return;
    listGeneration.current += 1;
    invalidateLoadMore();
    onProjectRefresh();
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
  const itemIndex = useMemo(() => new Map(items.map((candidate, index) => [candidate.id, index])), [items]);
  const selectCandidate = (candidateId: string) => {
    invalidateLoadMore();
    setSelectedId(candidateId);
  };
  const selectByIndex = (index: number) => {
    const boundedIndex = Math.max(0, Math.min(index, items.length - 1));
    const candidate = items[boundedIndex];
    if (!candidate) return;
    selectCandidate(candidate.id);
    queueMicrotask(() => document.querySelector<HTMLElement>(`[data-candidate-id="${candidate.id}"]`)?.focus());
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
      if (!controller.signal.aborted && mounted.current && activeFilter.current === requestedFilter
        && listGeneration.current === requestedListGeneration && loadMoreGeneration.current === requestedLoadMoreGeneration) {
        setListState((current) => {
          if (current.kind !== "ready" || current.page.nextCursor !== requestedCursor) return current;
          return { kind: "ready", page: { items: [...current.page.items, ...page.items], ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) } };
        });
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
      {recoveryLocked ? <div className="recovery-banner" role="alert">研究状态需要恢复，审核已锁定 Recovery required</div> : null}
      <div className="filter-tabs" role="group" aria-label="候选筛选 Candidate filters">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={filterId === item.id}
            onClick={() => {
              listGeneration.current += 1;
              invalidateLoadMore();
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
              {items.map((candidate) => (
                <CandidateRow
                  key={candidate.id}
                  candidate={candidate}
                  selected={candidate.id === selectedId}
                  onSelect={() => selectCandidate(candidate.id)}
                  onNavigate={(direction) => selectByIndex((itemIndex.get(candidate.id) ?? 0) + direction)}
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
              />
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
