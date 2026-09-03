import type { CandidateDetail } from "../../lib/api";

function safeExternalUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function Field({ label, value, mono = false }: { label: string; value: string | number | undefined; mono?: boolean }) {
  if (value === undefined) return null;
  return (
    <div className="evidence-field">
      <dt>{label}</dt>
      <dd className={`bounded-copy ${mono ? "mono-value" : ""}`}>{value}</dd>
    </div>
  );
}

function LocatorFields({ candidate }: { candidate: CandidateDetail }) {
  const locator = candidate.provenance.locator;
  if (candidate.artifactKind === "xbrl_fact" && "concept" in locator) {
    return (
      <>
        <Field label="Concept" value={locator.concept} mono />
        <Field label="Context" value={locator.contextId} mono />
        <Field label="Scope" value={locator.contextScope} />
        <Field label="Occurrence" value={locator.occurrence} mono />
        {locator.dimensions.length > 0 ? (
          <div className="evidence-field evidence-dimensions">
            <dt>Dimensions</dt>
            <dd>
              {locator.dimensions.map((dimension) => (
                <span key={`${dimension.kind}:${dimension.dimension}:${dimension.member}`}>
                  <code>{dimension.dimension}</code><b>→</b><code>{dimension.member}</code><small>{dimension.kind}</small>
                </span>
              ))}
            </dd>
          </div>
        ) : <Field label="Dimensions" value="none" />}
      </>
    );
  }
  if (candidate.artifactKind === "table_cell" && "table" in locator) {
    return <><Field label="Table" value={locator.table} /><Field label="Row" value={locator.row} /><Field label="Column" value={locator.column} /></>;
  }
  if (candidate.artifactKind === "pdf_page_text" && "pageNumber" in locator) {
    return <Field label="Page" value={locator.pageNumber} mono />;
  }
  if (candidate.artifactKind === "text_block" && "section" in locator) {
    return <><Field label="Section" value={locator.section} /><Field label="Range" value={`${locator.charStart}–${locator.charEnd}`} mono /></>;
  }
  return <Field label="Locator" value="Unsupported locator" />;
}

function EmptyEvidence() {
  return (
    <div className="evidence-empty">
      <span className="locator-crosshair" aria-hidden="true" />
      <strong>当前未选中证据</strong>
      <span>No evidence selected</span>
      <p>选择候选后，来源、定位符与解析上下文将在此处持续可见。</p>
    </div>
  );
}

export function EvidenceRail({ candidate, loading = false }: { candidate?: CandidateDetail; loading?: boolean }) {
  const externalUrl = candidate ? safeExternalUrl(candidate.source.sourceUrl) : undefined;
  return (
    <aside className="evidence-rail" role="complementary" aria-label="证据轨 Evidence Rail">
      <div className="evidence-heading">
        <span className="evidence-coordinate">E / {candidate ? "01" : "00"}</span>
        <div><strong>证据轨</strong><small>EVIDENCE RAIL</small></div>
      </div>
      {loading ? <div className="evidence-empty" role="status">正在核对证据 Resolving evidence</div> : null}
      {!loading && !candidate ? <EmptyEvidence /> : null}
      {!loading && candidate ? (
        <div className="evidence-record">
          <div className="evidence-source">
            <span className={`source-class source-${candidate.sourceClass}`}>{candidate.sourceClass}</span>
            <h2 className="bounded-copy">{candidate.source.title}</h2>
            <p className="bounded-copy">{candidate.source.publisher}</p>
            {externalUrl ? (
              <a href={externalUrl} target="_blank" rel="noopener noreferrer">查看一手来源 Open source ↗</a>
            ) : candidate.source.sourceUrl ? <span className="unsafe-url">来源地址不可安全打开 Unsafe source URL</span> : null}
          </div>
          <dl className="evidence-ledger">
            <Field label="Published" value={candidate.source.publishedAt} mono />
            <Field label="Observed" value={candidate.source.observedAt} mono />
            <Field label="Effective" value={candidate.source.effectivePeriod} mono />
            <Field label="Parse status" value={candidate.source.parseStatus} />
            <Field label="Artifact" value={candidate.artifactKind} />
            <Field label="Parser" value={`${candidate.provenance.parserName} / ${candidate.provenance.parserVersion}`} mono />
            <Field label="Source class" value={candidate.provenance.sourceClass} />
            <Field label="来源 ID / Source ID" value={candidate.source.id} mono />
            <Field label="来源文档 / Source document" value={candidate.provenance.sourceDocumentId} mono />
            <Field label="工件 ID / Artifact ID" value={candidate.provenance.artifactId} mono />
            <Field label="来源指针 / Source pointer" value={candidate.provenance.sourcePointer} mono />
          </dl>
          <div className="locator-register">
            <span className="eyebrow">精确定位 LOCATOR</span>
            <dl><LocatorFields candidate={candidate} /></dl>
          </div>
          <details className="hash-disclosure">
            <summary>SHA-256 · {candidate.provenance.sourceHash.slice(0, 12)}…</summary>
            <code className="bounded-copy">{candidate.provenance.sourceHash}</code>
          </details>
        </div>
      ) : null}
      <div className="evidence-boundary"><span>BOUNDED VIEW</span><span>NO FULL BODY</span></div>
    </aside>
  );
}
