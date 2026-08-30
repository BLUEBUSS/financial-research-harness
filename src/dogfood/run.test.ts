import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CandidateStore } from "../candidates/candidate-store.js";
import { ExtractionProfileSchema } from "../candidates/extraction-profile.js";
import { SourcePackSchema } from "../ingestion/source-pack.js";
import { BaselineSchema } from "../domain/schemas.js";
import { promoteBaselineCandidate } from "../project/baseline-candidate.js";
import { bootstrapProject } from "./bootstrap.js";
import { runDogfood, readDogfoodCheckpoint } from "./run.js";

const templateRoot = resolve("fixtures/nvda/real");
const sourceHashSeed = "7".repeat(64);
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

describe("offline dogfood orchestration", () => {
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
      await promoteBaselineCandidate({ projectRoot: root, candidateId: "candidate_project_nvda", now: "2026-08-31T03:00:00Z" });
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
  });
});
