import { useCallback, useEffect, useRef, useState } from "react";
import { BaselineConfirmation } from "./features/baseline/baseline-confirmation";
import { CandidateInbox } from "./features/candidates/candidate-inbox";
import { EvidenceRail } from "./features/evidence/evidence-rail";
import { ProjectOverviewPanel } from "./features/overview/project-overview";
import { getProject, readResearchSession, ResearchApiError, type CandidateDetail, type ProjectOverview } from "./lib/api";

type RouteId = "overview" | "review" | "baseline";
type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; project: ProjectOverview }
  | { kind: "error"; error: ResearchApiError };

const NAVIGATION: ReadonlyArray<{ id: RouteId; mark: string; label: string; english: string }> = [
  { id: "overview", mark: "01", label: "项目总览", english: "Overview" },
  { id: "review", mark: "02", label: "候选审核", english: "Review" },
  { id: "baseline", mark: "03", label: "基线", english: "Baseline" }
];

function routeFromHash(): RouteId {
  const value = window.location.hash.slice(1).split("?", 1)[0];
  return value === "review" || value === "baseline" ? value : "overview";
}

function useHashRoute(allowRouteChange: (from: RouteId, to: RouteId) => boolean): [RouteId, (route: RouteId) => boolean] {
  const [route, setRoute] = useState<RouteId>(routeFromHash);
  const routeRef = useRef(route);
  const acceptedHash = useRef(window.location.hash || "#overview");
  useEffect(() => {
    const update = () => {
      const next = routeFromHash();
      if (next !== routeRef.current && !allowRouteChange(routeRef.current, next)) {
        window.history.replaceState(null, "", acceptedHash.current);
        return;
      }
      routeRef.current = next;
      acceptedHash.current = window.location.hash || `#${next}`;
      setRoute(next);
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, [allowRouteChange]);
  const requestRoute = useCallback((next: RouteId) => {
    if (next !== routeRef.current && !allowRouteChange(routeRef.current, next)) return false;
    routeRef.current = next;
    setRoute(next);
    return true;
  }, [allowRouteChange]);
  return [route, requestRoute];
}

function ConnectionState({ state }: { state: LoadState }) {
  const label = state.kind === "loading"
    ? "正在核对研究账本 Connecting"
    : state.kind === "ready"
      ? "本地已连接 Connected"
      : state.error.kind === "disconnected"
        ? "连接中断 Disconnected"
        : state.error.kind === "recovery"
          ? "需要恢复 Recovery required"
          : "数据不可用 Data unavailable";
  return (
    <div className={`connection-state connection-${state.kind === "error" ? state.error.kind : state.kind}`} role="status" aria-live="polite">
      <span className="connection-pulse" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

function StatusBand({ state }: { state: LoadState }) {
  const overview = state.kind === "ready" ? state.project : undefined;
  const hasAcceptedBaseline = overview?.acceptedBaseline !== undefined;
  return (
    <header className="status-band">
      <div className="brand-lockup" aria-label="Research Ledger">
        <span className="brand-index">FR / 01</span>
        <strong>Research Ledger</strong>
      </div>
      <div className="identity-strip">
        <div className="identity-cell">
          <span className="eyebrow">研究项目 Project</span>
          <span className="identity-value">{overview?.project.name ?? "—"}</span>
          <span className="identity-meta">{overview?.project.id ?? "awaiting project identity"}</span>
        </div>
        <div className="identity-cell">
          <span className="eyebrow">核心实体 Primary entity</span>
          <span className="identity-value">{overview?.project.primaryEntity.name ?? "—"}</span>
          <span className="identity-meta">{overview?.project.primaryEntity.id ?? "awaiting entity"}</span>
        </div>
        <div className="identity-cell baseline-cell">
          <span className="eyebrow">已接纳基线 Accepted Baseline</span>
          <span className={`identity-value baseline-value ${hasAcceptedBaseline ? "is-accepted" : "is-empty"}`}>
            {overview?.project.acceptedBaselineId ?? "未建立 None"}
          </span>
        </div>
      </div>
      <ConnectionState state={state} />
    </header>
  );
}

function Navigation({ route, setRoute }: { route: RouteId; setRoute: (route: RouteId) => boolean }) {
  return (
    <aside className="navigation-rail">
      <div className="rail-heading">
        <span>研究区</span>
        <small>RESEARCH</small>
      </div>
      <nav aria-label="研究区 Research sections">
        {NAVIGATION.map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            aria-current={route === item.id ? "page" : undefined}
            aria-label={`${item.label} ${item.english}`}
            onClick={(event) => {
              const target = event.currentTarget.getAttribute("target");
              if (
                event.button !== 0
                || event.ctrlKey
                || event.metaKey
                || event.shiftKey
                || event.altKey
                || (target !== null && target !== "_self")
              ) return;
              event.preventDefault();
              if (!setRoute(item.id)) return;
              window.location.hash = item.id;
            }}
          >
            <span className="nav-mark" aria-hidden="true">{item.mark}</span>
            <span className="nav-copy">
              <strong>{item.label}</strong>
              <small>{item.english}</small>
            </span>
          </a>
        ))}
      </nav>
      <div className="rail-footnote">
        <span>LOCAL</span>
        <span>BOUND</span>
      </div>
    </aside>
  );
}

function FailureView({ error, retry }: { error: ResearchApiError; retry: () => void }) {
  const content = error.kind === "disconnected"
    ? { title: "连接中断 Disconnected", body: "本地 Research API 当前不可达。现有页面不会被解释为已写入。" }
    : error.kind === "recovery"
      ? { title: "需要恢复 Recovery required", body: "研究状态需要先完成恢复核验，当前界面保持只读。" }
      : { title: "数据不可用 Data unavailable", body: "API 返回未通过严格契约校验，界面已停止解释该响应。" };
  return (
    <section className="failure-panel" aria-labelledby="failure-title">
      <span className="failure-code">{error.code}</span>
      <h1 id="failure-title">{content.title}</h1>
      <p>{content.body}</p>
      {error.pointer ? <code>{error.pointer}</code> : null}
      <button type="button" onClick={retry}>重新连接 Retry</button>
    </section>
  );
}

function MainRegion({
  route,
  state,
  retry,
  refreshProject,
  onEvidenceChange,
  onDirtyChange
}: {
  route: RouteId;
  state: LoadState;
  retry: () => void;
  refreshProject: () => Promise<ProjectOverview>;
  onEvidenceChange: (candidate: CandidateDetail | undefined, loading?: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  if (state.kind === "loading") {
    return (
      <section className="loading-ledger" aria-label="正在载入研究项目">
        <span className="folio">CHECKING / LOCAL RECORD</span>
        <div className="loading-line" /><div className="loading-line short" /><div className="loading-line" />
      </section>
    );
  }
  if (state.kind === "error") return <FailureView error={state.error} retry={retry} />;
  if (route === "review") return (
    <CandidateInbox
      project={state.project}
      sessionAvailable={readResearchSession() !== undefined}
      onEvidenceChange={onEvidenceChange}
      onProjectRefresh={refreshProject}
      onDirtyChange={onDirtyChange}
    />
  );
  if (route === "baseline") return (
    <BaselineConfirmation
      project={state.project}
      sessionAvailable={readResearchSession() !== undefined}
      onProjectRefresh={refreshProject}
      onDirtyChange={onDirtyChange}
    />
  );
  return <ProjectOverviewPanel project={state.project} />;
}

export function App() {
  const routeDirty = useRef(false);
  const onDirtyChange = useCallback((dirty: boolean) => {
    routeDirty.current = dirty;
  }, []);
  const allowRouteChange = useCallback((_from: RouteId, _to: RouteId) => {
    if (!routeDirty.current) return true;
    if (!window.confirm("存在未保存的审核输入，是否放弃？ Discard unsaved review input?")) return false;
    routeDirty.current = false;
    window.dispatchEvent(new Event("research-route-discard"));
    return true;
  }, []);
  const [route, setRoute] = useHashRoute(allowRouteChange);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [focusRouteChange, setFocusRouteChange] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [evidenceCandidate, setEvidenceCandidate] = useState<CandidateDetail>();
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const appMounted = useRef(true);
  const projectGeneration = useRef(0);
  const retry = useCallback(() => setReloadVersion((version) => version + 1), []);
  const refreshProject = useCallback(async () => {
    const generation = ++projectGeneration.current;
    const project = await getProject();
    if (appMounted.current && projectGeneration.current === generation) setState({ kind: "ready", project });
    return project;
  }, []);
  const onEvidenceChange = useCallback((candidate: CandidateDetail | undefined, loading = false) => {
    setEvidenceCandidate(candidate);
    setEvidenceLoading(loading);
  }, []);

  useEffect(() => {
    appMounted.current = true;
    return () => { appMounted.current = false; };
  }, []);

  useEffect(() => {
    const generation = ++projectGeneration.current;
    const controller = new AbortController();
    setState((current) => current.kind === "ready" ? current : { kind: "loading" });
    void getProject(controller.signal).then(
      (project) => {
        if (!controller.signal.aborted && projectGeneration.current === generation) setState({ kind: "ready", project });
      },
      (error: unknown) => {
        if (controller.signal.aborted || projectGeneration.current !== generation) return;
        setState({
          kind: "error",
          error: error instanceof ResearchApiError
            ? error
            : new ResearchApiError("invalid-response", "INVALID_RESPONSE")
        });
      }
    );
    return () => controller.abort();
  }, [reloadVersion]);

  useEffect(() => {
    if (route !== "review") onEvidenceChange(undefined);
  }, [onEvidenceChange, route]);

  useEffect(() => {
    if (!focusRouteChange) return;
    document.getElementById("main-content")?.focus({ preventScroll: true });
    setFocusRouteChange(false);
  }, [focusRouteChange, route]);

  const navigate = (nextRoute: RouteId) => {
    if (!setRoute(nextRoute)) return false;
    setFocusRouteChange(true);
    return true;
  };

  const routeLabel = NAVIGATION.find((item) => item.id === route)!;

  return (
    <div className="app-frame">
      <a className="skip-link" href="#main-content">跳到主要内容 Skip to content</a>
      <StatusBand state={state} />
      <div className="workspace-grid">
        <Navigation route={route} setRoute={navigate} />
        <main id="main-content" tabIndex={-1}>
          <MainRegion route={route} state={state} retry={retry} refreshProject={refreshProject} onEvidenceChange={onEvidenceChange} onDirtyChange={onDirtyChange} />
        </main>
        <EvidenceRail candidate={evidenceCandidate} loading={evidenceLoading} />
      </div>
      <p className="route-announcement" aria-live="polite" aria-atomic="true">
        {routeLabel.label} {routeLabel.english}
      </p>
    </div>
  );
}
