import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { prepareChangeRun, readPreparedFacts } from "../change/prepare-deltas.js";
import { scanChanges } from "../change/scanner.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import { ExtractionProfileSchema, type ExtractionProfile } from "../candidates/extraction-profile.js";
import { parseManifest } from "../project/manifest.js";
import { buildBaselineCandidate } from "../project/baseline-candidate.js";
import { SourceDocumentSchema, type SourceDocument } from "../domain/schemas.js";
import { downloadSource } from "../ingestion/download-source.js";
import { SourcePackSchema, type SourcePack } from "../ingestion/source-pack.js";
import { writeParsedArtifacts } from "../parsing/artifact-store.js";
import { parseHtmlDocument } from "../parsing/html-parser.js";
import { parseInlineXbrl } from "../parsing/xbrl-parser.js";
import { parsePdfDocument, type PdfLoader } from "../parsing/pdf-parser.js";
import { withFileMutex } from "../storage/file-mutex.js";
import { atomicWriteText } from "../storage/atomic-write.js";
import { aggregateDiagnostics, DiagnosticSummarySchema, writeDiagnostics, type DiagnosticSummary } from "./diagnostics.js";

const WindowSchema = z.enum(["baseline", "update"]);
const CheckpointStageSchema = z.enum(["pending_review", "ready_for_baseline", "baseline_awaiting_user_promotion", "baseline_complete", "update_pending_review", "delta_ready", "failure"]);
const fatalParserDiagnostics = new Set(["malformed-pdf", "encrypted-or-restricted-pdf", "restricted-pdf", "empty-pdf", "image-only-or-empty-pdf"]);

const CheckpointCommon = {
  kind: z.literal("financial-research-dogfood-checkpoint"),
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
  coverage: z.record(z.string(), z.unknown()).default({}),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  outputHash: z.string().regex(/^[0-9a-f]{64}$/),
  stage: CheckpointStageSchema,
  nextRequiredAction: z.string().min(1),
  checkpointHash: z.string().regex(/^[0-9a-f]{64}$/)
};

export const LegacyDogfoodCheckpointSchema = z.object({
  ...CheckpointCommon,
  version: z.literal(1),
  warnings: z.array(z.string()),
  diagnostics: z.array(z.string())
}).passthrough();

export const DogfoodCheckpointSchema = z.object({
  ...CheckpointCommon,
  version: z.literal(2),
  diagnostics: DiagnosticSummarySchema
}).strict();

export type DogfoodCheckpoint = z.infer<typeof DogfoodCheckpointSchema>;
export type LegacyDogfoodCheckpoint = z.infer<typeof LegacyDogfoodCheckpointSchema>;
export type AnyDogfoodCheckpoint = DogfoodCheckpoint | LegacyDogfoodCheckpoint;

export interface DogfoodRunResult {
  projectId: string;
  window: "baseline" | "update";
  status: z.infer<typeof CheckpointStageSchema>;
  candidateCount: number;
  factCount: number;
  deltaCount: number;
  changeCount: number;
  coverage: Record<string, unknown>;
  acceptedBaselineId?: string;
  nextRequiredAction: string;
  diagnostics: DiagnosticSummary;
  checkpointPath: string;
  summaryText: string;
}

const defaultParserVersions = { html: "html-v1", xbrl: "xbrl-v2", pdf: "pdf-v1" };

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function checkpointPath(projectRoot: string, window: "baseline" | "update"): string {
  return join(projectRoot, ".research", "dogfood", `${window}.checkpoint.json`);
}

function checkpointHash(value: unknown): string {
  return hash(value);
}

async function writeCheckpoint(projectRoot: string, checkpoint: Omit<DogfoodCheckpoint, "checkpointHash">): Promise<DogfoodCheckpoint> {
  const parsed = DogfoodCheckpointSchema.parse({ ...checkpoint, checkpointHash: checkpointHash(checkpoint) });
  const path = checkpointPath(projectRoot, parsed.window);
  await withFileMutex(join(projectRoot, ".research", "dogfood", "checkpoint.mutex"), async () => {
    await mkdir(join(projectRoot, ".research", "dogfood"), { recursive: true });
    await atomicWriteText(path, `${JSON.stringify(parsed, null, 2)}\n`);
  });
  return parsed;
}

