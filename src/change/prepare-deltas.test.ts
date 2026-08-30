import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BaselineStore } from "../storage/baseline-store.js";
import { initializeProject } from "../project/initialize.js";
import { prepareChangeRun } from "./prepare-deltas.js";

const fact = (overrides: Record<string, unknown>) => ({
  id: "fact_default",
  subjectEntityId: "entity_acme",
  predicate: "demand_growth",
  value: "increasing",
  period: "2026-Q3",
  sourceDocumentId: "doc_default",
  sourceLocator: "page:1",
  extractionStatus: "reviewed",
  ...overrides
});

describe("deterministic delta preparation", () => {
  it("prepares grouped deltas from unlabelled facts and preserves unresolved metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-delta-"));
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
      await new BaselineStore({ root }).writeAccepted(
        {
          id: "baseline_accepted",
          projectId: "project_acme",
          acceptedAt: "2026-08-30T00:00:00Z",
          claimVersions: {},
          factIds: ["fact_old"],
          relationshipIds: [],
          watchpointIds: []
        },
        "# Accepted baseline\n"
      );

      const sourceDocuments = [
        { id: "doc_a", upstreamSourceId: "upstream_shared" },
        { id: "doc_b", upstreamSourceId: "upstream_shared" },
        { id: "doc_conflict" },
        { id: "doc_missing" },
        { id: "doc_orphan" }
      ];
      for (const document of sourceDocuments) {
        const documentRoot = join(root, "extracted", "documents", document.id);
        await mkdir(documentRoot, { recursive: true });
        if (document.id !== "doc_missing") {
          await writeFile(join(documentRoot, "metadata.json"), `${JSON.stringify({
            id: document.id,
            title: document.id,
            sourceClass: "primary",
            publisher: "Example Company",
            observedAt: "2026-08-30T00:00:00Z",
            originalPath: `sources/official/${document.id}.txt`,
            contentHash: "a".repeat(64),
            upstreamSourceId: document.upstreamSourceId,
            parseStatus: "parsed"
          })}\n`);
        }
      }
      await writeFile(join(root, "extracted", "documents", "doc_a", "facts.jsonl"), `${JSON.stringify(fact({
        id: "fact_supply_a",
        sourceDocumentId: "doc_a",
        eventId: "event_shared"
      }))}\n`);
      await writeFile(join(root, "extracted", "documents", "doc_b", "facts.jsonl"), `${JSON.stringify(fact({
        id: "fact_supply_b",
        sourceDocumentId: "doc_b",
        eventId: "event_shared"
      }))}\n`);
      await writeFile(join(root, "extracted", "documents", "doc_conflict", "facts.jsonl"), `${JSON.stringify(fact({
        id: "fact_conflict",
        sourceDocumentId: "doc_conflict",
        eventId: "event_conflict",
        conflictGroupId: "conflict_1"
      }))}\n`);
      await writeFile(join(root, "extracted", "documents", "doc_missing", "facts.jsonl"), `${JSON.stringify(fact({
        id: "fact_missing_source",
        sourceDocumentId: "doc_missing",
        eventId: "event_missing"
      }))}\n`);
      await writeFile(join(root, "extracted", "documents", "doc_orphan", "facts.jsonl"), "{not valid json}\n");

      const first = await prepareChangeRun({ projectRoot: root, runId: "run_prepare" });
      const second = await prepareChangeRun({ projectRoot: root, runId: "run_prepare" });

      expect(first.deltas).toHaveLength(3);
      expect(first.deltas.find((delta) => delta.id === "delta_event_shared")?.factIds).toEqual([
        "fact_supply_a",
        "fact_supply_b"
      ]);
      expect(first.deltas.find((delta) => delta.id === "delta_event_conflict")?.conflictGroupIds).toEqual(["conflict_1"]);
      expect(first.deltas.find((delta) => delta.id === "delta_event_missing")?.unresolvedReasons.join(" ")).toMatch(/metadata|source/i);
      expect(first.deltas.every((delta) => !(
        "classification" in delta || "materiality" in delta || "evidenceLinkIds" in delta
      ))).toBe(true);
      expect(first.deltas.map((delta) => delta.inputHash)).toEqual(second.deltas.map((delta) => delta.inputHash));
      expect(JSON.parse(await readFile(join(root, first.diagnosticsPath), "utf8")).unresolved).toHaveLength(2);
      expect(first.unresolved.some((item) =>
        item.deltaId === undefined &&
        item.stage === "facts" &&
        item.sourceDocumentId === "doc_orphan" &&
        item.path.endsWith("facts.jsonl") &&
        item.line === 1 &&
        /malformed/i.test(item.reason)
      )).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a baseline whose project id differs from the manifest project", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-delta-consistency-"));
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
      await writeFile(join(root, ".research", "baselines", "baseline_bad.json"), JSON.stringify({
        id: "baseline_bad",
        projectId: "project_other",
        acceptedAt: "2026-08-30T00:00:00Z",
        claimVersions: {},
        factIds: [],
        relationshipIds: [],
        watchpointIds: []
      }));
      const manifestPath = join(root, "research-project.yaml");
      const manifest = await readFile(manifestPath, "utf8");
      await writeFile(manifestPath, `${manifest}acceptedBaselineId: baseline_bad\n`);

      await expect(prepareChangeRun({ projectRoot: root, runId: "run_bad_baseline" })).rejects.toThrow(/project/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
