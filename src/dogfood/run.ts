import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { prepareChangeRun, readPreparedFacts } from "../change/prepare-deltas.js";
import { scanChanges } from "../change/scanner.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import { ExtractionProfileSchema, type ExtractionProfile } from "../candidates/extraction-profile.js";
import { parseManifest } from "../project/manifest.js";
import { buildBaselineCandidate } from "../project/baseline-candidate.js";
import { FactCandidateSchema, SourceDocumentSchema, type SourceDocument } from "../domain/schemas.js";
import { downloadSource } from "../ingestion/download-source.js";
import { SourcePackSchema, type SourcePack } from "../ingestion/source-pack.js";
import { writeParsedArtifacts } from "../parsing/artifact-store.js";
import { parseHtmlDocument } from "../parsing/html-parser.js";
import { parseInlineXbrl } from "../parsing/xbrl-parser.js";
import { parsePdfDocument, type PdfLoader } from "../parsing/pdf-parser.js";
import { withFileMutex } from "../storage/file-mutex.js";

const WindowSchema = z.enum(["baseline", "update"]);
const CheckpointStageSchema = z.enum(["pending_review", "ready_for_baseline", "baseline_awaiting_user_promotion", "baseline_complete", "update_pending_review", "delta_ready", "failure"]);

export const DogfoodCheckpointSchema = z.object({
  kind: z.literal("financial-research-dogfood-checkpoint"),
  version: z.literal(1),
  projectId: z.string().min(1),
  window: WindowSchema,
  sourcePackId: z.string().min(1),
  sourcePackHash: z.string().regex(/^[0-9a-f]{64}$/),
  profileId: z.string().min(1),
  profileHash: z.string().regex(/^[0-9a-f]{64}$/),
  parserVersions: z.object({ html: z.string().min(1), xbrl: z.string().min(1), pdf: z.string().min(1) }).strict(),
  sourceIds: z.array(z.string().min(1)),
  candidateIds: z.array(z.string().min(1)),
  candidateCount: z.number().int().nonnegative(),
  factCount: z.number().int().nonnegative(),
  deltaCount: z.number().int().nonnegative(),
  changeCount: z.number().int().nonnegative(),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  outputHash: z.string().regex(/^[0-9a-f]{64}$/),
  stage: CheckpointStageSchema,
  warnings: z.array(z.string().min(1)),
  diagnostics: z.array(z.string().min(1)),
  nextRequiredAction: z.string().min(1),
  checkpointHash: z.string().regex(/^[0-9a-f]{64}$/)
}).strict();

export type DogfoodCheckpoint = z.infer<typeof DogfoodCheckpointSchema>;

export interface DogfoodRunResult {
  projectId: string;
  window: "baseline" | "update";
  status: z.infer<typeof CheckpointStageSchema>;
  candidateCount: number;
  factCount: number;
  deltaCount: number;
  changeCount: number;
  acceptedBaselineId?: string;
  nextRequiredAction: string;
  warnings: string[];
  diagnostics: string[];
  checkpointPath: string;
  summaryText: string;
}

const parserVersions = { html: "html-v1", xbrl: "xbrl-v1", pdf: "pdf-v1" };

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function candidateIdentity(candidate: import("../domain/schemas.js").FactCandidate): unknown {
  return {
    id: candidate.id,
    candidateType: candidate.candidateType,
    riskTier: candidate.riskTier,
    subjectEntityId: candidate.subjectEntityId,
    predicate: candidate.predicate,
    sourceClass: candidate.sourceClass,
    sourceArtifactIds: candidate.sourceArtifactIds,
    provenance: candidate.provenance,
    ruleId: candidate.ruleId,
    inputHash: candidate.inputHash,
    profileId: candidate.profileId,
    profileHash: candidate.profileHash,
    ruleHash: candidate.ruleHash
  };
}

function checkpointPath(projectRoot: string, window: "baseline" | "update"): string {
  return join(projectRoot, ".research", "dogfood", `${window}.checkpoint.json`);
}

async function atomicWrite(path: string, content: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, content, "utf8");
  try { await rename(temp, path); } finally { await rm(temp, { force: true }); }
}

