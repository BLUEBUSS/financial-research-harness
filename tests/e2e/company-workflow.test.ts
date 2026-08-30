import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BaselineSchema, ClaimSchema } from "../../src/domain/schemas.js";
import { assembleContext } from "../../src/context/assemble-context.js";
import { openIndexDatabase } from "../../src/index-db/database.js";
import { rebuildIndex } from "../../src/index-db/rebuild.js";
import { initializeProject } from "../../src/project/initialize.js";
import { ProposalStore } from "../../src/proposal/proposal-store.js";
import { MarkdownObjectStore } from "../../src/storage/object-store.js";
import { runCli } from "../../src/cli.js";

describe("generic company research acceptance workflow", () => {
  it("restores context, scans changes, and preserves rejected claims", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-e2e-"));
    const inputPath = join(root, "new-disclosure.txt");
    const output: string[] = [];
    const cli = (args: string[]) => runCli(args, { stdout: (value) => output.push(value) });
    const claimStore = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
    const baseClaim = {
      id: "claim_demand",
      title: "Demand remains durable",
      statement: "Demand is durable.",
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
    const rejectedClaim = { ...baseClaim, id: "claim_risk", title: "Risk remains bounded", statement: "Risk is bounded." };

    try {
      expect((await cli(["init", root, "--symbol", "ACME"]))).toBe(0);
      await claimStore.write(baseClaim, "## Statement\n\nDemand context.\n");
      await claimStore.write(rejectedClaim, "## Statement\n\nRisk context.\n");
      await writeFile(inputPath, "new disclosure");
      const importedText = output.join("");
      output.length = 0;
      expect(await cli(["import", root, inputPath, "--class", "primary"])).toBe(0);
      const imported = JSON.parse(output.at(-1) ?? importedText);
      output.length = 0;

      const baseline = BaselineSchema.parse({
        id: "baseline_accepted",
        projectId: "project_acme",
        acceptedAt: "2026-08-30T00:00:00Z",
        claimVersions: { claim_demand: 1, claim_risk: 1 },
        factIds: ["fact_old"],
        relationshipIds: [],
        watchpointIds: []
      });
      await mkdir(join(root, ".research", "baselines"), { recursive: true });
      await writeFile(join(root, ".research", "baselines", "baseline_accepted.json"), `${JSON.stringify(baseline)}\n`);
      const metadataPath = join(root, "extracted", "documents", imported.documentId, "metadata.json");
      const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
      await writeFile(join(root, "research", "evidence-links.jsonl"), `${JSON.stringify({
        id: "evidence_1",
        claimId: "claim_demand",
        factId: "fact_new",
        sourceDocumentId: metadata.id,
        stance: "supports",
        sourceLocator: "page:1",
        relevanceReason: "The new disclosure supports the demand Claim.",
        freshness: "current"
      })}\n`);
      await writeFile(
        join(root, "extracted", "documents", imported.documentId, "facts.jsonl"),
        `${JSON.stringify({
          id: "fact_new",
          subjectEntityId: "entity_acme",
          predicate: "guidance",
          value: 120,
          unit: "USD",
          period: "2026-Q3",
          asOf: "2026-08-30T00:00:00Z",
          sourceDocumentId: metadata.id,
          sourceLocator: "page:1",
          extractionStatus: "reviewed",
          eventId: "event_guidance"
        })}\n`
      );
      expect(await cli(["scan", root, "--baseline-id", "baseline_accepted", "--run-id", "run_acceptance"])).toBe(0);
      const scan = JSON.parse(output.at(-1) ?? "{}");
      expect(scan.changes[0].affectedClaimIds).toEqual(["claim_demand"]);
      output.length = 0;

      const accepted = await new ProposalStore({ root, projectId: "project_acme" });
      await accepted.create({
        id: "proposal_accept",
        changeId: scan.changes[0].id,
        targetObjectType: "claim",
        targetObjectId: baseClaim.id,
        before: baseClaim,
        after: { ...baseClaim, statement: "Demand is accelerating." },
        rationale: "New disclosure supports the update.",
        evidenceLinks: ["evidence_1"],
        status: "pending"
      });
      await accepted.review("proposal_accept", "accept", { reviewedAt: "2026-08-30T01:00:00Z" });

      const rejected = new ProposalStore({ root, projectId: "project_acme" });
      await rejected.create({
        id: "proposal_reject",
        changeId: scan.changes[0].id,
        targetObjectType: "claim",
        targetObjectId: rejectedClaim.id,
        before: rejectedClaim,
        after: { ...rejectedClaim, statement: "Risk is immaterial." },
        rationale: "Candidate update requires challenge.",
        evidenceLinks: ["evidence_1"],
        status: "pending"
      });
      await rejected.review("proposal_reject", "reject", { reviewedAt: "2026-08-30T01:01:00Z" });
      expect((await claimStore.read(rejectedClaim.id)).object).toEqual(rejectedClaim);

      await rebuildIndex(root);
      const database = openIndexDatabase(root);
      try {
        expect(database.claims()).toHaveLength(2);
      } finally {
        database.close();
      }
      const context = await assembleContext({ projectRoot: root, question: "demand", maxCharacters: 800 });
      expect(context.content).toContain("claim_demand");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
