import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initializeProject } from "../project/initialize.js";
import { importSourceDocument } from "../source/import-source.js";
import { ClaimSchema } from "../domain/schemas.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { openIndexDatabase } from "./database.js";
import { rebuildIndex } from "./rebuild.js";

describe("rebuildable research index", () => {
  it("rebuilds documents and claims after the SQLite file is deleted", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-index-"));
    const inputPath = join(root, "filing.pdf");
    await import("node:fs/promises").then(({ writeFile }) => writeFile(inputPath, "immutable source"));
    const claim = {
      id: "claim_acme_demand",
      title: "Demand remains durable",
      statement: "The company has durable demand.",
      status: "active" as const,
      evidenceStrength: "moderate" as const,
      userConviction: "medium" as const,
      evidenceLinks: ["evidence_1"],
      risks: [],
      catalysts: [],
      invalidationConditions: [],
      openQuestions: [],
      version: 1,
      updatedAt: "2026-08-30T00:00:00Z"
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
          aliases: ["Acme"],
          identifiers: { registry: "example-acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      const document = await importSourceDocument({
        projectRoot: root,
        inputPath,
        sourceClass: "primary",
        publisher: "Example Company",
        now: "2026-08-30T00:00:00Z"
      });
      await new MarkdownObjectStore({
        root,
        directory: "research/claims",
        schema: ClaimSchema
      }).write(claim, "## Statement\n\nA durable demand claim.\n");

      const sourceBefore = await readFile(join(root, document.originalPath), "utf8");
      const claimBefore = await readFile(join(root, "research", "claims", `${claim.id}.md`), "utf8");
      const databasePath = join(root, ".research", "index.sqlite");
      await unlink(databasePath).catch(() => undefined);

      const result = await rebuildIndex(root);
      const database = openIndexDatabase(root);
      try {
        expect(result.counts).toEqual({ documents: 1, claims: 1 });
        expect(database.documents()).toHaveLength(1);
        expect(database.documents()[0]?.id).toBe(document.id);
        expect(database.claims()).toHaveLength(1);
        expect(database.claims()[0]?.id).toBe(claim.id);
      } finally {
        database.close();
      }

      expect(await readFile(join(root, document.originalPath), "utf8")).toBe(sourceBefore);
      expect(await readFile(join(root, "research", "claims", `${claim.id}.md`), "utf8")).toBe(claimBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
