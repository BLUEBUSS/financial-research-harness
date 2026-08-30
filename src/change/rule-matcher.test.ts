import { describe, expect, it } from "vitest";
import type { Claim, EvidenceLink, Fact, PreparedDelta, Relationship, SourceDocument, Watchpoint } from "../domain/types.js";
import { matchPreparedDelta } from "./rule-matcher.js";

const delta = (overrides: Partial<PreparedDelta> = {}): PreparedDelta => ({
  id: "delta_1",
  projectId: "project_acme",
  runId: "run_1",
  baselineId: "baseline_1",
  eventIds: ["event_1"],
  factIds: ["fact_1"],
  sourceDocumentIds: ["doc_1"],
  entityIds: ["entity_acme"],
  predicates: ["demand_growth"],
  conflictGroupIds: [],
  candidateClaimIds: [],
  candidateWatchpointIds: [],
  deterministicMatches: [],
  unresolvedReasons: [],
  inputHash: "a".repeat(64),
  ...overrides
});

const fact: Fact = {
  id: "fact_1",
  subjectEntityId: "entity_acme",
  predicate: "demand_growth",
  value: "increasing",
  period: "2026-Q3",
  sourceDocumentId: "doc_1",
  sourceLocator: "page:1",
  extractionStatus: "reviewed"
};

const document: SourceDocument = {
  id: "doc_1",
  title: "Disclosure",
  sourceClass: "primary",
  publisher: "Example Company",
  observedAt: "2026-08-30T00:00:00Z",
  originalPath: "sources/official/disclosure.txt",
  contentHash: "b".repeat(64),
  parseStatus: "parsed"
};

const claim: Claim = {
  id: "claim_demand",
  title: "Demand",
  statement: "Demand remains durable.",
  status: "active",
  evidenceStrength: "moderate",
  evidenceLinks: ["evidence_1"],
  risks: [],
  catalysts: [],
  invalidationConditions: [],
  openQuestions: [],
  version: 1,
  updatedAt: "2026-08-30T00:00:00Z"
};

const evidence: EvidenceLink = {
  id: "evidence_1",
  claimId: "claim_demand",
  factId: "fact_1",
  sourceDocumentId: "doc_1",
  stance: "supports",
  sourceLocator: "page:1",
  relevanceReason: "The source states the fact.",
  freshness: "current"
};

const relationship: Relationship = {
  id: "relationship_1",
  fromEntityId: "entity_acme",
  toEntityId: "entity_partner",
  type: "customer",
  status: "primary_verified",
  evidenceLinks: []
};

