import type { CandidateDetail, CandidateSummary, ProjectOverview } from "../lib/api";

export const HASH_A = "a".repeat(64);
export const HASH_B = "b".repeat(64);

export function projectFixture(overrides: Partial<ProjectOverview> = {}): ProjectOverview {
  return {
    project: {
      id: "project_atlas",
      name: "Atlas Systems Research",
      status: "active",
      acceptedBaselineId: "baseline_atlas_001",
      primaryEntity: {
        id: "entity_atlas",
        name: "Atlas Systems",
        type: "company",
        pointer: "research/entities/entity_atlas.md"
      }
    },
    acceptedBaseline: {
      id: "baseline_atlas_001",
      acceptedAt: "2026-08-30T09:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: "research/baselines/baseline_atlas_001.json"
    },
    claims: [{
      id: "claim_demand",
      title: "Demand remains durable",
      statement: "Infrastructure investment supports demand.",
      status: "active",
      evidenceStrength: "insufficient",
      version: 2,
      currentHash: HASH_A,
      openQuestions: [],
      invalidationConditions: [],
      pointer: "research/claims/claim_demand.md"
    }],
    candidateLifecycle: {
      total: 2,
      pending: 1,
      accepted: 1,
      modified: 0,
      rejected: 0,
      deferred: 0,
      promoted: 0
    },
    dogfood: {},
    ...overrides
  };
}

export function candidateFixture(overrides: Partial<CandidateSummary> = {}): CandidateSummary {
  return {
    id: "candidate_revenue",
    version: 1,
    status: "pending_review",
    candidateType: "structured",
    riskTier: "high",
    predicate: "Revenue",
    value: "26044000000",
    unit: "iso4217:USD",
    period: "2025-Q1",
    subjectEntityId: "entity_atlas",
    sourceClass: "primary",
    sourceDocumentId: "source_atlas_q1",
    parserVersion: "xbrl-v2",
    excerpt: "Quarterly revenue was $26.044 billion.",
    expectedHash: HASH_A,
    currentHash: HASH_A,
    pointer: "candidates/state.json",
    ...overrides
  };
}

export function candidateDetailFixture(overrides: Partial<CandidateDetail> = {}): CandidateDetail {
  return {
    ...candidateFixture(),
    artifactKind: "xbrl_fact",
    source: {
      id: "source_atlas_q1",
      title: "Atlas Systems Form 10-Q",
      publisher: "Atlas Systems",
      sourceUrl: "https://example.com/filing",
      publishedAt: "2026-05-20T00:00:00Z",
      observedAt: "2026-05-20T02:00:00Z",
      effectivePeriod: "2025-Q1",
      parseStatus: "parsed",
      pointer: "extracted/documents/source_atlas_q1/metadata.json"
    },
    provenance: {
      artifactId: "artifact_revenue",
      sourceDocumentId: "source_atlas_q1",
      sourceHash: HASH_B,
      sourceClass: "primary",
      parserName: "inline_xbrl",
      parserVersion: "xbrl-v2",
      locator: {
        sourceHash: HASH_B,
        concept: "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
        contextId: "FY2025Q1",
        occurrence: 1,
        contextScope: "consolidated",
        dimensions: []
      },
      sourcePointer: "extracted/documents/source_atlas_q1/metadata.json"
    },
    ...overrides
  } as CandidateDetail;
}
