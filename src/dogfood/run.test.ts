import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PermissionFlag } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createHash } from "node:crypto";
import { canonicalJson } from "../change/assessment-hash.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import { ExtractionProfileSchema } from "../candidates/extraction-profile.js";
import { SourcePackSchema } from "../ingestion/source-pack.js";
import { BaselineCandidateSchema, ClaimSchema, FactSchema } from "../domain/schemas.js";
import { readParsedArtifacts } from "../parsing/artifact-store.js";
import { approveInitialBaseline } from "../project/initial-baseline-approval.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { bootstrapProject } from "./bootstrap.js";
import { runDogfood, readDogfoodCheckpoint } from "./run.js";

const templateRoot = resolve("fixtures/nvda/real");
const pack = SourcePackSchema.parse({
  kind: "financial-research-source-pack",
  version: 1,
  id: "pack_offline",
  name: "Offline synthetic pack",
  profile: "company",
  sources: [
    { id: "source_nvda_fy2024_10k", title: "Synthetic baseline one", publisher: "Example", sourceClass: "primary", sourceUrl: "https://example.com/base-one.html", format: "html", window: "baseline" },
    { id: "source_nvda_fy2025_q1_10q", title: "Synthetic baseline two", publisher: "Example", sourceClass: "primary", sourceUrl: "https://example.com/base-two.html", format: "html", window: "baseline" },
    { id: "source_nvda_fy2025_q2_10q", title: "Synthetic update", publisher: "Example", sourceClass: "primary", sourceUrl: "https://example.com/update.html", format: "html", window: "update" }
  ]
});
const profile = ExtractionProfileSchema.parse({
  kind: "financial-research-extraction-profile",
  version: 1,
  id: "profile_offline",
  name: "Offline profile",
  maxExcerptChars: 200,
  rules: [
    { id: "rule_demand", artifactKind: "text_block", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_nvda_fy2024_10k", "source_nvda_fy2025_q1_10q", "source_nvda_fy2025_q2_10q"], entityAliases: ["NVIDIA"], sections: ["Outlook"], keywords: ["demand"], predicate: "demand_signal", riskTier: "high", maxExcerptChars: 120 },
    { id: "rule_supply", artifactKind: "text_block", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_nvda_fy2024_10k", "source_nvda_fy2025_q1_10q", "source_nvda_fy2025_q2_10q"], entityAliases: ["NVIDIA"], sections: ["Risk Factors"], keywords: ["supply"], predicate: "supply_signal", riskTier: "high", maxExcerptChars: 120 }
  ]
});
const html = `<html><body><h1>Outlook</h1><p>NVIDIA demand remains visible in the outlook.</p><p>NVIDIA demand remains broad across customers.</p><h2>Risk Factors</h2><p>NVIDIA supply capacity is monitored.</p><p>NVIDIA supply lead time is monitored.</p></body></html>`;

const fetcher = async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } });

async function bootstrapOffline(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dogfood-run-"));
  await bootstrapProject({ projectRoot: root, templateRoot, now: "2026-08-31T00:00:00Z" });
  return root;
}

async function approveDogfoodBaseline(root: string, now: string): Promise<void> {
  const candidate = BaselineCandidateSchema.parse(JSON.parse(await readFile(join(root, ".research", "baseline-candidates", "candidate_project_nvda.json"), "utf8")));
  const claimStore = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  const claimApprovals = await Promise.all(Object.keys(candidate.claimVersions).sort().map(async (claimId) => {
    const claim = (await claimStore.read(claimId)).object;
    return {
      claimId,
      expectedVersion: candidate.claimVersions[claimId]!,
      expectedClaimHash: candidate.contentBindings.claims[claimId]!,
      expectedEvidenceStrength: claim.evidenceStrength
    };
  }));
  await approveInitialBaseline({
    projectRoot: root,
    candidateId: candidate.id,
    request: {
      kind: "initial_baseline_approval_request",
      projectId: candidate.projectId,
      candidateId: candidate.id,
      expectedCandidateHash: candidate.candidateHash,
      claimApprovals,
      reviewer: "offline_fixture_reviewer",
      reason: "Activate the complete synthetic initial hypothesis set."
    },
    now
  });
}

