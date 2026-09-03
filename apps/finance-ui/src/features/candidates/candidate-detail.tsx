import type { CandidateDetail } from "../../lib/api";

export function CandidateDetailPanel({ candidate }: { candidate: CandidateDetail }) {
  return (
    <article className="candidate-detail" aria-labelledby="candidate-detail-title">
      <header>
        <span className="folio">CANDIDATE / {candidate.id}</span>
        <h2 id="candidate-detail-title" tabIndex={-1}>{candidate.predicate}</h2>
        <div className="candidate-badges">
          <span className={`risk-badge risk-${candidate.riskTier}`}>{candidate.riskTier} risk</span>
          <span className={`status-badge status-${candidate.status}`}>{candidate.status}</span>
          {candidate.promotedFactId ? <span className="promoted-badge">promoted</span> : null}
        </div>
      </header>
      <dl className="candidate-values">
        <div><dt>Exact value</dt><dd className="tabular-value bounded-copy">{candidate.value}</dd></div>
        <div><dt>Unit</dt><dd className="bounded-copy">{candidate.unit ?? "—"}</dd></div>
        <div><dt>Period</dt><dd className="tabular-value bounded-copy">{candidate.period ?? "—"}</dd></div>
        <div><dt>Entity</dt><dd className="bounded-copy">{candidate.subjectEntityId ?? "—"}</dd></div>
        <div><dt>Source class</dt><dd>{candidate.sourceClass}</dd></div>
        <div><dt>Version</dt><dd className="tabular-value">v{candidate.version}</dd></div>
      </dl>
      <section className="candidate-excerpt" aria-labelledby="candidate-excerpt-title">
        <span className="eyebrow" id="candidate-excerpt-title">有界摘录 BOUNDED EXCERPT</span>
        <blockquote className="bounded-copy">{candidate.excerpt ?? "No narrative excerpt supplied for this structured candidate."}</blockquote>
      </section>
    </article>
  );
}
