import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CandidateStore } from "../../src/candidates/candidate-store.js";
import { readExtractionProfile } from "../../src/candidates/extraction-profile.js";
import { BaselineCandidateSchema, ClaimSchema, ResearchChangeSchema, SourceDocumentSchema } from "../../src/domain/schemas.js";
import { SourcePackSchema } from "../../src/ingestion/source-pack.js";
import { assembleContext } from "../../src/context/assemble-context.js";
import { readParsedArtifacts } from "../../src/parsing/artifact-store.js";
import { parseMarkdownObject } from "../../src/storage/markdown-object.js";
import { MarkdownObjectStore } from "../../src/storage/object-store.js";
import { parseManifest } from "../../src/project/manifest.js";
import { approveInitialBaseline } from "../../src/project/initial-baseline-approval.js";
import { ProposalStore } from "../../src/proposal/proposal-store.js";
import { bootstrapProject } from "../../src/dogfood/bootstrap.js";
import { readDogfoodCheckpoint, runDogfood } from "../../src/dogfood/run.js";
import { buildFactCandidateQuality } from "../../src/evals/fact-candidate-quality.js";
import { atomicWriteText } from "../../src/storage/atomic-write.js";

const templateRoot = resolve("fixtures/nvda/real");
const sentinel = "DOGFOOD_RAW_SENTINEL_OUTSIDE_BOUNDED_EXCERPT";
const nvidiaHtml = `<html><body><h1>Outlook</h1><p>NVIDIA demand remains visible across customers.</p><p>NVIDIA demand remains broad across regions.</p><p>Internal source note ${sentinel}</p><h2>Risk Factors</h2><p>NVIDIA supply capacity is monitored.</p><p>NVIDIA supply lead time is monitored.</p><xbrli:context id="duration"><xbrli:period><xbrli:startDate>2025-01-01</xbrli:startDate><xbrli:endDate>2025-03-31</xbrli:endDate></xbrli:period></xbrli:context><xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit><ix:nonFraction name="us-gaap:Revenues" contextRef="duration" unitRef="usd">123</ix:nonFraction><ix:nonFraction name="us-gaap:GrossProfit" contextRef="duration" unitRef="usd">90</ix:nonFraction></body></html>`;
const microsoftHtml = `<html><body><h1>Outlook</h1><p>Microsoft AI cloud capital expenditures support infrastructure investment.</p></body></html>`;
const tsmcPdfBytes = Buffer.from("synthetic pdf bytes");

const pack = SourcePackSchema.parse({
  kind: "financial-research-source-pack", version: 1, id: "pack_nvda_e2e", name: "Offline five-source dogfood pack", profile: "company", sources: [
    { id: "source_nvda_fy2024_10k", title: "Synthetic NVIDIA FY2024", publisher: "NVIDIA Corporation", sourceClass: "primary", sourceUrl: "https://offline.example/nvda-fy2024.html", format: "html", window: "baseline", expectedPeriod: "FY2024" },
    { id: "source_nvda_fy2025_q1_10q", title: "Synthetic NVIDIA Q1", publisher: "NVIDIA Corporation", sourceClass: "primary", sourceUrl: "https://offline.example/nvda-q1.html", format: "html", window: "baseline", expectedPeriod: "2025-Q1" },
    { id: "source_nvda_fy2025_q2_10q", title: "Synthetic NVIDIA Q2", publisher: "NVIDIA Corporation", sourceClass: "primary", sourceUrl: "https://offline.example/nvda-q2.html", format: "html", window: "update", expectedPeriod: "2025-Q2" },
    { id: "source_microsoft_fy2024_annual", title: "Synthetic Microsoft annual", publisher: "Microsoft Corporation", sourceClass: "verified_external", sourceUrl: "https://offline.example/microsoft.html", format: "html", window: "update", expectedPeriod: "FY2024" },
    { id: "source_tsmc_q2_2024_transcript", title: "Synthetic TSMC transcript", publisher: "Taiwan Semiconductor Manufacturing Company", sourceClass: "primary", sourceUrl: "https://offline.example/tsmc.pdf", format: "pdf", documentKind: "transcript", window: "update", expectedPeriod: "2025-Q2" }
  ]
});