function checkpointHash(value: Omit<DogfoodCheckpoint, "checkpointHash">): string {
  return hash(value);
}

async function writeCheckpoint(projectRoot: string, checkpoint: Omit<DogfoodCheckpoint, "checkpointHash">): Promise<DogfoodCheckpoint> {
  const parsed = DogfoodCheckpointSchema.parse({ ...checkpoint, checkpointHash: checkpointHash(checkpoint) });
  const path = checkpointPath(projectRoot, parsed.window);
  await withFileMutex(join(projectRoot, ".research", "dogfood", "checkpoint.mutex"), async () => {
    await mkdir(join(projectRoot, ".research", "dogfood"), { recursive: true });
    await atomicWrite(path, `${JSON.stringify(parsed, null, 2)}\n`);
  });
  return parsed;
}

export async function readDogfoodCheckpoint(projectRoot: string, window: "baseline" | "update"): Promise<DogfoodCheckpoint | undefined> {
  try {
    const parsed = DogfoodCheckpointSchema.parse(JSON.parse(await readFile(checkpointPath(projectRoot, window), "utf8")));
    const { checkpointHash: _ignored, ...withoutHash } = parsed;
    if (parsed.checkpointHash !== checkpointHash(withoutHash)) throw new Error("dogfood checkpoint integrity check failed");
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeSourceMetadata(projectRoot: string, source: SourcePack["sources"][number], originalPath: string, contentHash: string, observedAt: string): Promise<SourceDocument> {
  const document = SourceDocumentSchema.parse({ id: source.id, title: source.title, sourceClass: source.sourceClass, publisher: source.publisher, sourceUrl: source.sourceUrl, observedAt, originalPath, contentHash, upstreamSourceId: source.id, parseStatus: "parsed" });
  const path = join(projectRoot, "extracted", "documents", source.id, "metadata.json");
  await mkdir(join(projectRoot, "extracted", "documents", source.id), { recursive: true });
  try {
    const existing = SourceDocumentSchema.parse(JSON.parse(await readFile(path, "utf8")));
    if (existing.id !== document.id || existing.contentHash !== document.contentHash || existing.sourceClass !== document.sourceClass) throw new Error(`source metadata identity mismatch for ${source.id}`);
    return existing;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await atomicWrite(path, `${JSON.stringify(document, null, 2)}\n`);
    return document;
  }
}

function summary(result: DogfoodRunResult): string {
  return JSON.stringify({ projectId: result.projectId, window: result.window, status: result.status, candidateCount: result.candidateCount, factCount: result.factCount, deltaCount: result.deltaCount, changeCount: result.changeCount, acceptedBaselineId: result.acceptedBaselineId, nextRequiredAction: result.nextRequiredAction, warnings: result.warnings, diagnostics: result.diagnostics, checkpointPath: result.checkpointPath });
}

function resultFrom(checkpoint: DogfoodCheckpoint, acceptedBaselineId?: string): DogfoodRunResult {
  const result: DogfoodRunResult = { projectId: checkpoint.projectId, window: checkpoint.window, status: checkpoint.stage, candidateCount: checkpoint.candidateCount, factCount: checkpoint.factCount, deltaCount: checkpoint.deltaCount, changeCount: checkpoint.changeCount, ...(acceptedBaselineId ? { acceptedBaselineId } : {}), nextRequiredAction: checkpoint.nextRequiredAction, warnings: checkpoint.warnings, diagnostics: checkpoint.diagnostics, checkpointPath: checkpointPath("", checkpoint.window).replace(/^\\/, ""), summaryText: "" };
  result.summaryText = summary(result);
  return result;
}

export async function dogfoodStatus(projectRoot: string): Promise<Record<string, unknown>> {
  const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
  const baseline = await readDogfoodCheckpoint(projectRoot, "baseline");
  const update = await readDogfoodCheckpoint(projectRoot, "update");
  return { projectId: manifest.id, acceptedBaselineId: manifest.acceptedBaselineId, baselineStage: baseline?.stage ?? "not_started", updateStage: update?.stage ?? "not_started", baselineCheckpoint: baseline ? { candidateCount: baseline.candidateCount, factCount: baseline.factCount, nextRequiredAction: baseline.nextRequiredAction } : undefined, updateCheckpoint: update ? { candidateCount: update.candidateCount, factCount: update.factCount, deltaCount: update.deltaCount, nextRequiredAction: update.nextRequiredAction } : undefined };
}

export async function runDogfood(input: { projectRoot: string; window: "baseline" | "update"; sourcePack?: SourcePack; profile?: ExtractionProfile; fetcher?: typeof fetch; pdfLoader?: PdfLoader; now?: string }): Promise<DogfoodRunResult> {
  const projectRoot = resolve(input.projectRoot);
  const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
  const sourcePack = SourcePackSchema.parse(input.sourcePack ?? await import("../ingestion/source-pack.js").then(({ readSourcePack }) => readSourcePack(join(projectRoot, "source-pack.yaml"))));
  const profile = ExtractionProfileSchema.parse(input.profile ?? await import("./../candidates/extraction-profile.js").then(({ readExtractionProfile }) => readExtractionProfile(join(projectRoot, "extraction-profile.yaml"))));
  const selectedSources = sourcePack.sources.filter((source) => source.window === input.window);
  const sourcePackHash = hash(sourcePack);
  const profileHash = hash(profile);
  const previous = await readDogfoodCheckpoint(projectRoot, input.window);
  if (previous && (previous.projectId !== manifest.id || previous.sourcePackHash !== sourcePackHash || previous.profileHash !== profileHash)) {
    const failed = await writeCheckpoint(projectRoot, { ...previous, stage: "failure", diagnostics: ["checkpoint input identity changed; inspect the checkpoint and rerun with a new window or pack"], nextRequiredAction: "resolve checkpoint identity mismatch" });
    return resultFrom(failed, manifest.acceptedBaselineId);
  }

  const warnings: string[] = [];
  const diagnostics: string[] = [];
  const candidateIds = new Set<string>();
  const lockEntries: unknown[] = [];
  try {
    const artifacts = [] as import("../domain/schemas.js").ParsedArtifact[];
    for (const source of selectedSources) {
      const downloaded = await downloadSource({ projectRoot, source, fetcher: input.fetcher, now: input.now });
      const { idempotent: _idempotent, originalRestored: _originalRestored, ...stableLockEntry } = downloaded;
      lockEntries.push(stableLockEntry);
      const document = await writeSourceMetadata(projectRoot, source, downloaded.originalPath, downloaded.contentHash, downloaded.observedAt);
      const bytes = await readFile(join(projectRoot, downloaded.originalPath));
      const parsed = source.format === "html"
        ? parseHtmlDocument({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, html: bytes.toString("utf8"), parserVersion: parserVersions.html })
        : source.format === "xbrl"
          ? parseInlineXbrl({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, html: bytes.toString("utf8"), parserVersion: parserVersions.xbrl })
          : source.format === "pdf"
            ? await parsePdfDocument({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, bytes, parserVersion: parserVersions.pdf, loader: input.pdfLoader })
            : undefined;
      if (!parsed) {
        diagnostics.push(`unsupported source format ${source.format} for ${source.id}`);
        continue;
      }
      warnings.push(...parsed.warnings);
      diagnostics.push(...parsed.diagnostics);
      artifacts.push(...parsed.artifacts);
      await writeParsedArtifacts({ projectRoot, sourceDocumentId: document.id, parserName: parsed.parserName, parserVersion: parsed.parserVersion, inputHash: downloaded.contentHash, artifacts: parsed.artifacts, warnings: parsed.warnings, coverage: parsed.coverage });
    }
    const generated = (await import("../candidates/generate-candidates.js")).generateCandidates({ artifacts, profile, inputHash: hash(lockEntries) });
    warnings.push(...generated.diagnostics.filter((message) => /warning/i.test(message)));
    diagnostics.push(...generated.diagnostics);
    const store = new CandidateStore({ root: projectRoot, projectId: manifest.id });
    for (const candidate of generated.candidates) {
      candidateIds.add(candidate.id);
      const existing = (await store.list()).find((item) => item.id === candidate.id);
      if (!existing) await store.create(candidate);
      else if (hash(candidateIdentity(existing)) !== hash(candidateIdentity(FactCandidateSchema.parse(candidate)))) throw new Error(`candidate identity changed for ${candidate.id}`);
    }
    if (previous) previous.candidateIds.forEach((id) => candidateIds.add(id));
    const selectedCandidates = (await store.list()).filter((candidate) => candidateIds.has(candidate.id));
    const pending = selectedCandidates.filter((candidate) => candidate.status === "pending_review");
    const factCount = (await readPreparedFacts(projectRoot)).facts.length;
    let stage: DogfoodCheckpoint["stage"];
    let nextRequiredAction: string;
    let deltaCount = 0;
    let changeCount = 0;
    if (input.window === "baseline") {
      if (pending.length > 0) {
        stage = "pending_review";
        nextRequiredAction = "review and promote FactCandidates before building a baseline candidate";
      } else if (factCount < 8) {
        stage = "ready_for_baseline";
        nextRequiredAction = "promote at least 8 reviewed Facts before baseline candidate construction";
      } else {
        await buildBaselineCandidate({ projectRoot, candidateId: `candidate_${manifest.id}`, now: input.now });
        stage = "baseline_awaiting_user_promotion";
        nextRequiredAction = `user must explicitly promote baseline candidate candidate_${manifest.id}`;
      }
    } else if (pending.length > 0) {
      stage = "update_pending_review";
      nextRequiredAction = "review and promote update FactCandidates before preparing deltas";
    } else if (!manifest.acceptedBaselineId) {
      stage = "failure";
      diagnostics.push("update requires an accepted baseline pointer");
      nextRequiredAction = "promote an accepted baseline before running the update window";
    } else {
      const runId = `dogfood_${input.window}`;
      const prepared = await prepareChangeRun({ projectRoot, runId, baselineId: manifest.acceptedBaselineId });
      const scanned = await scanChanges({ projectRoot, runId, baselineId: manifest.acceptedBaselineId });
      deltaCount = prepared.deltas.length;
      changeCount = scanned.changes.length;
      stage = "delta_ready";
      nextRequiredAction = "inspect prepared deltas and user-review any resulting Changes/Proposals";
    }
    const inputHash = hash({ sourcePackHash, profileHash, parserVersions, sourceIds: selectedSources.map((source) => source.id), locks: lockEntries });
    const output = { projectId: manifest.id, window: input.window, candidateIds: [...candidateIds].sort(), candidateCount: selectedCandidates.length, factCount, deltaCount, changeCount, stage, warnings: [...new Set(warnings)], diagnostics: [...new Set(diagnostics)], nextRequiredAction };
    const checkpoint = await writeCheckpoint(projectRoot, { kind: "financial-research-dogfood-checkpoint", version: 1, projectId: manifest.id, window: input.window, sourcePackId: sourcePack.id, sourcePackHash, profileId: profile.id, profileHash, parserVersions, sourceIds: selectedSources.map((source) => source.id), candidateIds: [...candidateIds].sort(), candidateCount: selectedCandidates.length, factCount, deltaCount, changeCount, inputHash, outputHash: hash(output), stage, warnings: output.warnings, diagnostics: output.diagnostics, nextRequiredAction });
    return resultFrom(checkpoint, manifest.acceptedBaselineId);
  } catch (error) {
    diagnostics.push("dogfood run failed");
    const failed = await writeCheckpoint(projectRoot, { kind: "financial-research-dogfood-checkpoint", version: 1, projectId: manifest.id, window: input.window, sourcePackId: sourcePack.id, sourcePackHash, profileId: profile.id, profileHash, parserVersions, sourceIds: selectedSources.map((source) => source.id), candidateIds: [...candidateIds].sort(), candidateCount: candidateIds.size, factCount: 0, deltaCount: 0, changeCount: 0, inputHash: hash({ sourcePackHash, profileHash }), outputHash: hash({ stage: "failure", candidateIds: [...candidateIds].sort() }), stage: "failure", warnings: [...new Set(warnings)], diagnostics: [...new Set(diagnostics)], nextRequiredAction: "inspect checkpoint diagnostics before retrying" });
    return resultFrom(failed, manifest.acceptedBaselineId);
  }
}
