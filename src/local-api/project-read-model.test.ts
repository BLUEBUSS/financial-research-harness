import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import {
  ClaimSchema,
  EntitySchema,
  FactCandidateSchema,
  RelationshipSchema,
  SourceDocumentSchema,
  WatchpointSchema,
  type FactCandidate
} from "../domain/schemas.js";
import { buildBaselineCandidate } from "../project/baseline-candidate.js";
import { approveInitialBaseline } from "../project/initial-baseline-approval.js";
import { initializeProject } from "../project/initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import * as publicApi from "../index.js";
import {
  listCandidateSummaries,
  readBaselineCandidateView,
  readCandidateDetail,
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

afterEach(async () => {
  delete process.env.FRH_SEC_USER_AGENT;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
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

async function createAcceptedProject(): Promise<{ root: string; candidates: FactCandidate[] }> {
  const root = await mkdtemp(join(tmpdir(), "review-console-accepted-"));
  roots.push(root);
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
    sourceUrl: "https://example.invalid/nvda-10k", observedAt: "2026-09-01T00:10:00Z",
    originalPath: "sources/official/nvda-10k.html", extractedPath: "extracted/documents/source_nvda_10k/metadata.json",
    contentHash: sourceHash, parseStatus: "parsed"
  });
  await mkdir(join(root, "sources", "official"), { recursive: true });
  await mkdir(join(root, "extracted", "documents", source.id), { recursive: true });
  await mkdir(join(root, ".research", "artifacts"), { recursive: true });
  await writeFile(join(root, source.originalPath), SOURCE_BODY_SENTINEL, "utf8");
  await writeFile(join(root, "extracted", "documents", source.id, "metadata.json"), `${JSON.stringify(source)}\n`, "utf8");
  await writeFile(join(root, ".research", "artifacts", "full-artifact.json"), JSON.stringify({ body: ARTIFACT_BODY_SENTINEL }), "utf8");

  const store = new CandidateStore({ root, projectId: "project_nvda" });
  const candidates: FactCandidate[] = [];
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
  }

  const baselineCandidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_project_nvda", now: "2026-09-01T02:00:00Z" });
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
  return { root, candidates };
}

function assertNoSensitiveContent(value: unknown): void {
  const text = JSON.stringify(value);
  for (const sentinel of [SOURCE_BODY_SENTINEL, ARTIFACT_BODY_SENTINEL, CLAIM_BODY_SENTINEL, JOURNAL_BODY_SENTINEL, USER_AGENT_SENTINEL]) {
    expect(text).not.toContain(sentinel);
  }
  expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
}

describe("bounded Review Console project read model", () => {
  it("exports only the bounded Review Console entrypoints needed by later adapters", () => {
    expect(publicApi).toMatchObject({
      readProjectOverview: expect.any(Function),
      listCandidateSummaries: expect.any(Function),
      readCandidateDetail: expect.any(Function),
      readBaselineCandidateView: expect.any(Function),
      readRecentAuditEvents: expect.any(Function)
    });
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
      expect.objectContaining({ id: "claim_demand", status: "active", evidenceStrength: "insufficient", version: 2, userConfirmedAt: "2026-09-01T03:00:00Z", pointer: "research/claims/claim_demand.md" }),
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

    const summaries = await listCandidateSummaries(root);
    const detail = await readCandidateDetail(root, summaries[0]!.id);

    expect(summaries).toHaveLength(10);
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
      sourceClass: "primary", parserVersion: "xbrl-v2", excerpt: expect.stringMatching(/^Bounded filing excerpt/),
      provenance: { sourceDocumentId: "source_nvda_10k", locator: { contextScope: "consolidated", dimensions: [] } },
      pointer: "candidates/state.json"
    });
    expect(JSON.stringify(detail).length).toBeLessThan(5_000);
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
      expect.objectContaining({ claimId: "claim_demand", candidateVersion: 1, acceptedVersion: 2, currentVersion: 2, currentStatus: "active", evidenceStrength: "insufficient" })
    ]));
    expect(audits).toHaveLength(11);
    expect(audits[0]).toMatchObject({ kind: "initial_baseline_approval", candidateId: "candidate_project_nvda", transitions: { count: 2 } });
    expect(audits.every((audit) => audit.reason.length <= 2_000)).toBe(true);
    assertNoSensitiveContent([view, audits]);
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
    const all = await listCandidateSummaries(root);
    const deferred = await listCandidateSummaries(root, { status: "deferred" });
    const invalid = await listCandidateSummaries(root, { status: "deferred", arbitrary: true }).catch((error) => error);

    expect(overview.candidateLifecycle).toEqual({ total: 14, pending: 1, accepted: 10, modified: 1, rejected: 1, deferred: 1, promoted: 10 });
    expect(all.slice(0, 3).map((candidate) => candidate.id)).toEqual(["candidate_deferred_newest", "candidate_pending_next", "candidate_modified_recent"]);
    expect(deferred.map((candidate) => candidate.id)).toEqual(["candidate_deferred_newest"]);
    expect(invalid).toMatchObject({ code: "INVALID_INPUT", pointer: "candidates/state.json" });
    assertNoSensitiveContent([overview, all, deferred, invalid]);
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
          await writeFile(join(root, "candidate-id.txt"), candidateId, "utf8");
        },
        read: async (root) => readCandidateDetail(root, await readFile(join(root, "candidate-id.txt"), "utf8")),
        code: "INVALID_PROJECT_STATE",
        pointer: "candidates/state.json"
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
    const candidateId = (await listCandidateSummaries(root))[0]!.id;
    await unlink(join(root, "extracted", "documents", "source_nvda_10k", "metadata.json"));

    const failure = await readCandidateDetail(root, candidateId).catch((error) => error);

    expect(failure).toMatchObject({
      code: "REQUIRED_STATE_MISSING",
      pointer: "extracted/documents/source_nvda_10k/metadata.json"
    });
  });
});