const fetcher = async (url: RequestInfo | URL) => new Response(String(url).includes("microsoft") ? microsoftHtml : String(url).includes("tsmc") ? tsmcPdfBytes : nvidiaHtml, { status: 200, headers: { "content-type": String(url).includes("tsmc") ? "application/pdf" : "text/html" } });
const pdfLoader = () => ({ promise: Promise.resolve({ numPages: 1, getPermissions: async () => null, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: "TSMC advanced packaging CoWoS capacity remains a constraint." }] }) }) }), destroy: async () => undefined });

async function setupProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "parser-first-dogfood-"));
  await bootstrapProject({ projectRoot: root, templateRoot, now: "2026-09-01T00:00:00Z" });
  return root;
}

async function promotePending(root: string, reviewer: string): Promise<void> {
  const store = new CandidateStore({ root, projectId: "project_nvda" });
  for (const [index, candidate] of (await store.list("pending_review")).entries()) {
    const action = index === 8 ? "modify" : index === 9 ? "reject" : index === 10 ? "defer" : "accept";
    const reviewed = await store.review(candidate.id, { action, reviewer, reason: `offline fixture decision ${action}`, expectedVersion: candidate.version, expectedHash: store.hash(candidate), ...(action === "modify" ? { replacement: { excerpt: `[reviewed] ${candidate.excerpt ?? candidate.value}`.slice(0, 600) } } : {}) });
    if (action !== "reject" && action !== "defer") await store.promote(candidate.id, { sourceDocument: SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", candidate.provenance[0]!.sourceDocumentId, "metadata.json"), "utf8"))), expectedSubjectEntityId: reviewed.object.subjectEntityId! });
  }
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

async function resolveCandidateLocator(root: string, candidate: import("../../src/domain/schemas.js").FactCandidate): Promise<boolean> {
  const provenance = candidate.provenance[0];
  if (!provenance) return false;
  try {
    const artifacts = await readParsedArtifacts({ projectRoot: root, sourceDocumentId: provenance.sourceDocumentId, parserVersion: provenance.parserVersion });
    const artifact = artifacts.find((item) => item.id === provenance.artifactId);
    return Boolean(artifact && artifact.sourceHash === provenance.sourceHash && artifact.sourceClass === provenance.sourceClass && artifact.parserName === provenance.parserName && artifact.parserVersion === provenance.parserVersion && JSON.stringify(artifact.locator) === JSON.stringify(provenance.locator));
  } catch {
    return false;
  }
}

async function completedParserSlots(root: string): Promise<string[]> {
  const slots: string[] = [];
  for (const source of pack.sources) {
      const parserVersions = source.format === "html" ? [["generic-html", "html-v1"], ["inline-xbrl", "xbrl-v2"]] : [["pdfjs", "pdf-v1"]];
    for (const [parserName, parserVersion] of parserVersions) {
      try {
        await readParsedArtifacts({ projectRoot: root, sourceDocumentId: source.id, parserVersion, parserName });
        slots.push(`${source.id}:${parserName}:${parserVersion}`);
      } catch {
        // An unreadable or missing manifest is not a completed parser slot.
      }
    }
  }
  return slots;
}

function expectedCandidate(candidate: import("../../src/domain/schemas.js").FactCandidate): { value?: string; unit?: string; period?: string; subjectEntityId?: string } | undefined {
  if (candidate.ruleId === "rule_nvda_revenue") return { value: "123", unit: "USD", period: "2025-01-01/2025-03-31", subjectEntityId: "entity_nvidia" };
  if (candidate.ruleId === "rule_nvda_gross_profit") return { value: "90", unit: "USD", period: "2025-01-01/2025-03-31", subjectEntityId: "entity_nvidia" };
  if (candidate.ruleId === "rule_microsoft_ai_capex") return { subjectEntityId: "entity_microsoft" };
  if (candidate.ruleId === "rule_tsmc_packaging") return { subjectEntityId: "entity_tsmc" };
  return undefined;
}

describe("parser-first offline dogfood", () => {
  it("replays five company-scoped sources through review, baseline, update, scanner, proposal, and fresh context", async () => {
    const root = await setupProject();
    const profile = await readExtractionProfile(join(templateRoot, "extraction-profile.yaml"));
    try {
      const baseline = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, pdfLoader, now: "2026-09-01T00:00:00Z" });
      expect(baseline.status).toBe("pending_review");
      expect(baseline.candidateCount).toBeGreaterThanOrEqual(8);
      expect(baseline.summaryText).not.toContain(sentinel);
      const baselineCandidates = await new CandidateStore({ root, projectId: "project_nvda" }).list("pending_review");
      expect(baselineCandidates.map((candidate) => candidate.ruleId)).toEqual(expect.arrayContaining(["rule_nvda_revenue", "rule_nvda_gross_profit"]));
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "source_nvda_fy2024_10k", parserVersion: "html-v1" })).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "text_block" })]));
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "source_nvda_fy2024_10k", parserVersion: "xbrl-v2" })).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "xbrl_fact", concept: "us-gaap:Revenues", contextScope: "consolidated", sourceHash: expect.any(String) })]));
      await promotePending(root, "offline_fixture_reviewer");
      const afterFacts = await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, pdfLoader, now: "2026-09-01T00:01:00Z" });
      expect(afterFacts.status).toBe("baseline_awaiting_user_promotion");
      expect(afterFacts.factCount).toBeGreaterThanOrEqual(8);
      expect(afterFacts.acceptedBaselineId).toBeUndefined();
      await approveDogfoodBaseline(root, "2026-09-01T00:02:00Z");
      expect(parseManifest(await readFile(join(root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe("candidate_project_nvda");

      const update = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, pdfLoader, now: "2026-09-01T00:03:00Z" });
      expect(update.status).toBe("update_pending_review");
      expect(update.candidateCount).toBeGreaterThanOrEqual(3);
      const updatePending = await new CandidateStore({ root, projectId: "project_nvda" }).list("pending_review");
      expect(updatePending).toEqual(expect.arrayContaining([
        expect.objectContaining({ ruleId: "rule_microsoft_ai_capex", subjectEntityId: "entity_microsoft" }),
        expect.objectContaining({ ruleId: "rule_tsmc_packaging", subjectEntityId: "entity_tsmc" })
      ]));
      await promotePending(root, "offline_fixture_reviewer");
      const updatedCandidates = new CandidateStore({ root, projectId: "project_nvda" });
      const reviewedStore = new CandidateStore({ root, projectId: "project_nvda" });
      const reviewEvents = (await Promise.all((await reviewedStore.list()).map((candidate) => reviewedStore.reviews(candidate.id)))).flat();
      const expectedSlots = pack.sources.flatMap((source) => source.format === "html" ? [`${source.id}:generic-html:html-v1`, `${source.id}:inline-xbrl:xbrl-v2`] : [`${source.id}:pdfjs:pdf-v1`]);
      const completedSlots = await completedParserSlots(root);
      const quality = buildFactCandidateQuality({ reviews: await Promise.all(reviewEvents.map(async (event) => ({ candidate: event.before, outcome: event.action === "accept" ? "accepted" : event.action === "modify" ? "modified" : event.action === "reject" ? "rejected" : "deferred", reason: event.reason, locatorResolved: await resolveCandidateLocator(root, event.after), expected: expectedCandidate(event.before) }))), parserCoverage: { expectedSlots, completedSlots }, explicitFailureCount: 0 });
      await mkdir(join(root, ".research", "evals"), { recursive: true });
      const qualityPath = join(root, ".research", "evals", "fact-candidate-quality.json");
      await atomicWriteText(qualityPath, `${JSON.stringify(quality, null, 2)}\n`);
      const persistedQuality = JSON.parse(await readFile(qualityPath, "utf8"));
      expect(persistedQuality.locatorResolution).toEqual({ numerator: 20, denominator: 20, ratio: 1 });
      expect(persistedQuality.parserCoverage).toEqual({ numerator: 9, denominator: 9, ratio: 1 });
      expect(persistedQuality.valueCorrectness.denominator).toBeGreaterThan(0);
      expect(persistedQuality.unitCorrectness.denominator).toBeGreaterThan(0);
      expect(persistedQuality.periodCorrectness.denominator).toBeGreaterThan(0);
      expect(persistedQuality.entityCorrectness.denominator).toBeGreaterThan(0);
      const updateFacts = (await updatedCandidates.list()).filter((candidate) => candidate.promotedFactId && candidate.provenance[0]?.sourceDocumentId === "source_nvda_fy2025_q2_10q");
      const updateFact = JSON.parse((await readFile(join(root, "extracted", "documents", "source_nvda_fy2025_q2_10q", "facts.jsonl"), "utf8")).split(/\r?\n/).find(Boolean)!);
      const claimStore = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
      const claim = (await claimStore.read("claim_demand")).object;
      await claimStore.write({ ...claim, evidenceLinks: ["evidence_update"] }, "# Demand\n");
      await writeFile(join(root, "research", "evidence-links.jsonl"), `${JSON.stringify({ id: "evidence_update", claimId: "claim_demand", factId: updateFact.id, sourceDocumentId: updateFact.sourceDocumentId, stance: "supports", sourceLocator: updateFact.sourceLocator, relevanceReason: "Synthetic update evidence.", freshness: "current" })}\n`);
      expect(updateFacts.length).toBeGreaterThan(0);
      const deltaReady = await runDogfood({ projectRoot: root, window: "update", sourcePack: pack, profile, fetcher, pdfLoader, now: "2026-09-01T00:04:00Z" });
      expect(deltaReady.status).toBe("delta_ready");
      expect(deltaReady.deltaCount).toBeGreaterThan(0);
      const changeFile = (await readdir(join(root, "changes", "inbox"))).find((name) => name.endsWith(".md"));
      expect(changeFile).toBeDefined();
      const change = parseMarkdownObject(await readFile(join(root, "changes", "inbox", changeFile!), "utf8"), ResearchChangeSchema).object;
      const currentClaim = (await claimStore.read("claim_demand")).object;
      const proposals = new ProposalStore({ root, projectId: "project_nvda" });
      await proposals.create({ id: "proposal_offline_e2e", changeId: change.id, targetObjectType: "claim", targetObjectId: currentClaim.id, before: currentClaim, after: { ...currentClaim, statement: "Demand remains supported but requires continued review." }, rationale: "Synthetic reviewed update evidence.", evidenceLinks: ["evidence_update"], status: "pending" });
      await proposals.review("proposal_offline_e2e", "accept", { reviewedAt: "2026-09-01T00:05:00Z" });
      expect(parseManifest(await readFile(join(root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe("baseline_proposal_offline_e2e");
      expect((await updatedCandidates.list()).every((candidate) => !JSON.stringify(candidate).includes(sentinel))).toBe(true);
      expect(await readFile(join(root, "candidates", "review.md"), "utf8")).not.toContain(sentinel);
      const context = await assembleContext({ projectRoot: root, question: "demand", maxCharacters: 2000 });
      expect(context.content).not.toContain(sentinel);
      expect(context.excluded.some((item) => item.pointer === "sources/")).toBe(true);
      expect(JSON.stringify(await readDogfoodCheckpoint(root, "update"))).not.toContain(sentinel);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("blocks a tampered checkpoint before the replay can advance", async () => {
    const root = await setupProject();
    const profile = await readExtractionProfile(join(templateRoot, "extraction-profile.yaml"));
    try {
      await runDogfood({ projectRoot: root, window: "baseline", sourcePack: pack, profile, fetcher, now: "2026-09-01T00:00:00Z" });
      const path = join(root, ".research", "dogfood", "baseline.checkpoint.json");
      const checkpoint = JSON.parse(await readFile(path, "utf8"));
      checkpoint.candidateCount += 100;
      await writeFile(path, JSON.stringify(checkpoint));
      await expect(readDogfoodCheckpoint(root, "baseline")).rejects.toThrow(/integrity|hash/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