describe("deterministic rule matcher", () => {
  it("matches an exact EvidenceLink Fact-to-Claim relationship", () => {
    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [evidence],
      relationships: [relationship],
      watchpoints: [],
      documents: [document]
    });

    expect(result.candidateClaimIds).toEqual(["claim_demand"]);
    expect(result.matches[0]).toMatchObject({ kind: "evidence_link", objectId: "evidence_1", claimIds: ["claim_demand"] });
    expect(result.unresolvedReasons).toEqual([]);
  });

  it("adds eligible related Claims from a Watchpoint and excludes archived or invalidated Claims", () => {
    const watchpoint: Watchpoint = {
      id: "watchpoint_demand",
      title: "Demand monitor",
      description: "Monitor demand growth.",
      relatedClaimIds: ["claim_demand"],
      kind: "monitor",
      match: { predicates: ["demand_growth"] },
      status: "active"
    };
    const matched = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [],
      relationships: [],
      watchpoints: [watchpoint],
      documents: [document]
    });
    expect(matched.candidateClaimIds).toEqual(["claim_demand"]);
    for (const status of ["archived", "invalidated"] as const) {
      const excluded = matchPreparedDelta({
        delta: delta(),
        facts: [fact],
        claims: [{ ...claim, status }],
        evidenceLinks: [],
        relationships: [],
        watchpoints: [watchpoint],
        documents: [document]
      });
      expect(excluded.candidateClaimIds).toEqual([]);
    }
  });

  it("matches a structured Watchpoint by entity, predicate, event, and relationship", () => {
    const watchpoint: Watchpoint = {
      id: "watchpoint_demand",
      title: "Demand monitor",
      description: "Monitor demand growth.",
      relatedClaimIds: ["claim_demand"],
      kind: "monitor",
      match: {
        entityIds: ["entity_acme"],
        predicates: ["demand_growth"],
        eventTypes: ["guidance"],
        relationshipIds: ["relationship_1"]
      },
      status: "active"
    };

    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [],
      relationships: [relationship],
      relationshipIds: ["relationship_1"],
      eventTypes: ["guidance"],
      watchpoints: [watchpoint],
      documents: [document]
    });

    expect(result.candidateWatchpointIds).toEqual(["watchpoint_demand"]);
    expect(result.matches.some((match) => match.kind === "watchpoint")).toBe(true);
  });

  it("derives a Relationship match from an EvidenceLink without prefilled relationship ids", () => {
    const relationshipWithEvidence = { ...relationship, evidenceLinks: ["evidence_1"] };
    const watchpoint: Watchpoint = {
      id: "watchpoint_relationship",
      title: "Customer signal",
      description: "Watch customer evidence.",
      relatedClaimIds: ["claim_demand"],
      match: { relationshipIds: ["relationship_1"] },
      status: "active"
    };
    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [evidence],
      relationships: [relationshipWithEvidence],
      watchpoints: [watchpoint],
      documents: [document]
    });

    expect(result.matches.some((match) => match.kind === "relationship" && match.objectId === "relationship_1")).toBe(true);
    expect(result.matches.find((match) => match.kind === "relationship")?.reason).toMatch(/EvidenceLink/i);
    expect(result.candidateWatchpointIds).toEqual(["watchpoint_relationship"]);
  });

  it("keeps derived and explicit Relationship provenance reasons distinct", () => {
    const explicitRelationship: Relationship = {
      ...relationship,
      id: "relationship_explicit",
      evidenceLinks: [],
      status: "verified_external"
    };
    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [evidence],
      relationships: [
        { ...relationship, evidenceLinks: ["evidence_1"], status: "primary_verified" },
        explicitRelationship
      ],
      relationshipIds: ["relationship_explicit"],
      watchpoints: [],
      documents: [document]
    });

    expect(result.matches.find((match) => match.objectId === "relationship_1")?.reason).toMatch(/EvidenceLink/i);
    expect(result.matches.find((match) => match.objectId === "relationship_explicit")?.reason).toMatch(/explicit|project-state/i);
  });

  it("does not form a deterministic match from an explicit signal Relationship", () => {
    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [],
      relationships: [{ ...relationship, status: "signal" }],
      relationshipIds: ["relationship_1"],
      watchpoints: [],
      documents: [document]
    });

    expect(result.matches.some((match) => match.kind === "relationship")).toBe(false);
    expect(result.unresolvedReasons.join(" ")).toMatch(/signal|deterministic/i);
  });

  it("keeps a disputed Relationship out of directional matching and records uncertainty", () => {
    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [],
      relationships: [{ ...relationship, status: "disputed" }],
      relationshipIds: ["relationship_1"],
      watchpoints: [],
      documents: [document]
    });

    expect(result.matches.some((match) => match.kind === "relationship")).toBe(false);
    expect(result.classification).toBe("uncertain");
    expect(result.unresolvedReasons.join(" ")).toMatch(/disputed|conflict/i);
  });

  it("sets a critical floor for an invalidation Watchpoint", () => {
    const result = matchPreparedDelta({
      delta: delta(),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [],
      relationships: [],
      watchpoints: [{
        id: "watchpoint_invalidation",
        title: "Demand invalidation",
        description: "Demand falls.",
        relatedClaimIds: ["claim_demand"],
        kind: "invalidation",
        match: { predicates: ["demand_growth"] },
        status: "active"
      }],
      documents: [document]
    });

    expect(result.materialityFloor).toBe("critical");
  });

  it("forces uncertain classification when the delta retains conflict groups", () => {
    const result = matchPreparedDelta({
      delta: delta({ conflictGroupIds: ["conflict_1"] }),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [evidence],
      relationships: [],
      watchpoints: [],
      documents: [document]
    });

    expect(result.classification).toBe("uncertain");
  });

  it("allows a data-gap Watchpoint to classify a resolved gap", () => {
    const result = matchPreparedDelta({
      delta: delta({ unresolvedReasons: ["known data gap"] }),
      facts: [fact],
      claims: [claim],
      evidenceLinks: [],
      relationships: [],
      watchpoints: [{
        id: "watchpoint_gap",
        title: "Data gap",
        description: "Watch for disclosure.",
        relatedClaimIds: ["claim_demand"],
        kind: "data_gap",
        match: { predicates: ["demand_growth"] },
        status: "active"
      }],
      documents: [document]
    });

    expect(result.classification).toBe("gap_closed");
  });

  it("returns an unresolved reason when no trusted relationship matches", () => {
    const result = matchPreparedDelta({
      delta: delta({ predicates: ["novel_signal"] }),
      facts: [{ ...fact, predicate: "novel_signal" }],
      claims: [claim],
      evidenceLinks: [],
      relationships: [],
      watchpoints: [],
      documents: [document]
    });

    expect(result.matches).toEqual([]);
    expect(result.unresolvedReasons.join(" ")).toMatch(/match|unresolved/i);
  });
});
