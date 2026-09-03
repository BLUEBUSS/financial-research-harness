import { useCallback, useEffect, useState } from "react";
import { getProject, ResearchApiError, type ProjectOverview } from "./lib/api";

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
  const value = window.location.hash.slice(1);
  return value === "review" || value === "baseline" ? value : "overview";
}

function useHashRoute(): [RouteId, (route: RouteId) => void] {
  const [route, setRoute] = useState<RouteId>(routeFromHash);
  useEffect(() => {
    const update = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return [route, setRoute];
}

function currentAction(project: ProjectOverview): string {
  return project.dogfood.update?.nextRequiredAction
    ?? project.dogfood.baseline?.nextRequiredAction
    ?? "No orchestrated action is currently recorded.";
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

function Navigation({ route, setRoute }: { route: RouteId; setRoute: (route: RouteId) => void }) {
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
              window.location.hash = item.id;
              setRoute(item.id);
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

function Metric({ value, label, english }: { value: number; label: string; english: string }) {
  return (
    <div className="metric" aria-label={`${label} ${english}: ${value}`}>
      <span className="metric-value">{value}</span>
      <span className="metric-label">{label}</span>
      <small>{english}</small>
    </div>
  );
}

function Overview({ project }: { project: ProjectOverview }) {
  const activeClaims = project.claims.filter((claim) => claim.status === "active").length;
  return (
    <section className="page-section page-overview" aria-labelledby="overview-title">
      <div className="section-heading">
        <div>
          <span className="folio">01 / PROJECT RECORD</span>
          <h1 id="overview-title">研究概览 <em>Overview</em></h1>
        </div>
        <p>可信事实、工作假设与下一步动作保持分层。</p>
      </div>
      <div className="metrics-ledger" aria-label="研究对象计数 Research object counts">
        <Metric value={project.candidateLifecycle.total} label="候选" english="Candidates" />
        <Metric value={project.claims.length} label="论点" english="Claims" />
        <Metric value={activeClaims} label="活跃论点" english="Active" />
        <Metric value={project.candidateLifecycle.pending} label="待审核" english="Pending" />
      </div>
      <div className="ledger-block next-action-block">
        <div className="ledger-label">
          <span>当前动作</span>
          <small>NEXT REQUIRED ACTION</small>
        </div>
        <p className="bounded-copy">{currentAction(project)}</p>
        <span className="ledger-rule" aria-hidden="true" />
      </div>
      <div className="ledger-block claims-block">
        <div className="ledger-label">
          <span>论点状态</span>
          <small>CLAIM REGISTER</small>
        </div>
        <ol className="claim-register">
          {project.claims.map((claim) => (
            <li key={claim.id}>
              <span className={`claim-state claim-${claim.status}`}>{claim.status}</span>
              <div className="bounded-copy">
                <strong>{claim.title}</strong>
                <span>{claim.id} · v{claim.version} · {claim.evidenceStrength}</span>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function ReviewShell({ project }: { project: ProjectOverview }) {
  return (
    <section className="page-section" aria-labelledby="review-title">
      <div className="section-heading">
        <div>
          <span className="folio">02 / CANDIDATE REGISTER</span>
          <h1 id="review-title">候选审核 <em>Review</em></h1>
        </div>
        <p>{project.candidateLifecycle.pending} 条候选等待判断；具体审核动作将在下一阶段接入。</p>
      </div>
      <div className="ledger-placeholder">
        <span className="placeholder-index">QUEUE / {String(project.candidateLifecycle.total).padStart(3, "0")}</span>
        <strong>候选清单将在下一阶段接入</strong>
        <p>本阶段仅呈现安全的应用壳，不伪造候选内容或审核结果。</p>
      </div>
    </section>
  );
}

function BaselineShell({ project }: { project: ProjectOverview }) {
  const accepted = project.acceptedBaseline;
  return (
    <section className="page-section" aria-labelledby="baseline-title">
      <div className="section-heading">
        <div>
          <span className="folio">03 / ACCEPTED RECORD</span>
          <h1 id="baseline-title">基线 <em>Baseline</em></h1>
        </div>
        <p>基线是明确审批的研究快照，不代表证据强度自动升级。</p>
      </div>
      <div className={`baseline-register ${accepted ? "is-accepted" : "is-empty"}`}>
        <span className={`register-seal ${accepted ? "seal-accepted" : "seal-empty"}`}>{accepted ? "ACCEPTED" : "NONE"}</span>
        <div>
          <span className="eyebrow">Baseline ID</span>
          <strong>{accepted?.id ?? "尚未建立 Accepted Baseline"}</strong>
        </div>
        {accepted ? (
          <dl>
            <div><dt>Claims</dt><dd>{accepted.counts.claims}</dd></div>
            <div><dt>Facts</dt><dd>{accepted.counts.facts}</dd></div>
            <div><dt>Relations</dt><dd>{accepted.counts.relationships}</dd></div>
            <div><dt>Watchpoints</dt><dd>{accepted.counts.watchpoints}</dd></div>
          </dl>
        ) : null}
      </div>
    </section>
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

function MainRegion({ route, state, retry }: { route: RouteId; state: LoadState; retry: () => void }) {
  if (state.kind === "loading") {
    return (
      <section className="loading-ledger" aria-label="正在载入研究项目">
        <span className="folio">CHECKING / LOCAL RECORD</span>
        <div className="loading-line" /><div className="loading-line short" /><div className="loading-line" />
      </section>
    );
  }
  if (state.kind === "error") return <FailureView error={state.error} retry={retry} />;
  if (route === "review") return <ReviewShell project={state.project} />;
  if (route === "baseline") return <BaselineShell project={state.project} />;
  return <Overview project={state.project} />;
}

function EvidenceRail() {
  return (
    <aside className="evidence-rail" role="complementary" aria-label="证据轨 Evidence Rail">
      <div className="evidence-heading">
        <span className="evidence-coordinate">E / 00</span>
        <div><strong>证据轨</strong><small>EVIDENCE RAIL</small></div>
      </div>
      <div className="evidence-empty">
        <span className="locator-crosshair" aria-hidden="true" />
        <strong>当前未选中证据</strong>
        <span>No evidence selected</span>
        <p>选择候选后，来源、定位符与解析上下文将在此处持续可见。</p>
      </div>
      <div className="evidence-boundary">
        <span>BOUNDED VIEW</span>
        <span>NO FULL BODY</span>
      </div>
    </aside>
  );
}

export function App() {
  const [route, setRoute] = useHashRoute();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [focusRouteChange, setFocusRouteChange] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const retry = useCallback(() => setReloadVersion((version) => version + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    void getProject(controller.signal).then(
      (project) => {
        if (!controller.signal.aborted) setState({ kind: "ready", project });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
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
    if (!focusRouteChange) return;
    document.getElementById("main-content")?.focus({ preventScroll: true });
    setFocusRouteChange(false);
  }, [focusRouteChange, route]);

  const navigate = (nextRoute: RouteId) => {
    setRoute(nextRoute);
    setFocusRouteChange(true);
  };

  const routeLabel = NAVIGATION.find((item) => item.id === route)!;

  return (
    <div className="app-frame">
      <a className="skip-link" href="#main-content">跳到主要内容 Skip to content</a>
      <StatusBand state={state} />
      <div className="workspace-grid">
        <Navigation route={route} setRoute={navigate} />
        <main id="main-content" tabIndex={-1}>
          <MainRegion route={route} state={state} retry={retry} />
        </main>
        <EvidenceRail />
      </div>
      <p className="route-announcement" aria-live="polite" aria-atomic="true">
        {routeLabel.label} {routeLabel.english}
      </p>
    </div>
  );
}
