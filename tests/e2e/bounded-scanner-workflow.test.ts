import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaimSchema, WatchpointSchema } from "../../src/domain/schemas.js";
import type { Claim, EvidenceLink, Fact, PreparedDelta, SourceDocument } from "../../src/domain/types.js";
import { hashImpactAssessment } from "../../src/change/assessment-hash.js";
import { commitChangeRun, scanChanges } from "../../src/change/scanner.js";
import { prepareChangeRun } from "../../src/change/prepare-deltas.js";
import { initializeProject } from "../../src/project/initialize.js";
import { parseManifest } from "../../src/project/manifest.js";
import { ProposalStore } from "../../src/proposal/proposal-store.js";
import { BaselineStore } from "../../src/storage/baseline-store.js";
import { MarkdownObjectStore } from "../../src/storage/object-store.js";

describe("bounded scanner generic company E2E", () => {
  it("prepares, matches, assesses, commits, retains unresolved, and advances the accepted baseline", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-bounded-e2e-"));
    const claim: Claim = {
      id: "claim_demand",
      title: "Demand",
      statement: "Demand remains durable.",
      status: "active",
      evidenceStrength: "moderate",
      evidenceLinks: ["evidence_demand"],
      risks: [],
      catalysts: [],
      invalidationConditions: [],
      openQuestions: [],
      version: 1,
      updatedAt: "2026-08-30T00:00:00Z"
    };
    const demandFact: Fact = {
      id: "fact_demand_new",
      subjectEntityId: "entity_acme",
      predicate: "demand_growth",
      value: "increasing",
      period: "2026-Q3",
      sourceDocumentId: "doc_demand",
      sourceLocator: "page:1",
      extractionStatus: "reviewed"
    };
    const unmatchedFact: Fact = {
      id: "fact_unmatched",
      subjectEntityId: "entity_acme",
      predicate: "novel_signal",
      value: "unknown",
      period: "2026-Q3",
      sourceDocumentId: "doc_unmatched",
      sourceLocator: "page:2",
      extractionStatus: "reviewed"
    };
    const documents: SourceDocument[] = [
      {
        id: "doc_demand",
        title: "Demand disclosure",
        sourceClass: "primary",
        publisher: "Example Company",
        observedAt: "2026-08-30T00:00:00Z",
        originalPath: "sources/official/demand.txt",
        contentHash: "a".repeat(64),
        parseStatus: "parsed"
      },
      {
        id: "doc_unmatched",
        title: "Unmatched disclosure",
        sourceClass: "primary",
        publisher: "Example Company",
        observedAt: "2026-08-30T00:00:00Z",
        originalPath: "sources/official/unmatched.txt",
        contentHash: "b".repeat(64),
        parseStatus: "parsed"
      }
    ];
    const evidence: EvidenceLink = {
      id: "evidence_demand",
      claimId: "claim_demand",
      factId: demandFact.id,
      sourceDocumentId: demandFact.sourceDocumentId,
      stance: "supports",
      sourceLocator: demandFact.sourceLocator,
      relevanceReason: "The disclosure supports the demand Claim.",
      freshness: "current"
    };

    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: {
          id: "entity_acme",
          type: "company",
          name: "Acme Corporation",
          aliases: [],
          identifiers: { registry: "acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await new BaselineStore({ root }).writeAccepted({
        id: "baseline_initial",
        projectId: "project_acme",
        acceptedAt: "2026-08-30T00:00:00Z",
        claimVersions: { [claim.id]: claim.version },
        factIds: ["fact_old"],
        relationshipIds: [],
        watchpointIds: []
      }, "# Initial baseline\n");
      const claims = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
      await claims.write(claim, "# Demand\n");
      await writeFile(join(root, "research", "evidence-links.jsonl"), `${JSON.stringify(evidence)}\n`);
      await new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema }).write({
        id: "watchpoint_demand",
        title: "Demand watchpoint",
        description: "Watch demand growth.",
        relatedClaimIds: [claim.id],
        kind: "monitor",
        match: { entityIds: ["entity_acme"], predicates: ["demand_growth"] },
        status: "active"
      }, "# Demand watchpoint\n");

      for (const [document, fact] of [[documents[0], demandFact], [documents[1], unmatchedFact]] as const) {
        const documentRoot = join(root, "extracted", "documents", document.id);
        await mkdir(documentRoot, { recursive: true });
        await writeFile(join(documentRoot, "metadata.json"), `${JSON.stringify(document)}\n`);
        await writeFile(join(documentRoot, "facts.jsonl"), `${JSON.stringify({ ...fact, eventId: fact.id === demandFact.id ? "event_demand" : "event_unmatched" })}\n`);
      }

      const prepared = await prepareChangeRun({ projectRoot: root, runId: "run_bounded_e2e" });
      expect(prepared.deltas).toHaveLength(2);
      expect(prepared.deltas.every((delta) => !("classification" in delta))).toBe(true);
      const demandDelta = prepared.deltas.find((delta) => delta.factIds.includes(demandFact.id)) as PreparedDelta;
      const before = (await claims.read(claim.id)).object;
      const withoutHash = {
        id: "assessment_bounded",
        deltaId: demandDelta.id,
        deltaInputHash: demandDelta.inputHash,
        assessor: {
          kind: "codex_agent" as const,
          model: "bounded-codex",
          schemaVersion: "impact-assessment.v1",
          promptVersion: "prompt.v1",
          rulesetVersion: "rules.v1"
        },
        classification: "uncertain" as const,
        affectedClaimIds: [claim.id],
        evidenceLinkIds: [evidence.id],
        proposedMateriality: "medium" as const,
        rationale: "The bounded assessment preserves uncertainty.",
        followUpQuestions: ["What evidence resolves direction?"]
      };
      const result = await commitChangeRun({
        projectRoot: root,
        preparedRun: prepared,
        facts: [demandFact, unmatchedFact],
        claims: [claim],
        evidenceLinks: [evidence],
        relationships: [],
        watchpoints: [{
          id: "watchpoint_demand",
          title: "Demand watchpoint",
          description: "Watch demand growth.",
          relatedClaimIds: [claim.id],
          kind: "monitor",
          match: { entityIds: ["entity_acme"], predicates: ["demand_growth"] },
          status: "active"
        }],
        documents,
        assessments: [{ ...withoutHash, outputHash: hashImpactAssessment(withoutHash) }]
      });

      expect(result.changes).toHaveLength(1);
      expect(result.changes[0]).toMatchObject({
        eventIds: ["event_demand"],
        affectedClaimIds: [claim.id],
        classification: "uncertain",
        provenance: { assessor: { kind: "codex_agent" } }
      });
      expect(result.changes[0]?.provenance?.ruleIds).toContain("watchpoint_demand");
      expect(result.unresolved.some((item) => item.deltaId?.includes("event_unmatched"))).toBe(true);
      expect((await claims.read(claim.id)).object).toEqual(before);

      const proposal = new ProposalStore({ root, projectId: "project_acme" });
      await proposal.create({
        id: "proposal_bounded_accept",
        changeId: result.changes[0]?.id ?? "change_missing",
        targetObjectType: "claim",
        targetObjectId: claim.id,
        before,
        after: { ...before, statement: "Demand is strengthening." },
        rationale: "User confirmed the bounded update.",
        evidenceLinks: [evidence.id],
        status: "pending"
      });
      await proposal.review("proposal_bounded_accept", "accept", { reviewedAt: "2026-08-31T00:00:00Z" });
      const manifest = parseManifest(await readFile(join(root, "research-project.yaml"), "utf8"));
      const accepted = await new BaselineStore({ root }).read("baseline_proposal_bounded_accept");
      expect(manifest.acceptedBaselineId).toBe("baseline_proposal_bounded_accept");
      expect(accepted.object.claimVersions).toEqual({ [claim.id]: 2 });
      expect(accepted.object.factIds).toEqual([demandFact.id, unmatchedFact.id]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an old assessment after the same Fact changes, then accepts a re-prepared hash", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-toctou-e2e-"));
    const claim: Claim = {
      id: "claim_demand",
      title: "Demand",
      statement: "Demand remains durable.",
      status: "active",
      evidenceStrength: "moderate",
      evidenceLinks: ["evidence_demand"],
      risks: [],
      catalysts: [],
      invalidationConditions: [],
      openQuestions: [],
      version: 1,
      updatedAt: "2026-08-30T00:00:00Z"
    };
    const document: SourceDocument = {
      id: "doc_demand",
      title: "Demand disclosure",
      sourceClass: "primary",
      publisher: "Example Company",
      observedAt: "2026-08-30T00:00:00Z",
      originalPath: "sources/official/demand.txt",
      contentHash: "a".repeat(64),
      parseStatus: "parsed"
    };
    const fact: Fact = {
      id: "fact_demand_new",
      subjectEntityId: "entity_acme",
      predicate: "demand_growth",
      value: "increasing",
      period: "2026-Q3",
      sourceDocumentId: document.id,
      sourceLocator: "page:1",
      extractionStatus: "reviewed"
    };
    const evidence: EvidenceLink = {
      id: "evidence_demand",
      claimId: claim.id,
      factId: fact.id,
      sourceDocumentId: document.id,
      stance: "supports",
      sourceLocator: fact.sourceLocator,
      relevanceReason: "Supports demand.",
      freshness: "current"
    };

    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } },
        now: "2026-08-30T00:00:00Z"
      });
      await new BaselineStore({ root }).writeAccepted({
        id: "baseline_initial",
        projectId: "project_acme",
        acceptedAt: "2026-08-30T00:00:00Z",
        claimVersions: { [claim.id]: 1 },
        factIds: ["fact_old"],
        relationshipIds: [],
        watchpointIds: []
      }, "# Initial\n");
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(claim, "# Demand\n");
      await writeFile(join(root, "research", "evidence-links.jsonl"), `${JSON.stringify(evidence)}\n`);
      const documentRoot = join(root, "extracted", "documents", document.id);
      await mkdir(documentRoot, { recursive: true });
      await writeFile(join(documentRoot, "metadata.json"), `${JSON.stringify(document)}\n`);
      const factsPath = join(documentRoot, "facts.jsonl");
      await writeFile(factsPath, `${JSON.stringify({ ...fact, eventId: "event_demand" })}\n`);

      const prepared = await prepareChangeRun({ projectRoot: root, runId: "run_old" });
      const oldDelta = prepared.deltas[0];
      const oldAssessmentBase = {
        id: "assessment_old",
        deltaId: oldDelta.id,
        deltaInputHash: oldDelta.inputHash,
        assessor: { kind: "codex_agent" as const, model: "bounded-codex", schemaVersion: "impact-assessment.v1", promptVersion: "prompt.v1", rulesetVersion: "rules.v1" },
        classification: "uncertain" as const,
        affectedClaimIds: [claim.id],
        evidenceLinkIds: [evidence.id],
        proposedMateriality: "medium" as const,
        rationale: "Old bounded assessment.",
        followUpQuestions: []
      };
      const oldAssessment = { ...oldAssessmentBase, outputHash: hashImpactAssessment(oldAssessmentBase) };

      await writeFile(factsPath, `${JSON.stringify({ ...fact, value: "decreasing", eventId: "event_demand" })}\n`);
      const staleCommit = await scanChanges({ projectRoot: root, runId: "run_stale", assessments: [oldAssessment] });
      expect(staleCommit.changes).toHaveLength(0);
      expect(staleCommit.unresolved.some((item) => item.stage === "assessment" && /deltaInputHash|prepared delta input/i.test(item.reason))).toBe(true);

      const refreshed = await prepareChangeRun({ projectRoot: root, runId: "run_fresh" });
      const freshDelta = refreshed.deltas[0];
      const freshAssessmentBase = { ...oldAssessmentBase, id: "assessment_fresh", deltaId: freshDelta.id, deltaInputHash: freshDelta.inputHash, rationale: "Fresh bounded assessment." };
      const freshCommit = await commitChangeRun({
        projectRoot: root,
        preparedRun: refreshed,
        facts: [{ ...fact, value: "decreasing" }],
        claims: [claim],
        evidenceLinks: [evidence],
        relationships: [],
        watchpoints: [],
        documents: [document],
        assessments: [{ ...freshAssessmentBase, outputHash: hashImpactAssessment(freshAssessmentBase) }]
      });
      expect(freshCommit.changes).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