describe("offline dogfood orchestration", { timeout: 30_000 }, () => {
  it("runs baseline through download/import/parse/candidates and stops for review", async () => {
    const root = await bootstrapOffline();
    try {
      const result = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T00:00:00Z" });
      expect(result.status).toBe("pending_review");
      expect(result.nextRequiredAction).toMatch(/review/i);
      expect(result.candidateCount).toBe(8);
      expect(result.factCount).toBe(0);
      expect(result.summaryText).not.toContain(html);
      await expect(access(join(root, "source-pack.lock.json"))).resolves.toBeUndefined();
      expect((await readDogfoodCheckpoint(root, "baseline"))?.projectId).toBe("project_nvda");
      expect((await readDogfoodCheckpoint(root, "baseline"))?.version).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("routes HTML with inline XBRL through both parsers for baseline and update windows", async () => {
    const root = await bootstrapOffline();
    const inlineHtml = `<html><body><h1>Outlook</h1><p>NVIDIA demand remains visible.</p><xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context><xbrli:unit id="u"><xbrli:measure>USD</xbrli:measure></xbrli:unit><ix:nonFraction name="us-gaap:Revenue" contextRef="c" unitRef="u">123</ix:nonFraction></body></html>`;
    const scopedPack = SourcePackSchema.parse({ ...pack, sources: pack.sources.map((source) => ({ ...source, sourceUrl: source.sourceUrl.replace("example.com", "offline.example") })) });
    const scopedProfile = ExtractionProfileSchema.parse({ kind: "financial-research-extraction-profile", version: 1, id: "profile_inline", name: "Inline profile", rules: [{ id: "rule_revenue", artifactKind: "xbrl_fact", entityIds: ["entity_nvidia"], sourceDocumentIds: scopedPack.sources.map((source) => source.id), concepts: ["us-gaap:Revenue"], expectedUnits: ["USD"], allowedContextScopes: ["consolidated"], periodPolicy: "required", predicate: "revenue", riskTier: "high" }] });
    try {
      const fetcher = async () => new Response(inlineHtml, { status: 200, headers: { "content-type": "text/html" } });
      const baseline = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: scopedPack, profile: scopedProfile, fetcher, now: "2026-08-31T00:00:00Z" });
      expect(baseline.candidateCount).toBe(2);
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "source_nvda_fy2024_10k", parserVersion: "html-v1" })).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "text_block" })]));
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "source_nvda_fy2024_10k", parserVersion: "xbrl-v2" })).toEqual([expect.objectContaining({ kind: "xbrl_fact", concept: "us-gaap:Revenue" })]);
      const update = await runDogfood({ projectRoot: root, window: "update", sourcePack: scopedPack, profile: scopedProfile, fetcher, now: "2026-08-31T01:00:00Z" });
      expect(update.status).toBe("update_pending_review");
      expect(update.candidateCount).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes failed metadata only after an unsupported source is diagnosed", async () => {
    const root = await bootstrapOffline();
    const unsupported = SourcePackSchema.parse({ ...pack, sources: [{ ...pack.sources[0]!, sourceUrl: "https://offline.example/unsupported.txt", format: "text", expectedPeriod: "FY2025" }] });
    try {
      const result = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: unsupported, profile, fetcher, now: "2026-08-31T00:00:00Z" });
      expect(result.status).toBe("failure");
      const metadata = JSON.parse(await readFile(join(root, "extracted", "documents", "source_nvda_fy2024_10k", "metadata.json"), "utf8"));
      expect(metadata).toMatchObject({ parseStatus: "failed", effectivePeriod: "FY2025" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails closed on checkpoint tampering and parser identity drift", async () => {
    const root = await bootstrapOffline();
    try {
      await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T00:00:00Z" });
      const checkpointPath = join(root, ".research", "dogfood", "baseline.checkpoint.json");
      const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
      checkpoint.candidateCount += 1;
      await writeFile(checkpointPath, `${JSON.stringify(checkpoint)}\n`);
      await expect(readDogfoodCheckpoint(root, "baseline")).rejects.toThrow(/integrity|hash/i);
      await writeFile(checkpointPath, `${JSON.stringify({ ...checkpoint, candidateCount: checkpoint.candidateCount - 1 })}\n`);
      const stale = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T00:00:00Z", parserVersions: { html: "html-v2", xbrl: "xbrl-v1", pdf: "pdf-v1" } as never });
      expect(stale.status).toBe("failure");
      expect(JSON.stringify(stale.diagnostics)).toMatch(/identity|checkpoint/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("builds but does not activate a baseline after eight reviewed Facts, then prepares update only after review", async () => {
    const root = await bootstrapOffline();
    try {
      const first = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T00:00:00Z" });
      const store = new CandidateStore({ root, projectId: "project_nvda" });
      for (const item of await store.list("pending_review")) {
        const reviewed = await store.review(item.id, { action: "accept", reviewer: "offline_user", reason: "Synthetic fixture review.", expectedVersion: item.version, expectedHash: store.hash(item), reviewedAt: "2026-08-31T01:00:00Z" });
        await store.promote(item.id, { sourceDocument: JSON.parse(await readFile(join(root, "extracted", "documents", item.provenance[0]!.sourceDocumentId, "metadata.json"), "utf8")), expectedSubjectEntityId: reviewed.object.subjectEntityId! });
      }
      const baseline = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T02:00:00Z" });
      expect(first.status, JSON.stringify(first)).toBe("pending_review");
      expect(baseline.status).toBe("baseline_awaiting_user_promotion");
      expect(baseline.acceptedBaselineId).toBeUndefined();
      await expect(access(join(root, ".research", "baseline-candidates", "candidate_project_nvda.json"))).resolves.toBeUndefined();
      await approveDogfoodBaseline(root, "2026-08-31T03:00:00Z");
      const updateFirst = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, now: "2026-08-31T04:00:00Z" });
      expect(updateFirst.status).toBe("update_pending_review");
      const updateCandidates = await store.list("pending_review");
      for (const item of updateCandidates) {
        const reviewed = await store.review(item.id, { action: "accept", reviewer: "offline_user", reason: "Synthetic update review.", expectedVersion: item.version, expectedHash: store.hash(item), reviewedAt: "2026-08-31T05:00:00Z" });
        await store.promote(item.id, { sourceDocument: JSON.parse(await readFile(join(root, "extracted", "documents", item.provenance[0]!.sourceDocumentId, "metadata.json"), "utf8")), expectedSubjectEntityId: reviewed.object.subjectEntityId! });
      }
      const updateReady = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, now: "2026-08-31T06:00:00Z" });
      expect(updateReady.status).toBe("delta_ready");
      expect(updateReady.deltaCount).toBeGreaterThan(0);
      expect(updateReady.summaryText).not.toContain(html);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000); // Full Windows runs share parser/SQLite I/O; standalone execution is ~1.5s, so this is not a deadlock mask.

  it("counts only promoted Facts from the selected window, not unrelated project Facts", async () => {
    const root = await bootstrapOffline();
    const narrowProfile = ExtractionProfileSchema.parse({ kind: "financial-research-extraction-profile", version: 1, id: "profile_narrow", name: "Narrow profile", rules: [{ id: "rule_demand", artifactKind: "text_block", entityIds: ["entity_nvidia"], sourceDocumentIds: ["source_nvda_fy2024_10k"], entityAliases: ["NVIDIA"], sections: ["Outlook"], keywords: ["demand"], predicate: "demand_signal", riskTier: "high", maxExcerptChars: 120 }] });
    try {
      await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile: narrowProfile, fetcher, now: "2026-08-31T00:00:00Z" });
      const store = new CandidateStore({ root, projectId: "project_nvda" });
      for (const item of await store.list("pending_review")) {
        const reviewed = await store.review(item.id, { action: "accept", reviewer: "offline_user", reason: "Reviewed.", expectedVersion: item.version, expectedHash: store.hash(item) });
        await store.promote(item.id, { sourceDocument: JSON.parse(await readFile(join(root, "extracted", "documents", item.provenance[0]!.sourceDocumentId, "metadata.json"), "utf8")), expectedSubjectEntityId: reviewed.object.subjectEntityId! });
      }
      await mkdir(join(root, "extracted", "documents", "unrelated"), { recursive: true });
      const unrelatedFacts = Array.from({ length: 8 }, (_, index) => JSON.stringify({ id: `fact_unrelated_${index}`, subjectEntityId: "entity_nvidia", predicate: "unrelated", value: "1", sourceDocumentId: "unrelated", sourceLocator: "synthetic", extractionStatus: "reviewed" })).join("\n");
      await writeFile(join(root, "extracted", "documents", "unrelated", "facts.jsonl"), `${unrelatedFacts}\n`);
      const result = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile: narrowProfile, fetcher, now: "2026-08-31T01:00:00Z" });
      expect(result.factCount).toBe(2);
      expect(result.status).toBe("ready_for_baseline");
      await expect(access(join(root, ".research", "baseline-candidates", "candidate_project_nvda.json"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps repeated update runs stable without duplicating candidates, Facts, or change files", async () => {
    const root = await bootstrapOffline();
    try {
      const first = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T00:00:00Z" });
      const store = new CandidateStore({ root, projectId: "project_nvda" });
      for (const item of await store.list("pending_review")) {
        const reviewed = await store.review(item.id, { action: "accept", reviewer: "offline_user", reason: "Reviewed.", expectedVersion: item.version, expectedHash: store.hash(item) });
        await store.promote(item.id, { sourceDocument: JSON.parse(await readFile(join(root, "extracted", "documents", item.provenance[0]!.sourceDocumentId, "metadata.json"), "utf8")), expectedSubjectEntityId: reviewed.object.subjectEntityId! });
      }
      await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-08-31T01:00:00Z" });
      await approveDogfoodBaseline(root, "2026-08-31T02:00:00Z");
      const pending = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, now: "2026-08-31T03:00:00Z" });
      expect(pending.status).toBe("update_pending_review");
      for (const item of await store.list("pending_review")) {
        const reviewed = await store.review(item.id, { action: "accept", reviewer: "offline_user", reason: "Reviewed update.", expectedVersion: item.version, expectedHash: store.hash(item) });
        await store.promote(item.id, { sourceDocument: JSON.parse(await readFile(join(root, "extracted", "documents", item.provenance[0]!.sourceDocumentId, "metadata.json"), "utf8")), expectedSubjectEntityId: reviewed.object.subjectEntityId! });
      }
      const ready = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, now: "2026-08-31T04:00:00Z" });
      const changeFiles = await readdir(join(root, "changes", "inbox")).catch(() => []);
      const repeated = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, now: "2026-08-31T05:00:00Z" });
      expect(repeated).toMatchObject({ status: "delta_ready", candidateCount: ready.candidateCount, factCount: ready.factCount, deltaCount: ready.deltaCount, changeCount: ready.changeCount });
      expect(await readdir(join(root, "changes", "inbox")).catch(() => [])).toEqual(changeFiles);
      expect(first.candidateCount).toBe(8);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("blocks fatal PDF sources but continues ordinary HTML and partial low-coverage sources", async () => {
    const malformedRoot = await bootstrapOffline();
    const pdfPack = SourcePackSchema.parse({ ...pack, sources: [{ ...pack.sources[0]!, sourceUrl: "https://offline.example/malformed.pdf", format: "pdf" }] });
    try {
      const malformed = await runDogfood({ projectRoot: malformedRoot, window: "baseline", sourcePack: pdfPack, profile, fetcher: async () => new Response("not a pdf", { status: 200 }), now: "2026-08-31T00:00:00Z" });
      expect(malformed.status).toBe("failure");
      expect(JSON.stringify(malformed.diagnostics)).toContain("pdf_fatal");
      expect(JSON.parse(await readFile(join(malformedRoot, "extracted", "documents", "source_nvda_fy2024_10k", "metadata.json"), "utf8")).parseStatus).toBe("failed");
    } finally {
      await rm(malformedRoot, { recursive: true, force: true });
    }

    const restrictedRoot = await bootstrapOffline();
    try {
      const restricted = await runDogfood({
        projectRoot: restrictedRoot,
        window: "baseline",
        sourcePack: pdfPack,
        profile,
        fetcher: async () => new Response("synthetic pdf bytes", { status: 200 }),
        pdfLoader: () => ({ promise: Promise.resolve({ numPages: 1, getPermissions: async () => new Set([PermissionFlag.PRINT]), getPage: async () => { throw new Error("must not read"); } }), destroy: async () => undefined }),
        now: "2026-08-31T00:00:00Z"
      });
      expect(restricted.status).toBe("failure");
      expect(JSON.stringify(restricted.diagnostics)).toContain("pdf_fatal");
    } finally {
      await rm(restrictedRoot, { recursive: true, force: true });
    }

    const partialRoot = await bootstrapOffline();
    const partialLoader = () => ({ promise: Promise.resolve({ numPages: 2, getPermissions: async () => null, getPage: async (page: number) => ({ getTextContent: async () => ({ items: page === 1 ? [{ str: "readable page" }] : [] }) }) }), destroy: async () => undefined });
    try {
      const partial = await runDogfood({ projectRoot: partialRoot, window: "baseline", sourcePack: pdfPack, profile, fetcher: async () => new Response("synthetic pdf bytes", { status: 200 }), pdfLoader: partialLoader, now: "2026-08-31T00:00:00Z" });
      expect(partial.status).not.toBe("failure");
      expect(JSON.stringify(partial.diagnostics)).toContain("other");
      expect(JSON.parse(await readFile(join(partialRoot, "extracted", "documents", "source_nvda_fy2024_10k", "metadata.json"), "utf8")).parseStatus).toBe("partial");
    } finally {
      await rm(partialRoot, { recursive: true, force: true });
    }

    const blankRoot = await bootstrapOffline();
    try {
      const blankBytes = await readFile(resolve("fixtures/parsing/sample-blank.pdf"));
      const blank = await runDogfood({ projectRoot: blankRoot, window: "baseline", sourcePack: pdfPack, profile, fetcher: async () => new Response(blankBytes, { status: 200 }), now: "2026-08-31T00:00:00Z" });
      expect(blank.status).toBe("failure");
      expect(JSON.stringify(blank.diagnostics)).toContain("pdf_fatal");
    } finally {
      await rm(blankRoot, { recursive: true, force: true });
    }
  });

  it("reads a legacy v1 checkpoint without using it as a new v2 write", async () => {
    const root = await bootstrapOffline();
    try {
      const legacy = {
        kind: "financial-research-dogfood-checkpoint",
        version: 1,
        projectId: "project_nvda",
        window: "baseline",
        sourcePackId: "legacy_pack",
        sourcePackHash: "a".repeat(64),
        profileId: "legacy_profile",
        profileHash: "b".repeat(64),
        parserVersions: { html: "html-v1", xbrl: "xbrl-v1", pdf: "pdf-v1" },
        sourceIds: ["source_legacy"],
        candidateIds: [],
        candidateCount: 0,
        factCount: 0,
        deltaCount: 0,
        changeCount: 0,
        inputHash: "c".repeat(64),
        outputHash: "d".repeat(64),
        stage: "pending_review",
        warnings: Array.from({ length: 317 }, () => "legacy warning"),
        diagnostics: Array.from({ length: 322 }, () => "legacy diagnostic"),
        nextRequiredAction: "legacy review"
      };
      const checkpoint = { ...legacy, checkpointHash: createHash("sha256").update(canonicalJson(legacy), "utf8").digest("hex") };
      await mkdir(join(root, ".research", "dogfood"), { recursive: true });
      await writeFile(join(root, ".research", "dogfood", "baseline.checkpoint.json"), JSON.stringify(checkpoint));
      const read = await readDogfoodCheckpoint(root, "baseline");
      expect(read).toMatchObject({ version: 1, candidateCount: 0, warnings: expect.any(Array), diagnostics: expect.any(Array) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
