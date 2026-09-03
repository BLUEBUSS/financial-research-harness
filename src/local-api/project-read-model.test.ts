import { createHash } from "node:crypto";
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import {
  ClaimSchema,
  EntitySchema,
  FactCandidateSchema,
  RelationshipSchema,
  SourceDocumentSchema,
  WatchpointSchema,
  type FactCandidate,
  type ParsedArtifact
} from "../domain/schemas.js";
import { writeParsedArtifacts } from "../parsing/artifact-store.js";
import { buildBaselineCandidate, hashBaselineCandidate } from "../project/baseline-candidate.js";
import { approveInitialBaseline } from "../project/initial-baseline-approval.js";
import { initializeProject } from "../project/initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import * as publicApi from "../index.js";
import { BaselineCandidateViewSchema, BoundedProvenanceLocatorSchema } from "./contracts.js";
import {
  listCandidateSummaries,
  readBaselineCandidateView,
  readCandidateDetail,
  readCandidateDetailsForConsole,
  readProjectOverview,
  readRecentAuditEvents,
  ReviewConsoleReadError
} from "./project-read-model.js";

const roots: string[] = [];
const SOURCE_BODY_SENTINEL = "SOURCE_ORIGINAL_BODY_SENTINEL_9fcd";
const ARTIFACT_BODY_SENTINEL = "FULL_ARTIFACT_BODY_SENTINEL_631e";
const CLAIM_BODY_SENTINEL = "CLAIM_MARKDOWN_BODY_SENTINEL_c251";
const JOURNAL_BODY_SENTINEL = CLAIM_BODY_SENTINEL;
const USER_AGENT_SENTINEL = "USER_AGENT_SECRET_SENTINEL contact@example.invalid";
const sourceHash = "a".repeat(64);

async function directoryLink(target: string, path: string): Promise<void> {
  await symlink(target, path, process.platform === "win32" ? "junction" : "dir");
}

