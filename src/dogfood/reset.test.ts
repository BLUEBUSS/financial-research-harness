import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import { initializeProject } from "../project/initialize.js";
import { parseManifest } from "../project/manifest.js";
import { resetDogfood } from "./reset.js";

function legacyCheckpoint(overrides: Record<string, unknown> = {}) {
  const value = {
    kind: "financial-research-dogfood-checkpoint",
    version: 1,
    projectId: "project_reset",
    window: "baseline",
    sourcePackId: "pack_legacy",
    sourcePackHash: "a".repeat(64),
    profileId: "profile_legacy",
    profileHash: "b".repeat(64),
    parserVersions: { html: "html-v1", xbrl: "xbrl-v1", pdf: "pdf-v1" },
    sourceIds: [],
    candidateIds: [],
    candidateCount: 0,
    factCount: 0,
    deltaCount: 0,
    changeCount: 0,
    inputHash: "c".repeat(64),
    outputHash: "d".repeat(64),
    stage: "pending_review",
    warnings: ["legacy warning"],
    diagnostics: ["legacy diagnostic"],
    nextRequiredAction: "review"
  };
  return { ...value, ...overrides, checkpointHash: createHash("sha256").update(canonicalJson({ ...value, ...overrides }), "utf8").digest("hex") };
}

async function setupRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dogfood-reset-"));
  await initializeProject({ root, id: "project_reset", name: "Reset Project", primaryEntity: { id: "entity_reset", type: "company", name: "Reset", aliases: [], identifiers: { symbol: "RST" } }, now: "2026-09-01T00:00:00Z" });
  return root;
}

async function writeActiveCheckpoint(root: string, value = legacyCheckpoint()): Promise<void> {
  await mkdir(join(root, ".research", "dogfood"), { recursive: true });
  await writeFile(join(root, ".research", "dogfood", "baseline.checkpoint.json"), `${JSON.stringify(value)}\n`);
}

describe("safe dogfood checkpoint reset", () => {
  it("archives a legacy checkpoint with audit metadata and preserves all source-derived state", async () => {
    const root = await setupRoot();
    const original = join(root, "sources", "originals", "sha256", "aa", `${"a".repeat(64)}.html`);
    const lock = join(root, "source-pack.lock.json");
    const artifact = join(root, "extracted", "documents", "doc_v1", "html-v1", "artifacts.jsonl");
    try {
      await mkdir(join(root, "sources", "originals", "sha256", "aa"), { recursive: true });
      await mkdir(join(root, "extracted", "documents", "doc_v1", "html-v1"), { recursive: true });
      await writeFile(original, "original");
      await writeFile(lock, "lock");
      await writeFile(artifact, "artifact");
      await writeActiveCheckpoint(root);
      const result = await resetDogfood({ projectRoot: root, window: "baseline", reason: "recalibrate xbrl context semantics", reviewer: "calibration_user", now: "2026-09-01T01:00:00Z" });
      expect(result.status).toBe("archived");
      expect(result.archivePath).toContain("baseline-");
      const archive = JSON.parse(await readFile(result.archivePath!, "utf8"));
      expect(archive.version).toBe(1);
      const audit = JSON.parse(await readFile(result.auditPath!, "utf8"));
      expect(audit).toMatchObject({ reason: "recalibrate xbrl context semantics", reviewer: "calibration_user", window: "baseline" });
      await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).rejects.toThrow();
      await expect(access(original)).resolves.toBeUndefined();
      await expect(access(lock)).resolves.toBeUndefined();
      await expect(access(artifact)).resolves.toBeUndefined();
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "nothing left" })).resolves.toMatchObject({ status: "nothing_to_reset" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses reset when the checkpoint has candidates or the project has an accepted baseline", async () => {
    const root = await setupRoot();
    try {
      await writeActiveCheckpoint(root, legacyCheckpoint({ candidateIds: ["candidate_1"] }));
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "try reset" })).rejects.toThrow(/candidate|review|fact|baseline/i);
      await writeActiveCheckpoint(root);
      const manifestPath = join(root, "research-project.yaml");
      await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\nacceptedBaselineId: baseline_live\n`);
      expect(parseManifest(await readFile(manifestPath, "utf8")).acceptedBaselineId).toBe("baseline_live");
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "try reset" })).rejects.toThrow(/accepted baseline|baseline/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses reset when promoted Fact state exists", async () => {
    const root = await setupRoot();
    try {
      await mkdir(join(root, "extracted", "documents", "doc_fact"), { recursive: true });
      await writeFile(join(root, "extracted", "documents", "doc_fact", "facts.jsonl"), `${JSON.stringify({ id: "fact_1", subjectEntityId: "entity_reset", predicate: "revenue", value: "1", sourceDocumentId: "doc_fact", sourceLocator: "synthetic", extractionStatus: "reviewed" })}\n`);
      await writeActiveCheckpoint(root);
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "try reset" })).rejects.toThrow(/Fact|promot/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
