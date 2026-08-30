import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PreparedDelta } from "../domain/types.js";
import { ClaimSchema } from "../domain/schemas.js";
import { initializeProject } from "../project/initialize.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { commitChangeRun, scanChanges } from "./scanner.js";
import { hashImpactAssessment } from "./assessment-hash.js";

const assessmentWithHash = (assessment: Record<string, unknown>) => ({
  ...assessment,
  outputHash: hashImpactAssessment(assessment)
});

async function setupProject(includeUnmatched = true) {
  const root = await mkdtemp(join(tmpdir(), "research-scanner-integration-"));
  const claim = {
    id: "claim_demand",
    title: "Demand",
    statement: "Demand remains durable.",
    status: "active" as const,
    evidenceStrength: "moderate" as const,
    evidenceLinks: ["evidence_1"],
    risks: [],
    catalysts: [],
    invalidationConditions: [],
    openQuestions: [],
    version: 1,
    updatedAt: "2026-08-30T00:00:00Z"
  };
  const fact = {
    id: "fact_matched",
    subjectEntityId: "entity_acme",
    predicate: "demand_growth",
    value: "increasing",
    period: "2026-Q3",
    sourceDocumentId: "doc_matched",
    sourceLocator: "page:1",
    extractionStatus: "reviewed" as const,
    eventId: "event_matched"
  };
  const document = {
    id: "doc_matched",
    title: "Disclosure",
    sourceClass: "primary" as const,
    publisher: "Example Company",
    observedAt: "2026-08-30T00:00:00Z",
    originalPath: "sources/official/disclosure.txt",
    contentHash: "a".repeat(64),
    parseStatus: "parsed" as const
  };

  await initializeProject({
    root,
    id: "project_acme",
    name: "Acme Research",
    primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } },
    now: "2026-08-30T00:00:00Z"
  });
  await new BaselineStore({ root }).writeAccepted({
    id: "baseline_accepted",
    projectId: "project_acme",
    acceptedAt: "2026-08-30T00:00:00Z",
    claimVersions: { claim_demand: 1 },
    factIds: ["fact_old"],
    relationshipIds: [],
    watchpointIds: []
  }, "# Accepted\n");
  await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(claim, "# Demand\n");
  await writeFile(join(root, "research", "evidence-links.jsonl"), `${JSON.stringify({
    id: "evidence_1",
    claimId: "claim_demand",
    factId: "fact_matched",
    sourceDocumentId: "doc_matched",
    stance: "supports",
    sourceLocator: "page:1",
    relevanceReason: "The disclosure supports the demand Claim.",
    freshness: "current"
  })}\n`);

  const documents = [document];
  const facts = [fact];
  if (includeUnmatched) {
    documents.push({ ...document, id: "doc_unmatched", originalPath: "sources/official/unmatched.txt" });
    facts.push({ ...fact, id: "fact_unmatched", predicate: "novel_signal", sourceDocumentId: "doc_unmatched", sourceLocator: "page:2", eventId: "event_unmatched" });
  }
  for (const current of documents) {
    const documentRoot = join(root, "extracted", "documents", current.id);
    await mkdir(documentRoot, { recursive: true });
    await writeFile(join(documentRoot, "metadata.json"), `${JSON.stringify(current)}\n`);
    const documentFacts = facts.filter((currentFact) => currentFact.sourceDocumentId === current.id);
    await writeFile(join(documentRoot, "facts.jsonl"), `${documentFacts.map((currentFact) => JSON.stringify(currentFact)).join("\n")}\n`);
  }
  return { root, claim, fact, document };
}

