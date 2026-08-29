import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BaselineSchema, ClaimSchema, SourceDocumentSchema } from "../domain/schemas.js";
import { initializeProject } from "../project/initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { scanChanges } from "./scanner.js";

const fixtureRoot = join(process.cwd(), "fixtures", "nvda", "minimal");

describe("change scanner", () => {
  it("groups fixture events, classifies affected claims, and excludes unrelated facts", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-scan-"));
    const facts = (await readFile(join(fixtureRoot, "new-facts.jsonl"), "utf8"))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const baseline = BaselineSchema.parse(
      JSON.parse(await readFile(join(fixtureRoot, "baseline.json"), "utf8"))
    );

    try {
      await initializeProject({
        root,
        id: "project_reference",
        name: "Reference Company Research",
        primaryEntity: {
          id: "entity_reference",
          type: "company",
          name: "Reference Company",
          aliases: [],
          identifiers: { registry: "reference" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await mkdir(join(root, ".research", "baselines"), { recursive: true });
      await writeFile(join(root, ".research", "baselines", `${baseline.id}.json`), `${JSON.stringify(baseline)}\n`);

      const claimStore = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
      for (const claimId of Object.keys(baseline.claimVersions)) {
        await claimStore.write(
          {
            id: claimId,
            title: claimId,
            statement: `${claimId} statement`,
            status: "active",
            evidenceStrength: "moderate",
            evidenceLinks: [],
            risks: [],
            catalysts: [],
            invalidationConditions: [],
            openQuestions: [],
            version: 1,
            updatedAt: "2026-08-30T00:00:00Z"
          },
          "# Claim\n"
        );
      }

      const sourceClasses: Record<string, "primary" | "verified_external" | "external_signal" | "user_material"> = {
        doc_guidance: "primary",
        doc_supply_a: "external_signal",
        doc_supply_b: "external_signal",
        doc_conflict: "verified_external",
        doc_gap: "primary",
        doc_unrelated: "primary"
      };
      for (const fact of facts) {
        const sourceDocumentId = String(fact.sourceDocumentId);
        const document = SourceDocumentSchema.parse({
          id: sourceDocumentId,
          title: sourceDocumentId,
          sourceClass: sourceClasses[sourceDocumentId],
          publisher: sourceDocumentId.includes("supply") ? "External outlet" : "Reference Company",
          observedAt: "2026-08-30T00:00:00Z",
          originalPath: `sources/external/${sourceDocumentId}.txt`,
          contentHash: "b".repeat(64),
          upstreamSourceId: sourceDocumentId.includes("supply") ? "upstream_shared" : undefined,
          parseStatus: "parsed"
        });
        const documentRoot = join(root, "extracted", "documents", sourceDocumentId);
        await mkdir(documentRoot, { recursive: true });
        await writeFile(join(documentRoot, "metadata.json"), `${JSON.stringify(document)}\n`);
        await writeFile(join(documentRoot, "facts.jsonl"), `${JSON.stringify(fact)}\n`);
      }

      const result = await scanChanges({ projectRoot: root, baselineId: baseline.id, runId: "run_reference" });
      const expected = JSON.parse(await readFile(join(fixtureRoot, "expected-changes.json"), "utf8")) as Array<Record<string, unknown>>;

      expect(result.changes).toHaveLength(expected.length);
      const actual = result.changes.map((change) => ({
        id: change.id,
        affectedClaimIds: change.affectedClaimIds,
        classification: change.classification,
        materiality: change.materiality,
        evidenceLinkIds: change.evidenceLinks,
        inboxVisible: change.inboxVisible
      })).sort((left, right) => String(left.id).localeCompare(String(right.id)));
      expected.sort((left, right) => String(left.id).localeCompare(String(right.id)));
      expect(actual).toEqual(expected);
      expect(result.diagnosticsPath).toMatch(/changes[\\/]runs[\\/]run_reference\.json$/);
      expect(JSON.parse(await readFile(join(root, result.diagnosticsPath), "utf8")).excluded).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses to guess an accepted baseline from filenames", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-scan-pointer-"));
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
      await mkdir(join(root, ".research", "baselines"), { recursive: true });
      const baseline = {
        id: "baseline_old",
        projectId: "project_acme",
        acceptedAt: "2026-08-30T00:00:00Z",
        claimVersions: {},
        factIds: [],
        relationshipIds: [],
        watchpointIds: []
      };
      await writeFile(join(root, ".research", "baselines", "baseline_old.json"), JSON.stringify(baseline));
      await writeFile(join(root, ".research", "baselines", "baseline_new.json"), JSON.stringify({ ...baseline, id: "baseline_new" }));

      await expect(scanChanges({ projectRoot: root, runId: "run_pointer" })).rejects.toThrow(/accepted baseline|pointer/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
