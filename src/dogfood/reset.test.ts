import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import { initializeProject } from "../project/initialize.js";
import { parseManifest } from "../project/manifest.js";
import { CandidateReviewEventSchema, FactCandidateSchema } from "../domain/schemas.js";
import { CandidateStore } from "../candidates/candidate-store.js";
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

  it("refuses a valid-hash state containing only an orphan review event", async () => {
    const root = await setupRoot();
    try {
      const hash = "e".repeat(64);
      const candidate = FactCandidateSchema.parse({ kind: "fact_candidate", id: "candidate_orphan", version: 1, candidateType: "structured", riskTier: "high", status: "pending_review", subjectEntityId: "entity_reset", predicate: "revenue", value: "1", unit: "USD", period: "2025-01-01", sourceClass: "primary", sourceArtifactIds: ["artifact_orphan"], provenance: [{ artifactId: "artifact_orphan", sourceDocumentId: "doc_orphan", sourceHash: hash, sourceClass: "primary", locator: { sourceHash: hash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }], ruleId: "rule_orphan", inputHash: hash, profileId: "profile_orphan", profileHash: hash, ruleHash: hash });
      const event = CandidateReviewEventSchema.parse({ kind: "candidate_review_event", id: "review_orphan_1", candidateId: candidate.id, candidateVersion: 1, candidateHash: new CandidateStore({ root, projectId: "project_reset" }).hash(candidate), action: "defer", reviewer: "user", reason: "orphan review", reviewedAt: "2026-09-01T01:00:00Z", before: candidate, after: { ...candidate, status: "deferred" } });
      const state = { kind: "candidate-state", version: 1, candidates: [], reviewEvents: [event] };
      const stateHash = createHash("sha256").update(canonicalJson(state), "utf8").digest("hex");
      await mkdir(join(root, "candidates"), { recursive: true });
      await writeFile(join(root, "candidates", "state.json"), `${JSON.stringify(state)}\n`);
      await writeFile(join(root, "candidates", "manifest.json"), `${JSON.stringify({ kind: "candidate-state-manifest", version: 1, candidateCount: 0, reviewEventCount: 1, stateHash, projectId: "project_reset" })}\n`);
      await writeActiveCheckpoint(root);
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "try reset" })).rejects.toThrow(/review|lifecycle|candidate/i);
      await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses malformed JSON and schema-invalid Facts instead of treating them as zero", async () => {
    for (const content of ["{not json}\n", `${JSON.stringify({ id: "fact_invalid" })}\n`]) {
      const root = await setupRoot();
      try {
        await mkdir(join(root, "extracted", "documents", "doc_bad"), { recursive: true });
        await writeFile(join(root, "extracted", "documents", "doc_bad", "facts.jsonl"), content);
        await writeActiveCheckpoint(root);
        await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "try reset" })).rejects.toThrow(/Facts|fact|integrity|parse/i);
        await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).resolves.toBeUndefined();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("does not overwrite an existing archive destination", async () => {
    const root = await setupRoot();
    try {
      const checkpoint = legacyCheckpoint();
      await writeActiveCheckpoint(root, checkpoint);
      const archiveDir = join(root, ".research", "dogfood", "archive");
      await mkdir(archiveDir, { recursive: true });
      const archivePath = join(archiveDir, `baseline-${checkpoint.checkpointHash}.checkpoint.json`);
      await writeFile(archivePath, "different archive");
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "collision" })).rejects.toThrow(/archive|exists|overwrite/i);
      expect(await readFile(archivePath, "utf8")).toBe("different archive");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("archives checkpoint-referenced pending candidates only when explicitly enabled", async () => {
    const root = await setupRoot();
    try {
      const hash = "f".repeat(64);
      const pending = FactCandidateSchema.parse({ kind: "fact_candidate", id: "candidate_pending", version: 1, candidateType: "structured", riskTier: "high", status: "pending_review", subjectEntityId: "entity_reset", predicate: "revenue", value: "1", unit: "USD", period: "2025-01-01", sourceClass: "primary", sourceArtifactIds: ["artifact_pending"], provenance: [{ artifactId: "artifact_pending", sourceDocumentId: "doc_pending", sourceHash: hash, sourceClass: "primary", locator: { sourceHash: hash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }], ruleId: "rule_pending", inputHash: hash, profileId: "profile_pending", profileHash: hash, ruleHash: hash });
      await new CandidateStore({ root, projectId: "project_reset" }).create(pending);
      await writeActiveCheckpoint(root, legacyCheckpoint({ candidateIds: [pending.id] }));
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "calibrate duplicate candidates" })).rejects.toThrow(/candidate/i);
      const result = await resetDogfood({ projectRoot: root, window: "baseline", reason: "calibrate duplicate candidates", reviewer: "calibration_user", archivePendingCandidates: true });
      expect(result.status).toBe("archived");
      await expect(access(join(root, ".research", "candidates", "archive"))).resolves.toBeUndefined();
      await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("validates archived checkpoint candidates even when active lifecycle is already empty", async () => {
    const root = await setupRoot();
    try {
      const hash = "1".repeat(64);
      const pending = FactCandidateSchema.parse({ kind: "fact_candidate", id: "candidate_archived", version: 1, candidateType: "structured", riskTier: "high", status: "pending_review", subjectEntityId: "entity_reset", predicate: "revenue", value: "1", unit: "USD", period: "2025-01-01", sourceClass: "primary", sourceArtifactIds: ["artifact_archived"], provenance: [{ artifactId: "artifact_archived", sourceDocumentId: "doc_archived", sourceHash: hash, sourceClass: "primary", locator: { sourceHash: hash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }], ruleId: "rule_archived", inputHash: hash, profileId: "profile_archived", profileHash: hash, ruleHash: hash });
      const store = new CandidateStore({ root, projectId: "project_reset" });
      await store.create(pending);
      await writeActiveCheckpoint(root, legacyCheckpoint({ candidateIds: [pending.id] }));
      await store.archivePending({ ids: [pending.id], reason: "prepare reset", reviewer: "calibration_user", now: "2026-09-01T01:00:00Z" });
      const archivePath = join(root, ".research", "candidates", "archive", `${pending.id}-${store.hash(pending)}.json`);
      await rm(archivePath);
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "calibrate duplicate candidates", reviewer: "calibration_user", archivePendingCandidates: true })).rejects.toThrow(/archive|candidate|hash|schema/i);
      await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a tampered archived checkpoint candidate before moving the checkpoint", async () => {
    const root = await setupRoot();
    try {
      const hash = "2".repeat(64);
      const pending = FactCandidateSchema.parse({ kind: "fact_candidate", id: "candidate_tampered", version: 1, candidateType: "structured", riskTier: "high", status: "pending_review", subjectEntityId: "entity_reset", predicate: "revenue", value: "1", unit: "USD", period: "2025-01-01", sourceClass: "primary", sourceArtifactIds: ["artifact_tampered"], provenance: [{ artifactId: "artifact_tampered", sourceDocumentId: "doc_tampered", sourceHash: hash, sourceClass: "primary", locator: { sourceHash: hash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }], ruleId: "rule_tampered", inputHash: hash, profileId: "profile_tampered", profileHash: hash, ruleHash: hash });
      const store = new CandidateStore({ root, projectId: "project_reset" });
      await store.create(pending);
      await writeActiveCheckpoint(root, legacyCheckpoint({ candidateIds: [pending.id] }));
      await store.archivePending({ ids: [pending.id], reason: "prepare reset", reviewer: "calibration_user", now: "2026-09-01T01:00:00Z" });
      const archivePath = join(root, ".research", "candidates", "archive", `${pending.id}-${store.hash(pending)}.json`);
      await writeFile(archivePath, "tampered archive\n");
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "calibrate duplicate candidates", reviewer: "calibration_user", archivePendingCandidates: true })).rejects.toThrow(/archive|candidate|hash|schema/i);
      await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects the whole reset when one of multiple checkpoint candidates is missing from archive", async () => {
    const root = await setupRoot();
    try {
      const store = new CandidateStore({ root, projectId: "project_reset" });
      const candidates = ["3", "4"].map((digit, index) => FactCandidateSchema.parse({ kind: "fact_candidate", id: `candidate_multi_${index + 1}`, version: 1, candidateType: "structured", riskTier: "high", status: "pending_review", subjectEntityId: "entity_reset", predicate: "revenue", value: `${index + 1}`, unit: "USD", period: "2025-01-01", sourceClass: "primary", sourceArtifactIds: [`artifact_multi_${index + 1}`], provenance: [{ artifactId: `artifact_multi_${index + 1}`, sourceDocumentId: `doc_multi_${index + 1}`, sourceHash: digit.repeat(64), sourceClass: "primary", locator: { sourceHash: digit.repeat(64), pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }], ruleId: `rule_multi_${index + 1}`, inputHash: digit.repeat(64), profileId: `profile_multi_${index + 1}`, profileHash: digit.repeat(64), ruleHash: digit.repeat(64) }));
      for (const candidate of candidates) await store.create(candidate);
      await writeActiveCheckpoint(root, legacyCheckpoint({ candidateIds: candidates.map((candidate) => candidate.id) }));
      await store.archivePending({ ids: candidates.map((candidate) => candidate.id), reason: "prepare reset", reviewer: "calibration_user", now: "2026-09-01T01:00:00Z" });
      await rm(join(root, ".research", "candidates", "archive", `${candidates[1].id}-${store.hash(candidates[1])}.json`));
      await expect(resetDogfood({ projectRoot: root, window: "baseline", reason: "calibrate duplicate candidates", reviewer: "calibration_user", archivePendingCandidates: true })).rejects.toThrow(/archive|candidate|hash|schema/i);
      await expect(access(join(root, ".research", "dogfood", "baseline.checkpoint.json"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
