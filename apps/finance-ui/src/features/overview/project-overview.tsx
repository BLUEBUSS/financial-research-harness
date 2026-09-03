import type { ProjectOverview } from "../../lib/api";

function currentAction(project: ProjectOverview): string {
  return project.dogfood.update?.nextRequiredAction
    ?? project.dogfood.baseline?.nextRequiredAction
    ?? "No orchestrated action is currently recorded.";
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

export function ProjectOverviewPanel({ project }: { project: ProjectOverview }) {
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
