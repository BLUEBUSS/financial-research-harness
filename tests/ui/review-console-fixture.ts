import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonicalJson } from "../../src/change/assessment-hash.js";
import { CandidateStore } from "../../src/candidates/candidate-store.js";
import {
  ClaimSchema,
  EntitySchema,
  FactCandidateSchema,
  RelationshipSchema,
  SourceDocumentSchema,
  WatchpointSchema,
  type FactCandidate,
  type ParsedArtifact
} from "../../src/domain/schemas.js";
import { writeParsedArtifacts } from "../../src/parsing/artifact-store.js";
import { buildBaselineCandidate } from "../../src/project/baseline-candidate.js";
import { initializeProject } from "../../src/project/initialize.js";
import { MarkdownObjectStore } from "../../src/storage/object-store.js";
import { startLocalResearchApi, type LocalResearchApiHandle, type StartLocalResearchApiInput } from "../../src/local-api/server.js";

const SOURCE_HASH = "b".repeat(64);

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function candidate(input: {
  id: string;
  predicate: string;
  value: string;
  artifactId: string;
  concept: string;
  riskTier: "medium" | "high";
  period?: string;
}): FactCandidate {
  const locator = {
    sourceHash: SOURCE_HASH,
    concept: input.concept,
    contextId: "context_fy2026",
    occurrence: 1,
    contextScope: "consolidated" as const,
    dimensions: []
  };
  const draft = {
    kind: "fact_candidate" as const,
    id: input.id,
    version: 1,
    candidateType: "structured" as const,
    riskTier: input.riskTier,
    status: "pending_review" as const,
    subjectEntityId: "entity_atlas",
    predicate: input.predicate,
    value: input.value,
    unit: "iso4217:USD",
    period: input.period ?? "2026-01-01/2026-12-31",
    excerpt: `${input.predicate} was ${input.value} in the official filing.`,
    sourceClass: "primary" as const,
    sourceArtifactIds: [input.artifactId],
    provenance: [{
      artifactId: input.artifactId,
      sourceDocumentId: "source_atlas_10k",
      sourceHash: SOURCE_HASH,
      sourceClass: "primary" as const,
      locator,
      parserName: "inline-xbrl",
      parserVersion: "xbrl-v2"
    }],
    ruleId: `rule_${input.id}`,
    inputHash: hash({ input: input.id }),
    profileId: "profile_atlas",
    profileHash: hash({ profile: "atlas" }),
    ruleHash: hash({ rule: input.id })
  };
  return FactCandidateSchema.parse(draft);
}

export interface ReviewConsoleFixture {
  root: string;
  handle: LocalResearchApiHandle;
  pendingCandidate: FactCandidate;
  pendingCandidateHash: string;
  baselineCandidateId: string;
  close: () => Promise<void>;
}

export interface ReviewConsoleFixtureOptions {
  onRootCreated?: (root: string) => void;
  startServer?: (input: StartLocalResearchApiInput) => Promise<LocalResearchApiHandle>;
}