export async function readDogfoodCheckpoint(projectRoot: string, window: "baseline" | "update", options?: { maxBytes?: number }): Promise<AnyDogfoodCheckpoint | undefined> {
  try {
    const path = checkpointPath(projectRoot, window);
    if (options?.maxBytes !== undefined) {
      if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("checkpoint maxBytes must be a positive safe integer");
      const metadata = await stat(path);
      if (!metadata.isFile() || metadata.size > options.maxBytes) throw new Error("dogfood checkpoint exceeds bounded size");
    }
    const content = await readFile(path, "utf8");
    if (options?.maxBytes !== undefined && Buffer.byteLength(content, "utf8") > options.maxBytes) throw new Error("dogfood checkpoint exceeds bounded size");
    const raw = JSON.parse(content) as { version?: number };
    const { checkpointHash: rawHash, ...rawWithoutHash } = raw as Record<string, unknown>;
    if (typeof rawHash !== "string" || rawHash !== checkpointHash(rawWithoutHash)) throw new Error("dogfood checkpoint integrity check failed");
    const parsed = raw.version === 1 ? LegacyDogfoodCheckpointSchema.parse(raw) : DogfoodCheckpointSchema.parse(raw);
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeSourceMetadata(projectRoot: string, source: SourcePack["sources"][number], originalPath: string, contentHash: string, observedAt: string, parseStatus: SourceDocument["parseStatus"]): Promise<SourceDocument> {
  const document = SourceDocumentSchema.parse({ id: source.id, title: source.title, sourceClass: source.sourceClass, publisher: source.publisher, sourceUrl: source.sourceUrl, observedAt, effectivePeriod: source.expectedPeriod, originalPath, contentHash, upstreamSourceId: source.id, parseStatus });
  const path = join(projectRoot, "extracted", "documents", source.id, "metadata.json");
  await mkdir(join(projectRoot, "extracted", "documents", source.id), { recursive: true });
  try {
    const existing = SourceDocumentSchema.parse(JSON.parse(await readFile(path, "utf8")));
    const stableExisting = { ...existing, parseStatus: undefined };
    const stableDocument = { ...document, parseStatus: undefined };
    if (canonicalJson(stableExisting) !== canonicalJson(stableDocument)) throw new Error(`source metadata identity mismatch for ${source.id}`);
    if (existing.parseStatus === document.parseStatus) return existing;
    await atomicWriteText(path, `${JSON.stringify(document, null, 2)}\n`);
    return document;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await atomicWriteText(path, `${JSON.stringify(document, null, 2)}\n`);
    return document;
  }
}

function summary(result: DogfoodRunResult): string {
  return JSON.stringify({ projectId: result.projectId, window: result.window, status: result.status, candidateCount: result.candidateCount, factCount: result.factCount, deltaCount: result.deltaCount, changeCount: result.changeCount, coverage: result.coverage, acceptedBaselineId: result.acceptedBaselineId, nextRequiredAction: result.nextRequiredAction, diagnostics: result.diagnostics, checkpointPath: result.checkpointPath });
}

function diagnosticsFor(projectRoot: string, checkpoint: AnyDogfoodCheckpoint): DiagnosticSummary {
  if (checkpoint.version === 2) return checkpoint.diagnostics;
  return DiagnosticSummarySchema.parse({ ...aggregateDiagnostics({ warnings: checkpoint.warnings, diagnostics: checkpoint.diagnostics }), fullPath: checkpointPath(projectRoot, checkpoint.window), fullHash: checkpoint.checkpointHash });
}

function resultFrom(projectRoot: string, checkpoint: AnyDogfoodCheckpoint, acceptedBaselineId?: string): DogfoodRunResult {
  const result: DogfoodRunResult = { projectId: checkpoint.projectId, window: checkpoint.window, status: checkpoint.stage, candidateCount: checkpoint.candidateCount, factCount: checkpoint.factCount, deltaCount: checkpoint.deltaCount, changeCount: checkpoint.changeCount, coverage: checkpoint.coverage, ...(acceptedBaselineId ? { acceptedBaselineId } : {}), nextRequiredAction: checkpoint.nextRequiredAction, diagnostics: diagnosticsFor(projectRoot, checkpoint), checkpointPath: checkpointPath(projectRoot, checkpoint.window), summaryText: "" };
  result.summaryText = summary(result);
  return result;
}

export async function dogfoodStatus(projectRoot: string): Promise<Record<string, unknown>> {
  const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
  const baseline = await readDogfoodCheckpoint(projectRoot, "baseline");
  const update = await readDogfoodCheckpoint(projectRoot, "update");
  return { projectId: manifest.id, acceptedBaselineId: manifest.acceptedBaselineId, baselineStage: baseline?.stage ?? "not_started", updateStage: update?.stage ?? "not_started", baselineCheckpoint: baseline ? { candidateCount: baseline.candidateCount, factCount: baseline.factCount, coverage: baseline.coverage, diagnostics: baseline.version === 2 ? baseline.diagnostics : aggregateDiagnostics({ warnings: baseline.warnings, diagnostics: baseline.diagnostics }), nextRequiredAction: baseline.nextRequiredAction } : undefined, updateCheckpoint: update ? { candidateCount: update.candidateCount, factCount: update.factCount, deltaCount: update.deltaCount, coverage: update.coverage, diagnostics: update.version === 2 ? update.diagnostics : aggregateDiagnostics({ warnings: update.warnings, diagnostics: update.diagnostics }), nextRequiredAction: update.nextRequiredAction } : undefined };
}

export async function runDogfood(input: { projectRoot: string; window: "baseline" | "update"; sourcePack?: SourcePack; profile?: ExtractionProfile; fetcher?: typeof fetch; pdfLoader?: PdfLoader; parserVersions?: typeof defaultParserVersions; now?: string }): Promise<DogfoodRunResult> {
  const projectRoot = resolve(input.projectRoot);
  const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
  const sourcePack = SourcePackSchema.parse(input.sourcePack ?? await import("../ingestion/source-pack.js").then(({ readSourcePack }) => readSourcePack(join(projectRoot, "source-pack.yaml"))));
  const profile = ExtractionProfileSchema.parse(input.profile ?? await import("./../candidates/extraction-profile.js").then(({ readExtractionProfile }) => readExtractionProfile(join(projectRoot, "extraction-profile.yaml"))));
  const sourcePackHash = hash(sourcePack);
  const profileHash = hash(profile);
  const parserVersions = input.parserVersions ?? defaultParserVersions;
  const previous = await readDogfoodCheckpoint(projectRoot, input.window);
  const selectedSources = sourcePack.sources.filter((source) => source.window === input.window);
  const sourceIds = selectedSources.map((source) => source.id);
  if (previous && (previous.projectId !== manifest.id || previous.window !== input.window || previous.sourcePackId !== sourcePack.id || previous.sourcePackHash !== sourcePackHash || previous.profileId !== profile.id || previous.profileHash !== profileHash || canonicalJson(previous.parserVersions) !== canonicalJson(parserVersions) || canonicalJson(previous.sourceIds) !== canonicalJson(sourceIds))) {
    const diagnostics = await writeDiagnostics({ projectRoot, window: input.window, warnings: [], diagnostics: ["checkpoint input identity changed"] });
    const failed = await writeCheckpoint(projectRoot, { kind: "financial-research-dogfood-checkpoint", version: 2, projectId: manifest.id, window: input.window, sourcePackId: sourcePack.id, sourcePackHash, profileId: profile.id, profileHash, parserVersions, sourceIds, candidateIds: previous.candidateIds, candidateCount: previous.candidateCount, factCount: previous.factCount, deltaCount: previous.deltaCount, changeCount: previous.changeCount, coverage: previous.coverage, inputHash: previous.inputHash, outputHash: hash({ stage: "failure", sourceIds }), stage: "failure", diagnostics, nextRequiredAction: "resolve checkpoint identity mismatch" });
    return resultFrom(projectRoot, failed, manifest.acceptedBaselineId);
  }

  const warnings: string[] = [];
  const diagnostics: string[] = [];
  const candidateIds = new Set<string>();
  const lockEntries: unknown[] = [];
  const coverage: Record<string, unknown> = { sourcesSelected: selectedSources.length, htmlParses: 0, xbrlParses: 0, pdfParses: 0, parsedArtifacts: 0 };
  let currentSourceId: string | undefined;
  let failureStage = "prepare";
  let sourceFailure = false;
  try {
    const artifacts = [] as import("../domain/schemas.js").ParsedArtifact[];
    for (const source of selectedSources) {
      currentSourceId = source.id;
      failureStage = "download";
      const downloaded = await downloadSource({ projectRoot, source, fetcher: input.fetcher, now: input.now });
      const { idempotent: _idempotent, originalRestored: _originalRestored, ...stableLockEntry } = downloaded;
      lockEntries.push(stableLockEntry);
      const bytes = await readFile(join(projectRoot, downloaded.originalPath));
      failureStage = "parse";
      let parsedResults: Array<import("../parsing/parser-result.js").ParserResult>;
      try {
        parsedResults = source.format === "html"
          ? [
              parseHtmlDocument({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, html: bytes.toString("utf8"), parserVersion: parserVersions.html }),
              parseInlineXbrl({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, html: bytes.toString("utf8"), parserVersion: parserVersions.xbrl })
            ]
          : source.format === "xbrl"
            ? [parseInlineXbrl({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, html: bytes.toString("utf8"), parserVersion: parserVersions.xbrl })]
            : source.format === "pdf"
              ? [await parsePdfDocument({ sourceDocumentId: source.id, sourceClass: source.sourceClass, sourceHash: downloaded.contentHash, bytes, parserVersion: parserVersions.pdf, loader: input.pdfLoader })]
              : [];
      } catch {
        sourceFailure = true;
        diagnostics.push(`parse failure:${failureStage}:${source.id}:parse_failed`);
        await writeSourceMetadata(projectRoot, source, downloaded.originalPath, downloaded.contentHash, downloaded.observedAt, "failed");
        continue;
      }
      if (source.format === "html") {
        coverage.htmlParses = Number(coverage.htmlParses) + 1;
        coverage.xbrlParses = Number(coverage.xbrlParses) + 1;
      } else if (source.format === "xbrl") {
        coverage.xbrlParses = Number(coverage.xbrlParses) + 1;
      } else if (source.format === "pdf") {
        coverage.pdfParses = Number(coverage.pdfParses) + 1;
      }
      if (parsedResults.length === 0) {
        sourceFailure = true;
        diagnostics.push(`unsupported source format ${source.format} for ${source.id}`);
        await writeSourceMetadata(projectRoot, source, downloaded.originalPath, downloaded.contentHash, downloaded.observedAt, "failed");
        continue;
      }
      const sourceWarnings = parsedResults.flatMap((parsed) => parsed.warnings);
      const sourceDiagnostics = parsedResults.flatMap((parsed) => parsed.diagnostics);
      warnings.push(...sourceWarnings);
      diagnostics.push(...sourceDiagnostics);
      const sourceFatal = [...sourceWarnings, ...sourceDiagnostics].some((message) => [...fatalParserDiagnostics].some((fatal) => message.includes(fatal)));
      if (sourceFatal) sourceFailure = true;
      const parseStatus = sourceFatal ? "failed" : sourceDiagnostics.length > 0 || sourceWarnings.length > 0 ? "partial" : "parsed";
      const document = await writeSourceMetadata(projectRoot, source, downloaded.originalPath, downloaded.contentHash, downloaded.observedAt, parseStatus);
      for (const parsed of parsedResults) {
        artifacts.push(...parsed.artifacts);
        coverage.parsedArtifacts = Number(coverage.parsedArtifacts) + parsed.artifacts.length;
        await writeParsedArtifacts({ projectRoot, sourceDocumentId: document.id, parserName: parsed.parserName, parserVersion: parsed.parserVersion, inputHash: downloaded.contentHash, artifacts: parsed.artifacts, warnings: parsed.warnings, coverage: parsed.coverage });
      }
    }
    failureStage = "candidates";
    const generated = (await import("../candidates/generate-candidates.js")).generateCandidates({ artifacts, profile, inputHash: hash(lockEntries) });
    warnings.push(...generated.diagnostics.filter((message) => /warning/i.test(message)));
    diagnostics.push(...generated.diagnostics);
    const store = new CandidateStore({ root: projectRoot, projectId: manifest.id });
    generated.candidates.forEach((candidate) => candidateIds.add(candidate.id));
    if (previous) previous.candidateIds.forEach((id) => candidateIds.add(id));
    const allCandidates = await store.bulkSync(generated.candidates);
    const selectedCandidates = allCandidates.filter((candidate) => candidateIds.has(candidate.id));
    const pending = selectedCandidates.filter((candidate) => candidate.status === "pending_review");
    const awaitingPromotion = selectedCandidates.filter((candidate) => (candidate.status === "accepted" || candidate.status === "modified") && !candidate.promotedFactId);
    const facts = (await readPreparedFacts(projectRoot)).facts;
    const factIds = new Set(facts.map((fact) => fact.id));
    const factCount = selectedCandidates.filter((candidate) => candidate.promotedFactId && factIds.has(candidate.promotedFactId)).length;
    let stage: DogfoodCheckpoint["stage"];
    let nextRequiredAction: string;
    let deltaCount = 0;
    let changeCount = 0;
    if (sourceFailure) {
      stage = "failure";
      nextRequiredAction = "inspect source diagnostics and repair failed parsing before retrying";
    } else if (input.window === "baseline") {
      if (pending.length > 0) {
        stage = "pending_review";
        nextRequiredAction = "review and promote FactCandidates before building a baseline candidate";
      } else if (awaitingPromotion.length > 0) {
        stage = "ready_for_baseline";
        nextRequiredAction = `promote ${awaitingPromotion.length} reviewed FactCandidates before building a baseline candidate`;
      } else if (factCount < 8) {
        stage = "ready_for_baseline";
        nextRequiredAction = "promote at least 8 reviewed Facts before baseline candidate construction";
      } else {
        await buildBaselineCandidate({ projectRoot, candidateId: `candidate_${manifest.id}`, now: input.now });
        stage = "baseline_awaiting_user_promotion";
        nextRequiredAction = `user must explicitly promote baseline candidate candidate_${manifest.id}`;
      }
    } else if (pending.length > 0 || awaitingPromotion.length > 0) {
      stage = "update_pending_review";
      nextRequiredAction = pending.length > 0 ? "review and promote update FactCandidates before preparing deltas" : `promote ${awaitingPromotion.length} reviewed update FactCandidates before preparing deltas`;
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
    const diagnosticsSummary = await writeDiagnostics({ projectRoot, window: input.window, warnings, diagnostics });
    const output = { projectId: manifest.id, window: input.window, candidateIds: [...candidateIds].sort(), candidateCount: selectedCandidates.length, factCount, deltaCount, changeCount, coverage, stage, diagnostics: diagnosticsSummary, nextRequiredAction };
    const checkpoint = await writeCheckpoint(projectRoot, { kind: "financial-research-dogfood-checkpoint", version: 2, projectId: manifest.id, window: input.window, sourcePackId: sourcePack.id, sourcePackHash, profileId: profile.id, profileHash, parserVersions, sourceIds: selectedSources.map((source) => source.id), candidateIds: [...candidateIds].sort(), candidateCount: selectedCandidates.length, factCount, deltaCount, changeCount, coverage, inputHash, outputHash: hash(output), stage, diagnostics: diagnosticsSummary, nextRequiredAction });
    return resultFrom(projectRoot, checkpoint, manifest.acceptedBaselineId);
  } catch (error) {
    diagnostics.push(`dogfood failure:${failureStage}:${currentSourceId ?? "project"}:run_failed`);
    const diagnosticsSummary = await writeDiagnostics({ projectRoot, window: input.window, warnings, diagnostics });
    const failed = await writeCheckpoint(projectRoot, { kind: "financial-research-dogfood-checkpoint", version: 2, projectId: manifest.id, window: input.window, sourcePackId: sourcePack.id, sourcePackHash, profileId: profile.id, profileHash, parserVersions, sourceIds: selectedSources.map((source) => source.id), candidateIds: [...candidateIds].sort(), candidateCount: candidateIds.size, factCount: 0, deltaCount: 0, changeCount: 0, coverage, inputHash: hash({ sourcePackHash, profileHash }), outputHash: hash({ stage: "failure", candidateIds: [...candidateIds].sort() }), stage: "failure", diagnostics: diagnosticsSummary, nextRequiredAction: "inspect checkpoint diagnostics before retrying" });
    return resultFrom(projectRoot, failed, manifest.acceptedBaselineId);
  }
}
