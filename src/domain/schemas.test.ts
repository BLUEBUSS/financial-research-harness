import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BaselineSchema,
  ChangeClassificationSchema,
  ClaimSchema,
  EntitySchema,
  FactSchema,
  InstrumentIdentitySchema,
  SourceDocumentSchema,
  UpdateProposalSchema,
  PreparedDeltaSchema,
  ImpactAssessmentSchema,
  LegacyBaselineCandidateSnapshotSchema,
  ValidatedImpactSchema,
  WatchpointSchema,
  EventIdSchema
} from "./schemas.js";

describe("research domain schemas", () => {
  it("preserves a complete instrument identity", () => {
    const identity = InstrumentIdentitySchema.parse({
      assetClass: "equity",
      symbol: "ACME",
      venue: "EXAMPLE",
      currency: "USD",
      stableId: "isin:EXAMPLE123"
    });

    expect(identity).toEqual({
      assetClass: "equity",
      symbol: "ACME",
      venue: "EXAMPLE",
      currency: "USD",
      stableId: "isin:EXAMPLE123"
    });
  });

  it("rejects a fact without a source locator", () => {
    expect(() =>
      FactSchema.parse({
        id: "fact_1",
        subjectEntityId: "entity_company",
        predicate: "revenue",
        value: 1,
        sourceDocumentId: "doc_1",
        extractionStatus: "extracted"
      })
    ).toThrow();
  });

  it("allows a claim without counter-evidence while keeping trust signals separate", () => {
    const claim = ClaimSchema.parse({
      id: "claim_1",
      title: "Demand remains durable",
      statement: "The company has durable demand.",
      status: "active",
      evidenceStrength: "moderate",
      userConviction: "high",
      convictionReason: "Confirmed by the user after review.",
      evidenceLinks: ["evidence_1"],
      risks: [],
      catalysts: [],
      invalidationConditions: [],
      openQuestions: [],
      version: 1,
      updatedAt: "2026-08-29T00:00:00Z"
    });

    expect(claim.counterEvidence).toBeUndefined();
    expect(claim.evidenceStrength).toBe("moderate");
    expect(claim.userConviction).toBe("high");
  });

  it("parses every approved change classification", () => {
    const classifications = [
      "strengthen",
      "weaken",
      "invalidate",
      "no_material_impact",
      "uncertain",
      "new_claim",
      "gap_closed"
    ] as const;

    for (const classification of classifications) {
      expect(ChangeClassificationSchema.parse(classification)).toBe(classification);
    }
  });

  it("rejects unsafe source paths and preserves accepted baseline identity", () => {
    expect(() =>
      SourceDocumentSchema.parse({
        id: "doc_1",
        title: "Source",
        sourceClass: "primary",
        publisher: "Publisher",
        observedAt: "2026-08-29T00:00:00Z",
        originalPath: "../outside.pdf",
        contentHash: "a".repeat(64),
        parseStatus: "pending"
      })
    ).toThrow();

    expect(
      BaselineSchema.parse({
        id: "baseline_1",
        projectId: "project_1",
        acceptedAt: "2026-08-29T00:00:00Z",
        claimVersions: { claim_1: 2 },
        factIds: ["fact_1"],
        relationshipIds: [],
        watchpointIds: []
      }).claimVersions
    ).toEqual({ claim_1: 2 });
  });

  it("keeps the legacy baseline candidate snapshot exact and separator-compatible", () => {
    const legacy = {
      id: "candidate_project_acme",
      projectId: "project_acme",
      status: "candidate" as const,
      builtAt: "2026-09-01T00:00:00Z",
      claimVersions: { claim_1: 1 },
      factIds: ["fact_1"],
      relationshipIds: [],
      watchpointIds: [],
      candidatePath: ".research\\baseline-candidates\\candidate_project_acme.json"
    };
    expect(LegacyBaselineCandidateSnapshotSchema.parse(legacy)).toEqual(legacy);
    expect(() => LegacyBaselineCandidateSnapshotSchema.parse({ ...legacy, candidateHash: "a".repeat(64) })).toThrow(/unrecognized|key/i);
    expect(() => LegacyBaselineCandidateSnapshotSchema.parse({ ...legacy, contentBindings: {} })).toThrow(/unrecognized|key/i);
  });

  it("keeps the runtime domain generic rather than encoding a reference company", () => {
    const domainDir = join(import.meta.dirname, ".");
    const runtimeFiles = readdirSync(domainDir).filter((file) => !file.endsWith(".test.ts"));
    const runtimeText = runtimeFiles
      .map((file) => readFileSync(join(domainDir, file), "utf8"))
      .join("\n");

    expect(runtimeText).not.toMatch(/NVDA|NVIDIA|NASDAQ/i);
  });

  it("rejects unsupported non-Claim proposal targets in v0.1", () => {
    expect(() =>
      UpdateProposalSchema.parse({
        id: "proposal_1",
        changeId: "change_1",
        targetObjectType: "relationship",
        targetObjectId: "relationship_1",
        before: {},
        after: {},
        rationale: "Unsupported target.",
        evidenceLinks: [],
        status: "pending"
      })
    ).toThrow();
  });

  it("parses a prepared delta without carrying an impact conclusion", () => {
    const delta = PreparedDeltaSchema.parse({
      id: "delta_1",
      projectId: "project_acme",
      runId: "run_1",
      baselineId: "baseline_1",
      eventIds: ["event_1"],
      factIds: ["fact_1"],
      sourceDocumentIds: ["doc_1"],
      entityIds: ["entity_acme"],
      predicates: ["revenue"],
      conflictGroupIds: [],
      candidateClaimIds: ["claim_1"],
      candidateWatchpointIds: [],
      deterministicMatches: [
        {
          kind: "evidence_link",
          objectId: "evidence_1",
          factIds: ["fact_1"],
          claimIds: ["claim_1"],
          reason: "Fact is explicitly linked to the Claim."
        }
      ],
      unresolvedReasons: [],
      inputHash: "a".repeat(64)
    });

    expect(delta.candidateClaimIds).toEqual(["claim_1"]);
    expect("classification" in delta).toBe(false);
  });

  it("requires structured assessor provenance and rationale for an impact assessment", () => {
    const assessment = ImpactAssessmentSchema.parse({
      id: "assessment_1",
      deltaId: "delta_1",
      deltaInputHash: "a".repeat(64),
      assessor: {
        kind: "codex_agent",
        model: "bounded-codex",
        schemaVersion: "impact-assessment.v1",
        promptVersion: "prompt.v1",
        rulesetVersion: "rules.v1"
      },
      classification: "uncertain",
      affectedClaimIds: [],
      evidenceLinkIds: ["evidence_1"],
      proposedMateriality: "medium",
      rationale: "The bounded evidence is not sufficient to determine direction.",
      followUpQuestions: ["Which source can resolve the conflict?"],
      outputHash: "b".repeat(64)
    });

    expect(assessment.assessor.schemaVersion).toBe("impact-assessment.v1");
    expect(() => ImpactAssessmentSchema.parse({ ...assessment, rationale: "" })).toThrow();
    expect(() => ImpactAssessmentSchema.parse({
      ...assessment,
      assessor: { ...assessment.assessor, model: undefined }
    })).toThrow();
    expect(() => ImpactAssessmentSchema.parse({
      ...assessment,
      assessor: { ...assessment.assessor, promptVersion: undefined }
    })).toThrow();
    expect(() => ImpactAssessmentSchema.parse({
      ...assessment,
      assessor: { kind: "deterministic", schemaVersion: "impact-assessment.v1", rulesetVersion: "rules.v1" }
    })).toThrow();
    expect(() => ImpactAssessmentSchema.parse({
      ...assessment,
      assessor: { kind: "human_review", schemaVersion: "impact-assessment.v1" }
    })).toThrow();
  });

  it("records validation outcomes and rejects invalid hashes", () => {
    const validated = ValidatedImpactSchema.parse({
      assessmentId: "assessment_1",
      deltaId: "delta_1",
      materialityFloor: "high",
      finalMateriality: "high",
      validatorResults: [
        { name: "source-policy", accepted: true, reason: "Primary source" },
        { name: "citation", accepted: false, reason: "Locator missing" }
      ],
      accepted: false,
      rejectionReasons: ["citation gate failed"]
    });

    expect(validated.accepted).toBe(false);
    expect(() => PreparedDeltaSchema.parse({
      id: "delta_1",
      projectId: "project_acme",
      runId: "run_1",
      baselineId: "baseline_1",
      eventIds: [],
      factIds: [],
      sourceDocumentIds: [],
      entityIds: [],
      predicates: [],
      conflictGroupIds: [],
      candidateClaimIds: [],
      candidateWatchpointIds: [],
      deterministicMatches: [],
      unresolvedReasons: [],
      inputHash: "not-a-sha256"
    })).toThrow();
  });

  it("supports structured generic Watchpoint criteria while preserving legacy Watchpoints", () => {
    const watchpoint = WatchpointSchema.parse({
      id: "watchpoint_demand",
      title: "Demand slowdown",
      description: "Monitor demand evidence.",
      relatedClaimIds: ["claim_1"],
      kind: "monitor",
      match: {
        entityIds: ["entity_acme"],
        predicates: ["demand_growth"],
        eventTypes: ["guidance"],
        relationshipIds: ["relationship_1"]
      },
      status: "active"
    });

    expect(watchpoint.match?.predicates).toEqual(["demand_growth"]);
    expect(() => WatchpointSchema.parse({
      id: "watchpoint_empty",
      title: "Empty",
      description: "Invalid.",
      relatedClaimIds: [],
      match: {},
      status: "active"
    })).toThrow();
    expect(() => WatchpointSchema.parse({
      id: "watchpoint_expression",
      title: "Expression",
      description: "Invalid.",
      relatedClaimIds: [],
      match: { expression: "run('unsafe')" },
      status: "active"
    })).toThrow();
    expect(() => WatchpointSchema.parse({
      id: "watchpoint_path",
      title: "Path",
      description: "Invalid.",
      relatedClaimIds: [],
      match: { entityIds: ["../outside"] },
      status: "active"
    })).toThrow();
    expect(WatchpointSchema.parse({
      id: "watchpoint_legacy",
      title: "Legacy",
      description: "Still valid.",
      relatedClaimIds: [],
      status: "active"
    }).match).toBeUndefined();
  });

  it("validates event ids before they can become grouping keys", () => {
    expect(EventIdSchema.parse("event_guidance_1")).toBe("event_guidance_1");
    expect(() => EventIdSchema.parse("../outside")).toThrow();
  });
});