export async function createReviewConsoleFixture(options: ReviewConsoleFixtureOptions = {}): Promise<ReviewConsoleFixture> {
  const root = await mkdtemp(join(tmpdir(), "review-console-e2e-"));
  let handle: LocalResearchApiHandle | undefined;
  try {
  options.onRootCreated?.(root);
  await initializeProject({
    root,
    id: "project_atlas",
    name: "Atlas Systems Research",
    primaryEntity: { id: "entity_atlas", type: "company", name: "Atlas Systems", aliases: ["Atlas"], identifiers: { ticker: "ATLS" } },
    now: "2026-09-03T00:00:00Z"
  });

  const entities = new MarkdownObjectStore({ root, directory: "research/company", schema: EntitySchema });
  await entities.write({ id: "entity_atlas", type: "company", name: "Atlas Systems", aliases: ["Atlas"], identifiers: { ticker: "ATLS" } }, "# Atlas Systems\n");
  await entities.write({ id: "entity_customer", type: "company", name: "Northstar Cloud", aliases: [], identifiers: {} }, "# Northstar Cloud\n");

  const claims = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  for (const claim of [
    {
      id: "claim_demand",
      title: "Data center demand remains durable",
      statement: "Infrastructure investment may continue to support demand.",
      invalidationConditions: ["Customer infrastructure investment contracts."],
      openQuestions: ["How durable is customer spending?"]
    },
    {
      id: "claim_supply",
      title: "Supply conversion remains constrained",
      statement: "Packaging capacity may determine how demand converts to revenue.",
      invalidationConditions: ["Supply constraints cease to affect shipments."],
      openQuestions: ["How quickly can packaging capacity expand?"]
    }
  ]) {
    await claims.write(ClaimSchema.parse({
      ...claim,
      status: "draft",
      evidenceStrength: "insufficient",
      evidenceLinks: [],
      risks: [],
      catalysts: [],
      version: 1,
      updatedAt: "2026-09-03T00:00:00Z"
    }), `# ${claim.title}\n`);
  }

  const source = SourceDocumentSchema.parse({
    id: "source_atlas_10k",
    title: "Atlas Systems Form 10-K",
    sourceClass: "primary",
    publisher: "Atlas Systems",
    sourceUrl: "https://example.invalid/atlas-10k",
    publishedAt: "2026-08-30T00:00:00Z",
    observedAt: "2026-09-03T00:10:00Z",
    effectivePeriod: "FY2026",
    originalPath: "sources/official/atlas-10k.html",
    extractedPath: "extracted/documents/source_atlas_10k/metadata.json",
    contentHash: SOURCE_HASH,
    parseStatus: "parsed"
  });
  await mkdir(join(root, "sources", "official"), { recursive: true });
  await mkdir(join(root, "extracted", "documents", source.id), { recursive: true });
  await writeFile(join(root, source.originalPath), "Synthetic company-generic filing fixture.", "utf8");
  await writeFile(join(root, source.extractedPath!), `${JSON.stringify(source)}\n`, "utf8");

  const promotedCandidate = candidate({
    id: "candidate_gross_profit",
    predicate: "Gross profit",
    value: "44000000000",
    artifactId: "artifact_gross_profit",
    concept: "us-gaap:GrossProfit",
    riskTier: "medium"
  });
  const pendingCandidate = candidate({
    id: "candidate_revenue",
    predicate: "Revenue",
    value: "60000000000",
    artifactId: "artifact_revenue",
    concept: "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
    riskTier: "high",
    period: "2024-01-29/2024-04-28"
  });
  const store = new CandidateStore({ root, projectId: "project_atlas" });
  await store.create(promotedCandidate);
  await store.create(pendingCandidate);

  const artifacts: ParsedArtifact[] = [promotedCandidate, pendingCandidate].map((item) => {
    const provenance = item.provenance[0]!;
    if (!("concept" in provenance.locator)) throw new Error("E2E_FIXTURE_LOCATOR_INVALID");
    const locator = provenance.locator as Extract<ParsedArtifact, { kind: "xbrl_fact" }>["locator"];
    const [start, end] = item.period!.split("/", 2);
    if (!start || !end) throw new Error("E2E_FIXTURE_PERIOD_INVALID");
    return {
      kind: "xbrl_fact",
      id: provenance.artifactId,
      sourceDocumentId: source.id,
      sourceHash: SOURCE_HASH,
      sourceClass: "primary",
      concept: locator.concept,
      normalizedValue: item.value,
      contextId: locator.contextId,
      contextScope: locator.contextScope,
      dimensions: [],
      unit: item.unit!,
      period: { kind: "start_end", start, end },
      locator,
      parserName: "inline-xbrl",
      parserVersion: "xbrl-v2",
      warnings: []
    };
  });
  await writeParsedArtifacts({
    projectRoot: root,
    sourceDocumentId: source.id,
    parserName: "inline-xbrl",
    parserVersion: "xbrl-v2",
    inputHash: SOURCE_HASH,
    artifacts,
    warnings: [],
    coverage: { facts: artifacts.length }
  });

  const reviewed = await store.review(promotedCandidate.id, {
    action: "accept",
    reviewer: "fixture_reviewer",
    reason: "Official filing locator verified.",
    expectedVersion: promotedCandidate.version,
    expectedHash: store.hash(promotedCandidate),
    reviewedAt: "2026-09-03T01:00:00Z"
  });
  await store.promote(promotedCandidate.id, {
    sourceDocument: source,
    expectedSubjectEntityId: "entity_atlas",
    expectedVersion: reviewed.object.version,
    expectedHash: store.hash(reviewed.object)
  });

  await new MarkdownObjectStore({ root, directory: "research/relationships", schema: RelationshipSchema }).write({
    id: "relationship_customer",
    fromEntityId: "entity_atlas",
    toEntityId: "entity_customer",
    type: "customer",
    status: "primary_verified",
    evidenceLinks: []
  }, "# Customer relationship\n");
  await new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema }).write({
    id: "watchpoint_demand",
    title: "Demand watchpoint",
    description: "Monitor infrastructure demand.",
    relatedClaimIds: ["claim_demand"],
    kind: "monitor",
    match: { entityIds: ["entity_atlas"], predicates: ["Revenue"] },
    status: "active"
  }, "# Demand watchpoint\n");

  const baseline = await buildBaselineCandidate({
    projectRoot: root,
    candidateId: "candidate_project_atlas",
    now: "2026-09-03T02:00:00Z"
  });
  handle = await (options.startServer ?? startLocalResearchApi)({
    projectRoot: root,
    uiDirectory: resolve("apps/finance-ui/dist"),
    port: 0
  });
  const startedHandle = handle;
  return {
    root,
    handle: startedHandle,
    pendingCandidate,
    pendingCandidateHash: store.hash(pendingCandidate),
    baselineCandidateId: baseline.id,
    close: async () => {
      try {
        await startedHandle.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  };
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