afterEach(async () => {
  delete process.env.FRH_SEC_USER_AGENT;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function candidateReviewProjection(state: { candidates: FactCandidate[] }): string {
  return ["# Candidate review", "", ...state.candidates.map((candidate) => [
    `## ${candidate.id} (${candidate.status})`,
    `- predicate: ${candidate.predicate}`,
    `- risk tier: ${candidate.riskTier}`,
    `- source locator: ${JSON.stringify(candidate.provenance[0]?.locator)}`,
    ...(candidate.excerpt ? [`- excerpt: ${candidate.excerpt}`] : [])
  ].join("\n")), ""].join("\n");
}

async function writeDogfoodCheckpoint(root: string, candidateIds: string[]): Promise<void> {
  const diagnostics = `${JSON.stringify({ kind: "financial-research-dogfood-diagnostics", version: 1, warnings: [], diagnostics: [] }, null, 2)}\n`;
  const fullHash = createHash("sha256").update(diagnostics, "utf8").digest("hex");
  const diagnosticsPath = join(root, ".research", "dogfood", "diagnostics", `baseline-${fullHash}.json`);
  await mkdir(join(root, ".research", "dogfood", "diagnostics"), { recursive: true });
  await writeFile(diagnosticsPath, diagnostics, "utf8");
  const checkpoint = {
    kind: "financial-research-dogfood-checkpoint",
    version: 2,
    projectId: "project_nvda",
    window: "baseline",
    sourcePackId: "source_pack_nvda",
    sourcePackHash: "b".repeat(64),
    profileId: "profile_nvda",
    profileHash: "c".repeat(64),
    parserVersions: { html: "html-v1", xbrl: "xbrl-v2", pdf: "pdf-v1" },
    sourceIds: ["source_nvda_10k"],
    candidateIds,
    candidateCount: candidateIds.length,
    factCount: candidateIds.length,
    deltaCount: 0,
    changeCount: 0,
    coverage: { sourcesSelected: 1, htmlParses: 1, xbrlParses: 1, pdfParses: 0, parsedArtifacts: 10 },
    inputHash: "d".repeat(64),
    outputHash: "e".repeat(64),
    stage: "baseline_complete",
    diagnostics: { warningCount: 0, diagnosticCount: 0, counts: {}, samples: {}, fullPath: diagnosticsPath, fullHash },
    nextRequiredAction: "Run the update window."
  };
  await mkdir(join(root, ".research", "dogfood"), { recursive: true });
  await writeFile(
    join(root, ".research", "dogfood", "baseline.checkpoint.json"),
    `${JSON.stringify({ ...checkpoint, checkpointHash: hash(checkpoint) }, null, 2)}\n`,
    "utf8"
  );
}

async function writeLegacyBaselineArchive(root: string, baselineCandidate: Awaited<ReturnType<typeof buildBaselineCandidate>>): Promise<void> {
  const legacy = {
    id: baselineCandidate.id,
    projectId: baselineCandidate.projectId,
    status: "candidate" as const,
    builtAt: "2026-09-01T01:59:00Z",
    claimVersions: baselineCandidate.claimVersions,
    factIds: baselineCandidate.factIds,
    relationshipIds: baselineCandidate.relationshipIds,
    watchpointIds: baselineCandidate.watchpointIds,
    candidatePath: baselineCandidate.candidatePath.replaceAll("/", "\\")
  };
  const raw = `${JSON.stringify(legacy, null, 2)}\n`;
  const rawHash = createHash("sha256").update(raw, "utf8").digest("hex");
  const stem = `legacy_${legacy.id}_${rawHash}`;
  const archivePath = `.research/baseline-candidates/archive/${stem}.json`;
  const summaryArchivePath = `research/baseline-candidates/archive/${stem}.md`;
  const summary = "# Archived legacy Baseline Candidate\n\nPreserved for audit.\n";
  const audit = {
    kind: "legacy_baseline_candidate_archive",
    version: 1,
    projectId: legacy.projectId,
    candidateId: legacy.id,
    candidateHash: rawHash,
    sourcePath: baselineCandidate.candidatePath,
    archivePath,
    summaryHash: createHash("sha256").update(summary, "utf8").digest("hex"),
    summaryArchivePath,
    reason: "Archive the pre-activation candidate snapshot.",
    actor: "project_owner",
    archivedAt: "2026-09-01T02:30:00Z"
  };
  await mkdir(join(root, ".research", "baseline-candidates", "archive"), { recursive: true });
  await mkdir(join(root, "research", "baseline-candidates", "archive"), { recursive: true });
  await writeFile(join(root, archivePath), raw, "utf8");
  await writeFile(join(root, ".research", "baseline-candidates", "archive", `${stem}.audit.json`), `${JSON.stringify(audit, null, 2)}\n`, "utf8");
  await writeFile(join(root, summaryArchivePath), summary, "utf8");
}

async function createAcceptedProjectFresh(trackRoot = true, approve = true): Promise<{ root: string; candidates: FactCandidate[] }> {
  const root = await mkdtemp(join(tmpdir(), "review-console-accepted-"));
  if (trackRoot) roots.push(root);
  process.env.FRH_SEC_USER_AGENT = USER_AGENT_SENTINEL;
  await initializeProject({
    root,
    id: "project_nvda",
    name: "NVIDIA Company Research",
    primaryEntity: { id: "entity_nvidia", type: "company", name: "NVIDIA", aliases: ["NVDA"], identifiers: { ticker: "NVDA" } },
    now: "2026-09-01T00:00:00Z"
  });
  await new MarkdownObjectStore({ root, directory: "research/company", schema: EntitySchema }).write(
    { id: "entity_nvidia", type: "company", name: "NVIDIA", aliases: ["NVDA"], identifiers: { ticker: "NVDA" } },
    "# Company profile\n"
  );
  const claimStore = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  for (const claim of [
    {
      id: "claim_demand", title: "Data center demand remains durable", statement: "Cloud investment supports demand.",
      status: "draft" as const, evidenceStrength: "insufficient" as const, evidenceLinks: [], risks: [], catalysts: [],
      invalidationConditions: ["Cloud capex contracts."], openQuestions: ["Is cloud capex accelerating?"], version: 1, updatedAt: "2026-09-01T00:00:00Z"
    },
    {
      id: "claim_supply", title: "Supply conversion remains constrained", statement: "Packaging capacity constrains conversion.",
      status: "draft" as const, evidenceStrength: "insufficient" as const, evidenceLinks: [], risks: [], catalysts: [],
      invalidationConditions: ["Packaging capacity becomes abundant."], openQuestions: ["Which constraints affect timing?"], version: 1, updatedAt: "2026-09-01T00:00:00Z"
    }
  ]) await claimStore.write(ClaimSchema.parse(claim), `# Private notes\n\n${CLAIM_BODY_SENTINEL}\n`);

  const relationshipStore = new MarkdownObjectStore({ root, directory: "research/relationships", schema: RelationshipSchema });
  for (let index = 1; index <= 3; index += 1) {
    await relationshipStore.write({
      id: `relationship_${index}`, fromEntityId: "entity_nvidia", toEntityId: `entity_peer_${index}`,
      type: index === 1 ? "customer" : index === 2 ? "supplier" : "competitor", status: "primary_verified", evidenceLinks: []
    }, "# Relationship\n");
  }
  const watchpointStore = new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema });
  for (let index = 1; index <= 4; index += 1) {
    await watchpointStore.write({
      id: `watchpoint_${index}`, title: `Watchpoint ${index}`, description: "Monitor a structured signal.",
      relatedClaimIds: [index % 2 ? "claim_demand" : "claim_supply"], kind: "monitor", match: { entityIds: ["entity_nvidia"] }, status: "active"
    }, "# Watchpoint\n");
  }

  const source = SourceDocumentSchema.parse({
    id: "source_nvda_10k", title: "NVIDIA 10-K", sourceClass: "primary", publisher: "NVIDIA",
    sourceUrl: "https://example.invalid/nvda-10k", publishedAt: "2026-08-31T20:00:00Z", observedAt: "2026-09-01T00:10:00Z", effectivePeriod: "FY2026",
    originalPath: "sources/official/nvda-10k.html", extractedPath: "extracted/documents/source_nvda_10k/metadata.json",
    contentHash: sourceHash, parseStatus: "parsed"
  });
  await mkdir(join(root, "sources", "official"), { recursive: true });
  await mkdir(join(root, "extracted", "documents", source.id), { recursive: true });
  await writeFile(join(root, source.originalPath), SOURCE_BODY_SENTINEL, "utf8");
  await writeFile(join(root, "extracted", "documents", source.id, "metadata.json"), `${JSON.stringify(source)}\n`, "utf8");

  const store = new CandidateStore({ root, projectId: "project_nvda" });
  const candidates: FactCandidate[] = [];
  const parsedArtifacts: ParsedArtifact[] = [];
  for (let index = 1; index <= 10; index += 1) {
    const candidate = FactCandidateSchema.parse({
      kind: "fact_candidate", id: `candidate_revenue_${String(index).padStart(2, "0")}`, version: 1,
      candidateType: "structured", riskTier: index % 3 === 0 ? "high" : "medium",
      status: "pending_review", subjectEntityId: "entity_nvidia", predicate: index % 2 ? "revenue" : "gross_profit",
      value: String(1000 + index), unit: "iso4217:USD", period: `202${Math.floor((index - 1) / 3) + 2}-0${((index - 1) % 3) + 1}-28`,
      excerpt: `Bounded filing excerpt ${index}.`, sourceClass: "primary", sourceArtifactIds: [`artifact_${index}`],
      provenance: [{
        artifactId: `artifact_${index}`, sourceDocumentId: source.id, sourceHash, sourceClass: "primary",
        locator: { sourceHash, concept: index % 2 ? "us-gaap:Revenues" : "us-gaap:GrossProfit", contextId: `context_${index}`, occurrence: index, contextScope: "consolidated", dimensions: [] },
        parserName: "inline-xbrl", parserVersion: "xbrl-v2"
      }],
      ruleId: `rule_${index}`, inputHash: "f".repeat(64), profileId: "profile_nvda", profileHash: "1".repeat(64), ruleHash: String(index % 9 + 1).repeat(64)
    });
    await store.create(candidate);
    const reviewed = await store.review(candidate.id, {
      action: "accept", reviewer: "project_owner", reason: "Official primary filing verified.",
      expectedVersion: candidate.version, expectedHash: store.hash(candidate), reviewedAt: `2026-09-01T01:${String(index).padStart(2, "0")}:00Z`
    });
    await store.promote(candidate.id, { sourceDocument: source, expectedSubjectEntityId: "entity_nvidia" });
    candidates.push(reviewed.object);
    const locator = candidate.provenance[0]!.locator as {
      sourceHash: string;
      concept: string;
      contextId: string;
      occurrence: number;
      contextScope: "consolidated";
      dimensions: [];
    };
    parsedArtifacts.push({
      kind: "xbrl_fact",
      id: candidate.sourceArtifactIds[0]!,
      sourceDocumentId: source.id,
      sourceHash,
      sourceClass: "primary",
      concept: locator.concept,
      normalizedValue: candidate.value,
      contextId: locator.contextId,
      contextScope: locator.contextScope,
      dimensions: locator.dimensions,
      unit: candidate.unit,
      period: { kind: "instant", instant: candidate.period! },
      locator,
      parserName: "inline-xbrl",
      parserVersion: "xbrl-v2",
      warnings: []
    });
  }
  parsedArtifacts.push({
    kind: "text_block",
    id: "artifact_full_body_sentinel",
    sourceDocumentId: source.id,
    sourceHash,
    sourceClass: "primary",
    normalizedText: ARTIFACT_BODY_SENTINEL,
    locator: { sourceHash, section: "Private full artifact", charStart: 0, charEnd: ARTIFACT_BODY_SENTINEL.length },
    parserName: "inline-xbrl",
    parserVersion: "xbrl-v2",
    warnings: []
  });
  await writeParsedArtifacts({
    projectRoot: root,
    sourceDocumentId: source.id,
    parserName: "inline-xbrl",
    parserVersion: "xbrl-v2",
    inputHash: sourceHash,
    artifacts: parsedArtifacts,
    warnings: [],
    coverage: { facts: 10, textBlocks: 1 }
  });

  const baselineCandidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_project_nvda", now: "2026-09-01T02:00:00Z" });
  if (approve) {
    await writeLegacyBaselineArchive(root, baselineCandidate);
    await approveInitialBaseline({
      projectRoot: root,
      candidateId: baselineCandidate.id,
      now: "2026-09-01T03:00:00Z",
      request: {
        kind: "initial_baseline_approval_request", projectId: "project_nvda", candidateId: baselineCandidate.id,
        expectedCandidateHash: baselineCandidate.candidateHash,
        claimApprovals: Object.entries(baselineCandidate.claimVersions).map(([claimId, expectedVersion]) => ({
          claimId, expectedVersion, expectedClaimHash: baselineCandidate.contentBindings.claims[claimId]!, expectedEvidenceStrength: "insufficient"
        })),
        reviewer: "project_owner", reason: "Activate reviewed hypotheses while preserving insufficient evidence strength."
      }
    });
    await writeDogfoodCheckpoint(root, candidates.map((candidate) => candidate.id));
  }
  return { root, candidates };
}

let acceptedTemplatePromise: Promise<{ root: string; candidates: FactCandidate[] }> | undefined;