describe("scanner prepare and commit integration", () => {
  it("commits a deterministic match without fixture answer fields and retains unmatched deltas", async () => {
    const { root, claim } = await setupProject();
    try {
      const before = await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).read(claim.id);
      const result = await scanChanges({ projectRoot: root, runId: "run_integration" });

      expect(result.changes).toHaveLength(1);
      expect(result.changes[0]).toMatchObject({
        classification: "uncertain",
        affectedClaimIds: ["claim_demand"]
      });
      expect(result.changes[0]?.materialityReasons.join(" ")).toMatch(/active claim|deterministic/i);
      expect(result.changes[0]?.provenance?.assessor.kind).toBe("deterministic");
      expect(result.changes[0]?.eventIds).toEqual(["event_matched"]);
      expect(result.unresolved.some((item) => item.deltaId?.includes("event_unmatched"))).toBe(true);
      await expect(access(join(root, "changes", "unresolved", "unresolved_delta_event_unmatched.md"))).resolves.toBeUndefined();
      expect((await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).read(claim.id)).object).toEqual(before.object);
      expect((await readFile(join(root, result.diagnosticsPath), "utf8"))).toContain("event_unmatched");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts a bounded uncertain assessment and rejects an invalid assessment", async () => {
    const { root, claim, fact, document } = await setupProject(false);
    try {
      const preparedDelta: PreparedDelta = {
        id: "delta_event_matched",
        projectId: "project_acme",
        runId: "run_assessment",
        baselineId: "baseline_accepted",
        eventIds: ["event_matched"],
        factIds: [fact.id],
        sourceDocumentIds: [document.id],
        entityIds: [fact.subjectEntityId],
        predicates: [fact.predicate],
        conflictGroupIds: [],
        candidateClaimIds: [],
        candidateWatchpointIds: [],
        deterministicMatches: [],
        unresolvedReasons: [],
        inputHash: "b".repeat(64)
      };
      const common = {
        projectRoot: root,
        preparedRun: { baselineId: "baseline_accepted", deltas: [preparedDelta], unresolved: [], diagnosticsPath: "changes/runs/run_assessment.prepare.json" },
        facts: [fact],
        claims: [claim],
        evidenceLinks: [{
          id: "evidence_1",
          claimId: "claim_demand",
          factId: "fact_matched",
          sourceDocumentId: "doc_matched",
          stance: "supports" as const,
          sourceLocator: "page:1",
          relevanceReason: "Supports demand.",
          freshness: "current" as const
        }],
        relationships: [],
        watchpoints: [],
        documents: [document]
      };
      const valid = await commitChangeRun({
        ...common,
        assessments: [assessmentWithHash({
          id: "assessment_uncertain",
          deltaId: preparedDelta.id,
          deltaInputHash: preparedDelta.inputHash,
          assessor: { kind: "codex_agent", model: "bounded-codex", schemaVersion: "impact-assessment.v1", promptVersion: "prompt.v1", rulesetVersion: "rules.v1" },
          classification: "uncertain",
          affectedClaimIds: ["claim_demand"],
          evidenceLinkIds: ["evidence_1"],
          proposedMateriality: "medium",
          rationale: "The bounded evidence does not establish direction.",
          followUpQuestions: ["What evidence is missing?"]
        })]
      });
      expect(valid.changes).toHaveLength(1);

      const invalid = await commitChangeRun({
        ...common,
        preparedRun: { ...common.preparedRun, deltas: [{ ...preparedDelta, id: "delta_invalid", factIds: ["fact_invalid"], inputHash: "d".repeat(64) }] },
        assessments: [assessmentWithHash({
          id: "assessment_invalid",
          deltaId: "delta_invalid",
          deltaInputHash: "d".repeat(64),
          assessor: { kind: "codex_agent", model: "bounded-codex", schemaVersion: "impact-assessment.v1", promptVersion: "prompt.v1", rulesetVersion: "rules.v1" },
          classification: "strengthen",
          affectedClaimIds: ["claim_demand"],
          evidenceLinkIds: ["evidence_1"],
          proposedMateriality: "medium",
          rationale: "Invalid bounded evidence.",
          followUpQuestions: []
        })]
      });
      expect(invalid.changes).toHaveLength(0);
      expect(invalid.unresolved.some((item) => item.deltaId === "delta_invalid")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