async function createAcceptedProject(): Promise<{ root: string; candidates: FactCandidate[] }> {
  const template = await (acceptedTemplatePromise ??= createAcceptedProjectFresh(false));
  process.env.FRH_SEC_USER_AGENT = USER_AGENT_SENTINEL;
  const parent = await mkdtemp(join(tmpdir(), "review-console-accepted-clone-"));
  roots.push(parent);
  const root = join(parent, "project");
  await cp(template.root, root, { recursive: true });
  await Promise.all([
    rm(join(root, ".research", "project-state.mutex"), { force: true }),
    rm(join(root, ".research", "project-state.mutex-wal"), { force: true }),
    rm(join(root, ".research", "project-state.mutex-shm"), { force: true }),
    rm(join(root, ".research", "mutexes", "candidate-state.sqlite"), { force: true }),
    rm(join(root, ".research", "mutexes", "candidate-state.sqlite-wal"), { force: true }),
    rm(join(root, ".research", "mutexes", "candidate-state.sqlite-shm"), { force: true })
  ]);
  for (const window of ["baseline", "update"] as const) {
    const checkpointPath = join(root, ".research", "dogfood", `${window}.checkpoint.json`);
    try {
      const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
      const { checkpointHash: _checkpointHash, ...snapshot } = checkpoint;
      snapshot.diagnostics.fullPath = join(root, ".research", "dogfood", "diagnostics", `${window}-${snapshot.diagnostics.fullHash}.json`);
      await writeFile(checkpointPath, `${JSON.stringify({ ...snapshot, checkpointHash: hash(snapshot) }, null, 2)}\n`, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return { root, candidates: structuredClone(template.candidates) };
}

afterAll(async () => {
  const template = await acceptedTemplatePromise;
  if (template) await rm(template.root, { recursive: true, force: true });
});

function assertNoSensitiveContent(value: unknown): void {
  const text = JSON.stringify(value);
  for (const sentinel of [SOURCE_BODY_SENTINEL, ARTIFACT_BODY_SENTINEL, CLAIM_BODY_SENTINEL, JOURNAL_BODY_SENTINEL, USER_AGENT_SENTINEL]) {
    expect(text).not.toContain(sentinel);
  }
  expect(text).not.toMatch(/(?:^|[^A-Za-z])[A-Za-z]:[\\/]/);
}

describe("bounded Review Console project read model", { timeout: 30_000 }, () => {
  it("reads candidate state once and resolves hundreds of details with bounded concurrency", async () => {
    const candidates = Array.from({ length: 240 }, (_, index) => FactCandidateSchema.parse({
      kind: "fact_candidate",
      id: `candidate_pool_${String(index).padStart(3, "0")}`,
      version: 1,
      candidateType: "structured",
      riskTier: "medium",
      status: "pending_review",
      subjectEntityId: "entity_pool",
      predicate: "revenue",
      value: String(index),
      unit: "USD",
      period: "FY2026",
      sourceClass: "primary",
      sourceArtifactIds: [`artifact_pool_${index}`],
      provenance: [{ artifactId: `artifact_pool_${index}`, sourceDocumentId: "source_pool", sourceHash, sourceClass: "primary", locator: { sourceHash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }],
      ruleId: "rule_pool",
      inputHash: sourceHash,
      profileId: "profile_pool",
      profileHash: "b".repeat(64),
      ruleHash: "c".repeat(64)
    }));
    let stateReads = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await readCandidateDetailsForConsole({
      projectRoot: "unused",
      projectId: "project_pool",
      concurrency: 4,
      readState: async () => {
        stateReads += 1;
        return { kind: "candidate-state" as const, version: 1 as const, candidates, reviewEvents: [] };
      },
      resolveDetail: async (_root, candidate) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(1);
        inFlight -= 1;
        return candidate.id;
      }
    });
    expect(stateReads).toBe(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(result.details).toHaveLength(240);
    expect(result.state.candidates).toHaveLength(240);
  });

  it("waits for every bounded detail worker to settle before surfacing a resolver failure", async () => {
    const candidates = Array.from({ length: 40 }, (_, index) => FactCandidateSchema.parse({
      kind: "fact_candidate", id: `candidate_failure_pool_${index}`, version: 1, candidateType: "structured", riskTier: "medium", status: "pending_review",
      subjectEntityId: "entity_pool", predicate: "revenue", value: String(index), unit: "USD", period: "FY2026", sourceClass: "primary",
      sourceArtifactIds: [`artifact_failure_${index}`], provenance: [{ artifactId: `artifact_failure_${index}`, sourceDocumentId: "source_pool", sourceHash, sourceClass: "primary", locator: { sourceHash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }],
      ruleId: "rule_pool", inputHash: sourceHash, profileId: "profile_pool", profileHash: "b".repeat(64), ruleHash: "c".repeat(64)
    }));
    let inFlight = 0;
    let calls = 0;
    const failure = await readCandidateDetailsForConsole({
      projectRoot: "unused",
      projectId: "project_pool",
      concurrency: 4,
      readState: async () => ({ kind: "candidate-state" as const, version: 1 as const, candidates, reviewEvents: [] }),
      resolveDetail: async (_root, candidate) => {
        calls += 1;
        inFlight += 1;
        try {
          if (candidate.id.endsWith("_0")) { await delay(1); throw new Error("resolver failure"); }
          await delay(10);
          return candidate.id;
        } finally {
          inFlight -= 1;
        }
      }
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("resolver failure");
    expect(calls).toBeLessThanOrEqual(4);
    expect(inFlight).toBe(0);
  });

  it("fails closed on an empty Claim junction instead of treating it as an empty directory", async () => {
    const { root } = await createAcceptedProject();
    const pointer = "research/claims";
    const outside = await mkdtemp(join(tmpdir(), "review-console-empty-junction-"));
    roots.push(outside);
    await rm(join(root, ...pointer.split("/")), { recursive: true, force: true });
    await directoryLink(outside, join(root, ...pointer.split("/")));

    const failure = await readProjectOverview(root).catch((error) => error);

    expect(failure).toBeInstanceOf(ReviewConsoleReadError);
    expect(failure).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer });
    expect(await readdir(outside)).toEqual([]);
  });

  it("projects an accepted initial Baseline as baseline_complete even when the last dogfood checkpoint awaited promotion", async () => {
    const { root } = await createAcceptedProject();
    const checkpointPath = join(root, ".research", "dogfood", "baseline.checkpoint.json");
    const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
    const { checkpointHash: _checkpointHash, ...stale } = {
      ...checkpoint,
      stage: "baseline_awaiting_user_promotion",
      nextRequiredAction: "user must explicitly promote baseline candidate candidate_project_nvda"
    };
    await writeFile(checkpointPath, `${JSON.stringify({ ...stale, checkpointHash: hash(stale) }, null, 2)}\n`, "utf8");

    const overview = await readProjectOverview(root);
    expect(overview.project.acceptedBaselineId).toBe("candidate_project_nvda");
    expect(overview.dogfood.baseline).toMatchObject({ stage: "baseline_complete", nextRequiredAction: "Run the update window." });
    expect(overview.dogfood.baseline?.nextRequiredAction).not.toMatch(/promote/i);
  });

  it("exports only the bounded Review Console entrypoints needed by later adapters", () => {
    expect(publicApi).toMatchObject({
      readProjectOverview: expect.any(Function),
      listCandidateSummaries: expect.any(Function),
      readCandidateDetail: expect.any(Function),
      readBaselineCandidateView: expect.any(Function),
      readRecentAuditEvents: expect.any(Function)
    });
  });

  it("rejects a non-addressable text locator at the DTO boundary", () => {
    expect(() => BoundedProvenanceLocatorSchema.parse({ sourceHash, section: "MD&A", charStart: 10, charEnd: 10 })).toThrow(/range|addressable/i);
  });

  it("rejects semantically inconsistent Baseline state DTOs", () => {
    const binding = {
      claimId: "claim_demand", candidateVersion: 1, candidateHash: "a".repeat(64), candidateCurrent: true, currentVersion: 1, currentHash: "a".repeat(64),
      currentStatus: "draft" as const, evidenceStrength: "insufficient" as const,
      pointer: "research/claims/claim_demand.md"
    };
    const candidate = {
      id: "candidate_project_nvda", candidateHash: "b".repeat(64), builtAt: "2026-09-01T02:00:00Z",
      counts: { claims: 1, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baseline-candidates/candidate_project_nvda.json"
    };
    const accepted = {
      id: candidate.id, acceptedAt: "2026-09-01T03:00:00Z", claimVersions: { claim_demand: 2 },
      counts: candidate.counts, pointer: ".research/baselines/candidate_project_nvda.json"
    };
    const approval = {
      id: "initial_baseline_approval_1", reviewer: "owner", reason: "Reviewed.", approvedAt: "2026-09-01T03:00:00Z",
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    };
    expect(() => BaselineCandidateViewSchema.parse({ state: "none", claimBindings: [binding] })).toThrow();
    expect(() => BaselineCandidateViewSchema.parse({ state: "candidate", candidate: { ...candidate, counts: { ...candidate.counts, claims: 2 } }, approvable: true, claimBindings: [binding] })).toThrow();
    expect(() => BaselineCandidateViewSchema.parse({ state: "candidate", candidate, approvable: true, claimBindings: [binding, binding] })).toThrow();
    expect(() => BaselineCandidateViewSchema.parse({ state: "candidate", candidate, approvable: true, claimBindings: [{ ...binding, candidateCurrent: false }] })).toThrow();
    const acceptedBinding = {
      ...binding,
      candidateCurrent: undefined,
      acceptedVersion: 2,
      acceptedSnapshot: {
        title: "Demand", statement: "Demand remains durable.", status: "active" as const,
        evidenceStrength: "insufficient" as const, version: 2, openQuestions: [], invalidationConditions: [], hash: "c".repeat(64)
      },
      currentVersion: 2,
      currentHash: "c".repeat(64),
      currentStatus: "active" as const
    };
    expect(() => BaselineCandidateViewSchema.parse({ state: "accepted", candidate, accepted: { ...accepted, id: "candidate_other" }, approval, claimBindings: [acceptedBinding] })).toThrow();
    expect(() => BaselineCandidateViewSchema.parse({ state: "accepted", candidate, accepted: { ...accepted, counts: { ...accepted.counts, facts: 9 } }, approval, claimBindings: [acceptedBinding] })).toThrow();
    expect(() => BaselineCandidateViewSchema.parse({ state: "accepted", candidate, accepted: { ...accepted, claimVersions: { claim_demand: 2, claim_extra: 2 } }, approval, claimBindings: [acceptedBinding] })).toThrow();
    expect(() => BaselineCandidateViewSchema.parse({ state: "accepted", candidate, accepted, approval, claimBindings: [{ ...acceptedBinding, acceptedVersion: 3 }] })).toThrow();
  });

  it("assembles the accepted real-shape overview without source, artifact, journal, or secret bodies", async () => {
    const { root } = await createAcceptedProject();

    const overview = await readProjectOverview(root);

    expect(overview).toMatchObject({
      project: {
        id: "project_nvda", name: "NVIDIA Company Research", status: "active", acceptedBaselineId: "candidate_project_nvda",
        primaryEntity: { id: "entity_nvidia", name: "NVIDIA", type: "company", pointer: "research/company/entity_nvidia.md" }
      },
      acceptedBaseline: { id: "candidate_project_nvda", acceptedAt: "2026-09-01T03:00:00Z", counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 } },
      candidateLifecycle: { total: 10, pending: 0, accepted: 10, modified: 0, rejected: 0, deferred: 0, promoted: 10 }
    });
    expect(overview.claims).toHaveLength(2);
    expect(overview.claims).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "claim_demand", status: "active", evidenceStrength: "insufficient", version: 2, currentHash: expect.stringMatching(/^[0-9a-f]{64}$/), userConfirmedAt: "2026-09-01T03:00:00Z", pointer: "research/claims/claim_demand.md" }),
      expect.objectContaining({ id: "claim_supply", status: "active", evidenceStrength: "insufficient", version: 2, userConfirmedAt: "2026-09-01T03:00:00Z", pointer: "research/claims/claim_supply.md" })
    ]));
    expect(overview.dogfood.baseline).toMatchObject({
      stage: "baseline_complete", sourceCoverage: { selected: 1 }, parserCoverage: { html: 1, xbrl: 1, pdf: 0, artifacts: 10 },
      diagnosticCounts: {}, nextRequiredAction: "Run the update window.",
      diagnosticsPointer: expect.stringMatching(/^\.research\/dogfood\/diagnostics\/baseline-[0-9a-f]{64}\.json$/)
    });
    expect(overview.recentAudit).toMatchObject({ kind: "initial_baseline_approval", reviewer: "project_owner", candidateId: "candidate_project_nvda" });
    assertNoSensitiveContent(overview);
  });

  it("returns sorted bounded candidate summaries and strict detail provenance", async () => {
    const { root } = await createAcceptedProject();

    const page = await listCandidateSummaries(root);
    const summaries = page.items;
    const detail = await readCandidateDetail(root, summaries[0]!.id);

    expect(summaries).toHaveLength(10);
    expect(page.nextCursor).toBeUndefined();
    expect(summaries.slice(0, 3).every((candidate) => candidate.riskTier === "high")).toBe(true);
    expect(summaries[0]).toMatchObject({
      status: "accepted",
      promotedFactId: expect.stringMatching(/^fact_/),
      excerpt: expect.stringMatching(/^Bounded filing excerpt/),
      expectedHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      currentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      pointer: "candidates/state.json"
    });
    expect(summaries[0]!.expectedHash).toBe(summaries[0]!.currentHash);
    expect(detail).toMatchObject({
      id: summaries[0]!.id, expectedHash: summaries[0]!.currentHash, currentHash: summaries[0]!.currentHash,
      sourceClass: "primary", parserVersion: "xbrl-v2", excerpt: expect.stringMatching(/^Bounded filing excerpt/), artifactKind: "xbrl_fact",
      source: { id: "source_nvda_10k", title: "NVIDIA 10-K", publisher: "NVIDIA", sourceUrl: "https://example.invalid/nvda-10k", publishedAt: "2026-08-31T20:00:00Z", observedAt: "2026-09-01T00:10:00Z", effectivePeriod: "FY2026", parseStatus: "parsed", pointer: "extracted/documents/source_nvda_10k/metadata.json" },
      provenance: { sourceDocumentId: "source_nvda_10k", locator: { contextScope: "consolidated", dimensions: [] } },
      pointer: "candidates/state.json"
    });
    expect(JSON.stringify(detail).length).toBeLessThan(5_000);
    expect(await readCandidateDetail(root, "candidate_missing").catch((error) => error)).toMatchObject({ code: "NOT_FOUND", pointer: "candidates/state.json" });
    assertNoSensitiveContent([summaries, detail]);
  });

  it("shows an accepted baseline with historical approval instead of a pending confirmation", async () => {
    const { root } = await createAcceptedProject();

    const view = await readBaselineCandidateView(root);
    const audits = await readRecentAuditEvents(root, 100);

    expect(view).toMatchObject({
      state: "accepted", candidate: { id: "candidate_project_nvda", counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 } },
      accepted: { id: "candidate_project_nvda", claimVersions: { claim_demand: 2, claim_supply: 2 } },
      approval: { reviewer: "project_owner", reason: "Activate reviewed hypotheses while preserving insufficient evidence strength." }
    });
    expect(view.claimBindings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        claimId: "claim_demand",
        candidateVersion: 1,
        candidateHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        acceptedVersion: 2,
        acceptedSnapshot: {
          title: "Data center demand remains durable",
          statement: "Cloud investment supports demand.",
          status: "active",
          evidenceStrength: "insufficient",
          version: 2,
          openQuestions: ["Is cloud capex accelerating?"],
          invalidationConditions: ["Cloud capex contracts."],
          hash: expect.stringMatching(/^[0-9a-f]{64}$/)
        },
        currentVersion: 2,
        currentStatus: "active",
        evidenceStrength: "insufficient",
        currentHash: expect.stringMatching(/^[0-9a-f]{64}$/)
      })
    ]));
    expect(audits).toHaveLength(11);
    expect(audits[0]).toMatchObject({ kind: "initial_baseline_approval", candidateId: "candidate_project_nvda", transitions: { count: 2 } });
    expect(audits.every((audit) => audit.reason.length <= 2_000)).toBe(true);
    expect(await readRecentAuditEvents(root, 1)).toHaveLength(1);
    expect(await readRecentAuditEvents(root, 0).catch((error) => error)).toMatchObject({ code: "INVALID_INPUT" });
    expect(await readRecentAuditEvents(root, 101).catch((error) => error)).toMatchObject({ code: "INVALID_INPUT" });
    assertNoSensitiveContent([view, audits]);
  });

  it("keeps the accepted Claim snapshot immutable when the current Claim diverges", async () => {
    const { root } = await createAcceptedProject();
    const store = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
    const current = await store.read("claim_demand");
    await store.write({
      ...current.object,
      title: "Current demand is challenged",
      statement: "New evidence challenges the accepted statement.",
      status: "challenged",
      evidenceStrength: "strong",
      version: 3,
      openQuestions: ["What changed after acceptance?"],
      invalidationConditions: ["Current evidence reverses."],
      updatedAt: "2026-09-02T00:00:00Z"
    }, current.body);

    const view = await readBaselineCandidateView(root);

    expect(view).toMatchObject({ state: "accepted" });
    if (view.state !== "accepted") throw new Error("accepted view required");
    const demand = view.claimBindings.find((binding) => binding.claimId === "claim_demand");
    expect(demand).toMatchObject({
      candidateVersion: 1,
      candidateHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      acceptedVersion: 2,
      acceptedSnapshot: {
        title: "Data center demand remains durable",
        statement: "Cloud investment supports demand.",
        status: "active",
        evidenceStrength: "insufficient",
        version: 2,
        openQuestions: ["Is cloud capex accelerating?"],
        invalidationConditions: ["Cloud capex contracts."],
        hash: expect.stringMatching(/^[0-9a-f]{64}$/)
      },
      currentVersion: 3,
      currentStatus: "challenged",
      evidenceStrength: "strong",
      currentHash: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    expect(demand?.currentHash).not.toBe(demand?.acceptedSnapshot?.hash);
    assertNoSensitiveContent(view);
  });

  it("marks pending Claim bindings stale for body hash, version, or status changes", async () => {
    const { root } = await createAcceptedProjectFresh(true, false);
    const store = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
    const original = await store.read("claim_demand");
    const initial = await readBaselineCandidateView(root);
    expect(initial).toMatchObject({
      state: "candidate",
      approvable: true,
      claimBindings: expect.arrayContaining([expect.objectContaining({ claimId: "claim_demand", candidateCurrent: true, candidateHash: expect.stringMatching(/^[0-9a-f]{64}$/) })])
    });
    if (initial.state !== "candidate") throw new Error("candidate view required");
    const candidateHash = initial.claimBindings.find((binding) => binding.claimId === "claim_demand")?.candidateHash;

    await store.write(original.object, `${original.body}\nChanged body only.\n`);
    const bodyChanged = await readBaselineCandidateView(root);
    expect(bodyChanged).toMatchObject({ state: "candidate", approvable: false, claimBindings: expect.arrayContaining([expect.objectContaining({ claimId: "claim_demand", candidateCurrent: false, candidateHash })]) });

    await store.write({ ...original.object, version: 2, updatedAt: "2026-09-02T00:00:00Z" }, original.body);
    const versionChanged = await readBaselineCandidateView(root);
    expect(versionChanged).toMatchObject({ state: "candidate", approvable: false, claimBindings: expect.arrayContaining([expect.objectContaining({ claimId: "claim_demand", candidateVersion: 1, currentVersion: 2, candidateCurrent: false })]) });

    await store.write({ ...original.object, status: "active", updatedAt: "2026-09-02T00:00:00Z" }, original.body);
    const statusChanged = await readBaselineCandidateView(root);
    expect(statusChanged).toMatchObject({ state: "candidate", approvable: false, claimBindings: expect.arrayContaining([expect.objectContaining({ claimId: "claim_demand", currentStatus: "active", candidateCurrent: false })]) });
  });

  it("fails closed when an accept audit and current candidate are semantically rewritten behind a valid state hash", async () => {
    const { root } = await createAcceptedProject();
    const statePath = join(root, "candidates", "state.json");
    const manifestPath = join(root, "candidates", "manifest.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.reviewEvents[0].after.value = "999999";
    state.candidates[0].value = "999999";
    await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.stateHash = hash(state);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const failure = await listCandidateSummaries(root).catch((error) => error);

    expect(failure).toBeInstanceOf(ReviewConsoleReadError);
    expect(failure).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "candidates/state.json" });
    expect(JSON.stringify(failure)).not.toContain("999999");
  });

  it("counts every lifecycle state, applies the strict status filter, and keeps risk-first newest-period sorting", async () => {
    const { root, candidates } = await createAcceptedProject();
    const store = new CandidateStore({ root, projectId: "project_nvda" });
    const base = candidates[0]!;
    const additions = [
      { id: "candidate_deferred_newest", riskTier: "high" as const, period: "2028-12-31", action: "defer" as const },
      { id: "candidate_pending_next", riskTier: "high" as const, period: "2027-12-31" },
      { id: "candidate_modified_recent", riskTier: "high" as const, period: "2026-12-31", action: "modify" as const },
      { id: "candidate_rejected_new", riskTier: "medium" as const, period: "2029-12-31", action: "reject" as const }
    ];
    for (const [index, addition] of additions.entries()) {
      const candidate = FactCandidateSchema.parse({
        ...base,
        id: addition.id,
        status: "pending_review",
        riskTier: addition.riskTier,
        period: addition.period,
        sourceArtifactIds: [`artifact_lifecycle_${index}`],
        provenance: [{ ...base.provenance[0]!, artifactId: `artifact_lifecycle_${index}`, locator: { ...base.provenance[0]!.locator, contextId: `lifecycle_${index}` } }],
        ruleId: `rule_lifecycle_${index}`,
        ruleHash: String(index + 5).repeat(64)
      });
      await store.create(candidate);
      if (addition.action) {
        await store.review(candidate.id, {
          action: addition.action,
          reviewer: "project_owner",
          reason: "Lifecycle test decision.",
          expectedVersion: candidate.version,
          expectedHash: store.hash(candidate),
          reviewedAt: `2026-09-01T04:0${index}:00Z`,
          ...(addition.action === "modify" ? { replacement: { value: "2000" } } : {})
        });
      }
    }

    const overview = await readProjectOverview(root);
    const all = (await listCandidateSummaries(root)).items;
    const deferred = (await listCandidateSummaries(root, { status: "deferred" })).items;
    const firstPage = await listCandidateSummaries(root, { status: "accepted", promoted: true, limit: 2 });
    const secondPage = await listCandidateSummaries(root, { status: "accepted", promoted: true, limit: 2, cursor: firstPage.nextCursor });
    const switchedFilter = await listCandidateSummaries(root, { promoted: true, limit: 2, cursor: firstPage.nextCursor }).catch((error) => error);
    const cursorPayload = JSON.parse(Buffer.from(firstPage.nextCursor!, "base64url").toString("utf8"));
    const unknownCursor = Buffer.from(JSON.stringify({ ...cursorPayload, unknown: true }), "utf8").toString("base64url");
    const versionCursor = Buffer.from(JSON.stringify({ ...cursorPayload, version: 99 }), "utf8").toString("base64url");
    const unknownCursorFailure = await listCandidateSummaries(root, { status: "accepted", promoted: true, cursor: unknownCursor }).catch((error) => error);
    const versionCursorFailure = await listCandidateSummaries(root, { status: "accepted", promoted: true, cursor: versionCursor }).catch((error) => error);
    const pendingUnpromoted = await listCandidateSummaries(root, { status: "pending_review", promoted: false });
    const invalid = await listCandidateSummaries(root, { status: "deferred", arbitrary: true }).catch((error) => error);
    const invalidCursor = await listCandidateSummaries(root, { cursor: "not_a_valid_cursor" }).catch((error) => error);

    expect(overview.candidateLifecycle).toEqual({ total: 14, pending: 1, accepted: 10, modified: 1, rejected: 1, deferred: 1, promoted: 10 });
    expect(all.slice(0, 3).map((candidate) => candidate.id)).toEqual(["candidate_deferred_newest", "candidate_pending_next", "candidate_modified_recent"]);
    expect(deferred.map((candidate) => candidate.id)).toEqual(["candidate_deferred_newest"]);
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(secondPage.items).toHaveLength(2);
    expect(new Set([...firstPage.items, ...secondPage.items].map((candidate) => candidate.id)).size).toBe(4);
    expect(switchedFilter).toMatchObject({ code: "INVALID_INPUT" });
    expect(unknownCursorFailure).toMatchObject({ code: "INVALID_INPUT" });
    expect(versionCursorFailure).toMatchObject({ code: "INVALID_INPUT" });
    expect(pendingUnpromoted.items.map((candidate) => candidate.id)).toEqual(["candidate_pending_next"]);
    expect(invalid).toMatchObject({ code: "INVALID_INPUT", pointer: "candidates/state.json" });
    expect(invalidCursor).toMatchObject({ code: "INVALID_INPUT", pointer: "candidates/state.json" });

    const statePath = join(root, "candidates", "state.json");
    const stateManifestPath = join(root, "candidates", "manifest.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.candidates.find((candidate: { id: string }) => candidate.id === "candidate_pending_next").value = "snapshot changed outside current filter";
    state.candidates.reverse();
    await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    const stateManifest = JSON.parse(await readFile(stateManifestPath, "utf8"));
    stateManifest.stateHash = hash(state);
    await writeFile(stateManifestPath, `${JSON.stringify(stateManifest, null, 2)}\n`, "utf8");
    await writeFile(join(root, "candidates", "review.md"), candidateReviewProjection(state), "utf8");
    expect(await listCandidateSummaries(root, { status: "accepted", promoted: true, cursor: firstPage.nextCursor }).catch((error) => error)).toMatchObject({ code: "INVALID_INPUT" });
    assertNoSensitiveContent([overview, all, deferred, firstPage, secondPage, pendingUnpromoted, invalid, invalidCursor]);
  });

  it("returns bounded structured errors for strict manifest, audit, locator, and diagnostics pointer violations", async () => {
    const cases: Array<{
      name: string;
      mutate: (root: string) => Promise<void>;
      read: (root: string) => Promise<unknown>;
      code: string;
      pointer: string;
    }> = [
      {
        name: "manifest unknown field",
        mutate: async (root) => writeFile(join(root, "research-project.yaml"), `${await readFile(join(root, "research-project.yaml"), "utf8")}unexpectedField: true\n`, "utf8"),
        read: readProjectOverview,
        code: "INVALID_PROJECT_STATE",
        pointer: "research-project.yaml"
      },
      {
        name: "manifest nested unknown field",
        mutate: async (root) => {
          const path = join(root, "research-project.yaml");
          await writeFile(path, (await readFile(path, "utf8")).replace("  primaryPreferred: true", "  primaryPreferred: true\n  unexpectedNestedField: true"), "utf8");
        },
        read: readProjectOverview,
        code: "INVALID_PROJECT_STATE",
        pointer: "research-project.yaml"
      },
      {
        name: "audit tamper",
        mutate: async (root) => {
          const directory = join(root, ".research", "initial-baseline-approvals", "audits");
          const name = (await readdir(directory))[0]!;
          const audit = JSON.parse(await readFile(join(directory, name), "utf8"));
          audit.reason = "TAMPERED_AUDIT_REASON_SENTINEL";
          await writeFile(join(directory, name), `${JSON.stringify(audit, null, 2)}\n`, "utf8");
        },
        read: (root) => readRecentAuditEvents(root, 10),
        code: "INTEGRITY_CHECK_FAILED",
        pointer: ".research/initial-baseline-approvals/audits"
      },
      {
        name: "baseline candidate tamper",
        mutate: async (root) => {
          const path = join(root, ".research", "baseline-candidates", "candidate_project_nvda.json");
          const candidate = JSON.parse(await readFile(path, "utf8"));
          candidate.builtAt = "2026-09-01T09:00:00Z";
          await writeFile(path, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
        },
        read: readBaselineCandidateView,
        code: "INTEGRITY_CHECK_FAILED",
        pointer: ".research/baseline-candidates"
      },
      {
        name: "candidate state unknown field",
        mutate: async (root) => {
          const statePath = join(root, "candidates", "state.json");
          const manifestPath = join(root, "candidates", "manifest.json");
          const state = { ...JSON.parse(await readFile(statePath, "utf8")), unexpectedField: true };
          await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
          const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
          manifest.stateHash = hash(state);
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        },
        read: listCandidateSummaries,
        code: "INVALID_PROJECT_STATE",
        pointer: "candidates/state.json"
      },
      {
        name: "orphan candidate review event",
        mutate: async (root) => {
          const statePath = join(root, "candidates", "state.json");
          const manifestPath = join(root, "candidates", "manifest.json");
          const state = JSON.parse(await readFile(statePath, "utf8"));
          const orphan = structuredClone(state.reviewEvents[0]);
          orphan.id = "review_orphan_1";
          orphan.candidateId = "candidate_orphan";
          orphan.before.id = "candidate_orphan";
          orphan.after.id = "candidate_orphan";
          orphan.candidateHash = hash(orphan.before);
          state.reviewEvents.push(orphan);
          await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
          const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
          manifest.reviewEventCount = state.reviewEvents.length;
          manifest.stateHash = hash(state);
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        },
        read: listCandidateSummaries,
        code: "INTEGRITY_CHECK_FAILED",
        pointer: "candidates/state.json"
      },
      {
        name: "duplicate candidate identity",
        mutate: async (root) => {
          const statePath = join(root, "candidates", "state.json");
          const manifestPath = join(root, "candidates", "manifest.json");
          const state = JSON.parse(await readFile(statePath, "utf8"));
          state.candidates.push(structuredClone(state.candidates[0]));
          await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
          const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
          manifest.candidateCount = state.candidates.length;
          manifest.stateHash = hash(state);
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        },
        read: listCandidateSummaries,
        code: "INTEGRITY_CHECK_FAILED",
        pointer: "candidates/state.json"
      },
      {
        name: "locator unknown field",
        mutate: async (root) => {
          const statePath = join(root, "candidates", "state.json");
          const manifestPath = join(root, "candidates", "manifest.json");
          const state = JSON.parse(await readFile(statePath, "utf8"));
          const candidateId = state.candidates[0].id;
          state.candidates[0].provenance[0].locator.secret = "LOCATOR_SECRET_SENTINEL";
          state.reviewEvents[0].before.provenance[0].locator.secret = "LOCATOR_SECRET_SENTINEL";
          state.reviewEvents[0].after.provenance[0].locator.secret = "LOCATOR_SECRET_SENTINEL";
          state.reviewEvents[0].candidateHash = hash(state.reviewEvents[0].before);
          await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
          const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
          manifest.stateHash = hash(state);
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
          await writeFile(join(root, "candidates", "review.md"), candidateReviewProjection(state), "utf8");
          await writeFile(join(root, "candidate-id.txt"), candidateId, "utf8");
        },
        read: async (root) => readCandidateDetail(root, await readFile(join(root, "candidate-id.txt"), "utf8")),
        code: "INTEGRITY_CHECK_FAILED",
        pointer: "extracted/documents/source_nvda_10k/metadata.json"
      },
      {
        name: "diagnostics pointer escape",
        mutate: async (root) => {
          const checkpointPath = join(root, ".research", "dogfood", "baseline.checkpoint.json");
          const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
          const { checkpointHash: _checkpointHash, ...snapshot } = checkpoint;
          snapshot.diagnostics.fullPath = "C:\\outside\\secret-diagnostics.json";
          await writeFile(checkpointPath, `${JSON.stringify({ ...snapshot, checkpointHash: hash(snapshot) }, null, 2)}\n`, "utf8");
        },
        read: readProjectOverview,
        code: "POINTER_ESCAPE",
        pointer: ".research/dogfood"
      }
    ];

    for (const example of cases) {
      const { root } = await createAcceptedProject();
      await example.mutate(root);
      const failure = await example.read(root).catch((error) => error);
      expect(failure, example.name).toBeInstanceOf(ReviewConsoleReadError);
      expect(failure, example.name).toMatchObject({ code: example.code, pointer: example.pointer });
      expect(JSON.stringify(failure), example.name).not.toMatch(/SENTINEL|C:\\outside/);
    }
  }, 30_000);

  it("treats candidate source metadata as required provenance state rather than optional display data", async () => {
    const { root } = await createAcceptedProject();
    const candidateId = (await listCandidateSummaries(root)).items[0]!.id;
    await unlink(join(root, "extracted", "documents", "source_nvda_10k", "metadata.json"));

    const failure = await readCandidateDetail(root, candidateId).catch((error) => error);

    expect(failure).toMatchObject({
      code: "REQUIRED_STATE_MISSING",
      pointer: "extracted/documents/source_nvda_10k/metadata.json"
    });
  });

  it("binds accepted baseline bytes, summary bytes, and same-version current Claim bodies to the committed journal", async () => {
    const mutations = [
      async (root: string) => {
        const path = join(root, ".research", "baselines", "candidate_project_nvda.json");
        await writeFile(path, JSON.stringify(JSON.parse(await readFile(path, "utf8"))), "utf8");
      },
      async (root: string) => {
        await writeFile(join(root, "research", "baselines", "candidate_project_nvda.md"), "# Rewritten summary\n", "utf8");
      },
      async (root: string) => {
        const path = join(root, "research", "claims", "claim_demand.md");
        await writeFile(path, `${await readFile(path, "utf8")}\nCURRENT_CLAIM_BODY_TAMPER_SENTINEL\n`, "utf8");
      }
    ];
    for (const mutate of mutations) {
      const { root } = await createAcceptedProject();
      await mutate(root);
      const failure = await readBaselineCandidateView(root).catch((error) => error);
      expect(failure).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: ".research/baseline-candidates" });
      expect(JSON.stringify(failure)).not.toContain("TAMPER_SENTINEL");
    }
  }, 30_000);

  it("rejects checkpoint diagnostic summaries that diverge from the hash-verified full diagnostics", async () => {
    const { root } = await createAcceptedProject();
    const checkpointPath = join(root, ".research", "dogfood", "baseline.checkpoint.json");
    const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
    const { checkpointHash: _checkpointHash, ...snapshot } = checkpoint;
    snapshot.diagnostics.warningCount = 1;
    await writeFile(checkpointPath, `${JSON.stringify({ ...snapshot, checkpointHash: hash(snapshot) }, null, 2)}\n`, "utf8");

    const failure = await readProjectOverview(root).catch((error) => error);

    expect(failure).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "research-project.yaml" });
  });

  it("fails closed on missing, orphaned, tampered, or unknown legacy baseline archive entries", async () => {
    const mutations = [
      async (root: string) => {
        const directory = join(root, ".research", "baseline-candidates", "archive");
        const audit = (await readdir(directory)).find((name) => name.endsWith(".audit.json"))!;
        await unlink(join(directory, audit));
      },
      async (root: string) => {
        const directory = join(root, ".research", "baseline-candidates", "archive");
        const auditName = (await readdir(directory)).find((name) => name.endsWith(".audit.json"))!;
        const audit = JSON.parse(await readFile(join(directory, auditName), "utf8"));
        audit.unexpected = true;
        await writeFile(join(directory, auditName), `${JSON.stringify(audit, null, 2)}\n`, "utf8");
      },
      async (root: string) => {
        const directory = join(root, "research", "baseline-candidates", "archive");
        const summary = (await readdir(directory))[0]!;
        await writeFile(join(directory, summary), "# Tampered archive summary\n", "utf8");
      },
      async (root: string) => {
        const directory = join(root, ".research", "baseline-candidates", "archive");
        const rawName = (await readdir(directory)).find((name) => name.endsWith(".json") && !name.endsWith(".audit.json"))!;
        await writeFile(join(directory, rawName), `${await readFile(join(directory, rawName), "utf8")} `, "utf8");
      },
      async (root: string) => {
        await mkdir(join(root, ".research", "baseline-candidates", "unexpected"));
      },
      async (root: string) => {
        const directory = join(root, ".research", "baseline-candidates");
        const active = JSON.parse(await readFile(join(directory, "candidate_project_nvda.json"), "utf8"));
        const { candidateHash: _candidateHash, ...snapshot } = active;
        const extraSnapshot = { ...snapshot, id: "candidate_extra", candidatePath: ".research/baseline-candidates/candidate_extra.json" };
        const extra = { ...extraSnapshot, candidateHash: hashBaselineCandidate(extraSnapshot) };
        await writeFile(join(directory, "candidate_extra.json"), `${JSON.stringify(extra, null, 2)}\n`, "utf8");
      }
    ];
    for (const mutate of mutations) {
      const { root } = await createAcceptedProject();
      await mutate(root);
      const failure = await readBaselineCandidateView(root).catch((error) => error);
      expect(failure).toBeInstanceOf(ReviewConsoleReadError);
      expect(["INTEGRITY_CHECK_FAILED", "INVALID_PROJECT_STATE"]).toContain(failure.code);
      expect(failure.pointer).toBe(".research/baseline-candidates");
    }
  }, 30_000);

  it("fails closed on orphaned, tampered, or cross-bound Evidence Rail artifacts", async () => {
    const artifactFiles = async (root: string) => {
      const sourceDirectoryName = (await readdir(join(root, "extracted"))).find((name) => name.startsWith("id_"))!;
      const parserDirectoryName = (await readdir(join(root, "extracted", sourceDirectoryName))).find((name) => name.startsWith("id_"))!;
      const directory = join(root, "extracted", sourceDirectoryName, parserDirectoryName);
      return { artifacts: join(directory, "artifacts.jsonl"), manifest: join(directory, "manifest.json") };
    };
    const mutations = [
      { mutate: async (root: string, _candidateId: string) => {
        await unlink((await artifactFiles(root)).manifest);
      }, pointer: /^extracted\/id_[0-9a-f]{64}\/id_[0-9a-f]{64}\/manifest\.json$/ },
      { mutate: async (root: string, _candidateId: string) => {
        await unlink((await artifactFiles(root)).artifacts);
      }, pointer: /^extracted\/id_[0-9a-f]{64}\/id_[0-9a-f]{64}\/artifacts\.jsonl$/ },
      { mutate: async (root: string, _candidateId: string) => {
        const path = (await artifactFiles(root)).artifacts;
        await writeFile(path, (await readFile(path, "utf8")).replace('"occurrence":9', '"occurrence":999'), "utf8");
      }, pointer: /^extracted\/id_[0-9a-f]{64}\/id_[0-9a-f]{64}\/artifacts\.jsonl$/ },
      { mutate: async (root: string, candidateId: string) => {
        const statePath = join(root, "candidates", "state.json");
        const manifestPath = join(root, "candidates", "manifest.json");
        const state = JSON.parse(await readFile(statePath, "utf8"));
        const candidate = state.candidates.find((item: { id: string }) => item.id === candidateId);
        const event = state.reviewEvents.find((item: { candidateId: string }) => item.candidateId === candidateId);
        candidate.sourceArtifactIds = ["artifact_cross_bound"];
        event.before.sourceArtifactIds = ["artifact_cross_bound"];
        event.after.sourceArtifactIds = ["artifact_cross_bound"];
        event.candidateHash = hash(event.before);
        await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.stateHash = hash(state);
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      }, pointer: "candidates/state.json" }
    ];
    for (const example of mutations) {
      const { root } = await createAcceptedProject();
      const candidateId = (await listCandidateSummaries(root)).items[0]!.id;
      await example.mutate(root, candidateId);
      const failure = await readCandidateDetail(root, candidateId).catch((error) => error);
      expect(failure).toMatchObject({ code: "INTEGRITY_CHECK_FAILED" });
      if (typeof example.pointer === "string") expect(failure.pointer).toBe(example.pointer);
      else expect(failure.pointer).toMatch(example.pointer);
      expect(JSON.stringify(failure)).not.toContain(ARTIFACT_BODY_SENTINEL);
    }
  }, 30_000);

  it("rejects an oversized candidate state before JSON parsing", async () => {
    const { root } = await createAcceptedProject();
    await truncate(join(root, "candidates", "state.json"), 16 * 1024 * 1024 + 1);

    const failure = await listCandidateSummaries(root).catch((error) => error);

    expect(failure).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: "candidates/state.json" });
  });

  it("preserves exact safe pointers for missing Entity and oversized checkpoint or diagnostics files", async () => {
    const cases = [
      {
        mutate: async (root: string) => unlink(join(root, "research", "company", "entity_nvidia.md")),
        pointer: "research/company/entity_nvidia.md"
      },
      {
        mutate: async (root: string) => truncate(join(root, ".research", "dogfood", "baseline.checkpoint.json"), 4 * 1024 * 1024 + 1),
        pointer: ".research/dogfood/baseline.checkpoint.json"
      },
      {
        mutate: async (root: string) => {
          const directory = join(root, ".research", "dogfood", "diagnostics");
          const name = (await readdir(directory))[0]!;
          await truncate(join(directory, name), 16 * 1024 * 1024 + 1);
        },
        pointer: /^\.research\/dogfood\/diagnostics\/baseline-[0-9a-f]{64}\.json$/
      }
    ];
    for (const example of cases) {
      const { root } = await createAcceptedProject();
      await example.mutate(root);
      const failure = await readProjectOverview(root).catch((error) => error);
      expect(failure).toBeInstanceOf(ReviewConsoleReadError);
      if (typeof example.pointer === "string") expect(failure.pointer).toBe(example.pointer);
      else expect(failure.pointer).toMatch(example.pointer);
    }
  }, 30_000);

  it("preserves exact Overview pointers for Claims, candidate state, approvals, and Baseline state", async () => {
    const cases = [
      {
        mutate: async (root: string) => rm(join(root, "research", "claims"), { recursive: true, force: true }),
        pointer: "research/claims",
        code: "REQUIRED_STATE_MISSING"
      },
      {
        mutate: async (root: string) => unlink(join(root, "candidates", "state.json")),
        pointer: "candidates/state.json",
        code: "REQUIRED_STATE_MISSING"
      },
      {
        mutate: async (root: string) => {
          const directory = join(root, ".research", "initial-baseline-approvals", "audits");
          const name = (await readdir(directory))[0]!;
          await writeFile(join(directory, name), `${await readFile(join(directory, name), "utf8")} `, "utf8");
        },
        pointer: ".research/initial-baseline-approvals/audits",
        code: "INTEGRITY_CHECK_FAILED"
      },
      {
        mutate: async (root: string) => unlink(join(root, ".research", "baseline-candidates", "candidate_project_nvda.json")),
        pointer: ".research/baseline-candidates",
        code: "INTEGRITY_CHECK_FAILED"
      }
    ];
    for (const example of cases) {
      const { root } = await createAcceptedProject();
      await example.mutate(root);
      const failure = await readProjectOverview(root).catch((error) => error);
      expect(failure).toBeInstanceOf(ReviewConsoleReadError);
      expect(failure.pointer).toBe(example.pointer);
      expect(failure.code).toBe(example.code);
    }
  }, 30_000);

  it("truncates bounded DTO text without splitting emoji or emitting lone surrogates", async () => {
    const { root } = await createAcceptedProject();
    const metadataPath = join(root, "extracted", "documents", "source_nvda_10k", "metadata.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    metadata.title = `${"a".repeat(1_999)}😀tail`;
    await writeFile(metadataPath, `${JSON.stringify(metadata)}\n`, "utf8");
    const candidateId = (await listCandidateSummaries(root)).items[0]!.id;

    const detail = await readCandidateDetail(root, candidateId);

    expect(detail.source.title.length).toBeLessThanOrEqual(2_000);
    expect(detail.source.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
  });

  it("surfaces handle-bound checkpoint and diagnostics symlink, replacement, and expansion failures with exact pointers", async () => {
    {
      const { root } = await createAcceptedProject();
      const pointer = ".research/dogfood/baseline.checkpoint.json";
      const path = join(root, pointer);
      const original = await readFile(path, "utf8");
      await rename(path, `${path}.old`);
      await writeFile(path, original.replace('"inputHash": "dddd', '"inputHash": "eddd'), "utf8");
      expect(await readProjectOverview(root).catch((error) => error)).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer });
    }
    {
      const { root } = await createAcceptedProject();
      const directory = join(root, ".research", "dogfood", "diagnostics");
      const name = (await readdir(directory))[0]!;
      const pointer = `.research/dogfood/diagnostics/${name}`;
      await appendFile(join(directory, name), "x", "utf8");
      expect(await readProjectOverview(root).catch((error) => error)).toMatchObject({ code: "INVALID_PROJECT_STATE", pointer });
    }
    {
      const { root } = await createAcceptedProject();
      const directory = join(root, ".research", "dogfood", "diagnostics");
      const name = (await readdir(directory))[0]!;
      const path = join(directory, name);
      const target = `${path}.real`;
      await rename(path, target);
      try {
        await symlink(target, path, "file");
      } catch (error) {
        if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
        throw error;
      }
      expect(await readProjectOverview(root).catch((error) => error)).toMatchObject({ code: "INTEGRITY_CHECK_FAILED", pointer: `.research/dogfood/diagnostics/${name}` });
    }
  }, 30_000);
});
