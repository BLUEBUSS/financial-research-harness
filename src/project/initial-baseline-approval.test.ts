import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import {
  ClaimSchema,
  FactCandidateSchema,
  FactSchema,
  InitialBaselineApprovalAuditSchema,
  InitialBaselineApprovalRequestSchema,
  RelationshipSchema,
  SourceDocumentSchema,
  UpdateProposalSchema,
  WatchpointSchema,
  type Claim,
  type BaselineCandidate,
  type InitialBaselineApprovalRequest
} from "../domain/schemas.js";
import {
  buildBaselineCandidate,
  hashBaselineCandidate,
  hashBaselineMarkdownObject,
  preflightInitialBaselineApproval,
  promoteBaselineCandidate
} from "./baseline-candidate.js";
import { initializeProject } from "./initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import { ProposalStore } from "../proposal/proposal-store.js";
import { parseManifest } from "./manifest.js";
import { approveInitialBaseline, compareApprovalClaimIds, type InitialBaselineApprovalStage } from "./initial-baseline-approval.js";
import { PersistedProjectStateError, ProjectStateRecoveryRequiredError, withProjectStateMutex } from "../storage/project-state-coordinator.js";
import { StaleStateError } from "../domain/errors.js";
import { ProjectPathIntegrityError } from "../storage/project-path.js";

const claims: Claim[] = [
  {
    id: "claim_demand",
    title: "Demand",
    statement: "Demand remains durable.",
    horizon: "3 years",
    status: "draft",
    evidenceStrength: "insufficient",
    userConviction: "medium",
    convictionReason: "Initial working hypothesis.",
    evidenceLinks: [],
    counterEvidence: ["Customer budgets may slow."],
    risks: [],
    catalysts: [],
    invalidationConditions: [],
    openQuestions: [],
    challengeStatus: "recommended",
    version: 1,
    updatedAt: "2026-09-01T00:00:00Z"
  },
  {
    id: "claim_supply",
    title: "Supply",
    statement: "Supply conversion remains constrained.",
    status: "draft",
    evidenceStrength: "insufficient",
    evidenceLinks: [],
    risks: [],
    catalysts: [],
    invalidationConditions: [],
    openQuestions: [],
    version: 2,
    updatedAt: "2026-09-01T00:00:00Z"
  }
];

const claimSnapshots = claims.map((claim) => ({ object: claim, body: `# ${claim.title}\n` }));
const claimHashes = Object.fromEntries(claimSnapshots.map((snapshot) => [
  snapshot.object.id,
  hashBaselineMarkdownObject(snapshot)
]));

const candidateSnapshot = {
  id: "candidate_acme",
  projectId: "project_acme",
  status: "candidate" as const,
  builtAt: "2026-09-01T01:00:00Z",
  claimVersions: { claim_demand: 1, claim_supply: 2 },
  factIds: ["fact_1", "fact_2"],
  relationshipIds: ["relationship_customer"],
  watchpointIds: ["watchpoint_demand"],
  contentBindings: {
    claims: claimHashes,
    facts: { fact_1: "1".repeat(64), fact_2: "2".repeat(64) },
    relationships: { relationship_customer: "3".repeat(64) },
    watchpoints: { watchpoint_demand: "4".repeat(64) }
  },
  candidatePath: ".research/baseline-candidates/candidate_acme.json"
};

const candidate: BaselineCandidate = {
  ...candidateSnapshot,
  candidateHash: hashBaselineCandidate(candidateSnapshot)
};

const request = (
  overrides: Partial<InitialBaselineApprovalRequest> = {},
  target: BaselineCandidate = candidate
): InitialBaselineApprovalRequest => ({
  kind: "initial_baseline_approval_request",
  projectId: target.projectId,
  candidateId: target.id,
  expectedCandidateHash: target.candidateHash,
  claimApprovals: [
    {
      claimId: "claim_demand",
      expectedVersion: 1,
      expectedClaimHash: target.contentBindings.claims.claim_demand,
      expectedEvidenceStrength: "insufficient"
    },
    {
      claimId: "claim_supply",
      expectedVersion: 2,
      expectedClaimHash: target.contentBindings.claims.claim_supply,
      expectedEvidenceStrength: "insufficient"
    }
  ],
  reviewer: "project_owner",
  reason: "Activate the complete initial hypothesis set after explicit review.",
  ...overrides
});

async function createPreflightProject() {
  const root = await mkdtemp(join(tmpdir(), "research-initial-preflight-"));
  await initializeProject({ root, id: "project_acme", name: "Acme Research", primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } }, now: "2026-09-01T00:00:00Z" });
  const store = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  for (const snapshot of claimSnapshots) await store.write(snapshot.object, snapshot.body);
  const built = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-09-01T01:00:00Z" });
  return { root, store, candidate: built, request: request({}, built) };
}

async function createApprovalProject() {
  const project = await createPreflightProject();
  const fact = FactSchema.parse({
    id: "fact_revenue",
    subjectEntityId: "entity_acme",
    predicate: "revenue",
    value: "SOURCE_BODY_SENTINEL_MUST_NOT_ENTER_APPROVAL_RECORDS",
    unit: "USD",
    period: "FY2026",
    sourceDocumentId: "source_primary",
    sourceLocator: "xbrl:Revenue:context_1:1",
    extractionStatus: "reviewed"
  });
  await mkdir(join(project.root, "extracted", "documents", "source_primary"), { recursive: true });
  await writeFile(join(project.root, "extracted", "documents", "source_primary", "facts.jsonl"), `${JSON.stringify(fact)}\n`, "utf8");
  const relationshipStore = new MarkdownObjectStore({ root: project.root, directory: "research/relationships", schema: RelationshipSchema });
  await relationshipStore.write({
    id: "relationship_customer",
    fromEntityId: "entity_acme",
    toEntityId: "entity_customer",
    type: "customer",
    status: "primary_verified",
    evidenceLinks: []
  }, "# Customer relationship\n");
  const watchpointStore = new MarkdownObjectStore({ root: project.root, directory: "research/watchpoints", schema: WatchpointSchema });
  await watchpointStore.write({
    id: "watchpoint_demand",
    title: "Demand",
    description: "Monitor demand.",
    relatedClaimIds: ["claim_demand"],
    kind: "monitor",
    match: { entityIds: ["entity_acme"] },
    status: "active"
  }, "# Demand watchpoint\n");
  const built = await buildBaselineCandidate({ projectRoot: project.root, candidateId: "candidate_approval", now: "2026-09-01T01:30:00Z" });
  return { ...project, candidate: built, request: request({}, built) };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function linkDirectory(target: string, path: string): Promise<void> {
  await symlink(target, path, process.platform === "win32" ? "junction" : "dir");
}

async function recursiveEntries(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    result.push(entry.name);
    if (entry.isDirectory()) result.push(...(await recursiveEntries(join(root, entry.name))).map((name) => `${entry.name}/${name}`));
  }
  return result.sort();
}

function expectedApprovalContentHash(journal: Record<string, unknown>): string {
  const {
    id: _id,
    status: _status,
    planHash: _planHash,
    commitReceipt: _commitReceipt,
    audit: auditInput,
    auditFile: _auditFile,
    ...semanticPlan
  } = journal;
  const { id: _auditId, ...audit } = auditInput as Record<string, unknown>;
  return createHash("sha256").update(canonicalJson({ ...semanticPlan, audit }), "utf8").digest("hex");
}

function expectedCommitReceiptHash(receipt: Record<string, unknown>): string {
  const { receiptHash: _receiptHash, ...snapshot } = receipt;
  return createHash("sha256").update(canonicalJson(snapshot), "utf8").digest("hex");
}

async function prepareInterruptedApproval(project: Awaited<ReturnType<typeof createApprovalProject>>, now: string) {
  let journalPath = "";
  await expect(approveInitialBaseline({
    projectRoot: project.root,
    candidateId: project.candidate.id,
    request: project.request,
    now,
    onStage: async (stage, context) => {
      journalPath = context.journalPath;
      if (stage === "journal_prepared") throw new Error("stop after prepared journal");
    }
  })).rejects.toThrow("stop after prepared journal");
  return { journalPath, journal: JSON.parse(await readFile(journalPath, "utf8")) };
}

async function writeJournalPlanFile(root: string, plan: { path: string; content: string }): Promise<void> {
  const path = join(root, plan.path);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, plan.content, "utf8");
}

async function activateJournalClaims(
  project: Awaited<ReturnType<typeof createApprovalProject>>,
  journal: { claims: Array<{ after: { object: Claim; body: string } }> }
): Promise<void> {
  for (const entry of journal.claims) await project.store.write(entry.after.object, entry.after.body);
}

async function setupConcurrentFactPromotion(project: Awaited<ReturnType<typeof createApprovalProject>>) {
  const sourceHash = "e".repeat(64);
  const source = SourceDocumentSchema.parse({
    id: "source_concurrent",
    title: "Concurrent synthetic source",
    sourceClass: "primary",
    publisher: "Example",
    observedAt: "2026-09-01T00:00:00Z",
    originalPath: "sources/concurrent.html",
    contentHash: sourceHash,
    parseStatus: "parsed"
  });
  const candidate = FactCandidateSchema.parse({
    kind: "fact_candidate",
    id: "candidate_concurrent_fact",
    version: 1,
    candidateType: "structured",
    riskTier: "high",
    status: "pending_review",
    subjectEntityId: "entity_acme",
    predicate: "concurrent_metric",
    value: "2",
    unit: "USD",
    period: "FY2026",
    sourceClass: "primary",
    sourceArtifactIds: ["artifact_concurrent"],
    provenance: [{ artifactId: "artifact_concurrent", sourceDocumentId: source.id, sourceHash, sourceClass: "primary", locator: { sourceHash, concept: "ex:Metric", contextId: "ctx", occurrence: 1 }, parserName: "inline-xbrl", parserVersion: "xbrl-v2" }],
    ruleId: "rule_concurrent",
    inputHash: sourceHash,
    profileId: "profile_concurrent",
    profileHash: "1".repeat(64),
    ruleHash: "2".repeat(64)
  });
  const store = new CandidateStore({ root: project.root, projectId: "project_acme" });
  await store.create(candidate);
  await store.review(candidate.id, { action: "accept", reviewer: "project_owner", reason: "Concurrent promotion test.", expectedVersion: candidate.version, expectedHash: store.hash(candidate) });
  return { store, source, candidate };
}

describe("initial baseline approval contracts", () => {
  it("accepts the exact full Claim set bound to candidate, versions, hashes, and preserved evidence strength", async () => {
    const project = await createPreflightProject();
    try {
      const validated = await preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request });

      expect(validated.request.claimApprovals.map((approval) => approval.claimId).sort()).toEqual(["claim_demand", "claim_supply"]);
      expect(validated.request.claimApprovals.every((approval) => approval.expectedEvidenceStrength === "insufficient")).toBe(true);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects duplicate and partial Claim approvals", async () => {
    const duplicate = request({
      claimApprovals: [request().claimApprovals[0], request().claimApprovals[0]]
    });
    const project = await createPreflightProject();
    const partial = request({ claimApprovals: [project.request.claimApprovals[0]] }, project.candidate);

    expect(() => InitialBaselineApprovalRequestSchema.parse(duplicate)).toThrow(/duplicate|claim/i);
    try {
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: partial })).rejects.toThrow(/complete|claim|partial/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects stale candidate identity, versions, and hashes", async () => {
    const project = await createPreflightProject();
    try {
      const staleCandidate = await preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({ expectedCandidateHash: "c".repeat(64) }, project.candidate) }).catch((error: unknown) => error);
      expect(staleCandidate).toBeInstanceOf(StaleStateError);
      expect(staleCandidate).toMatchObject({ code: "STALE_STATE", pointer: `.research/baseline-candidates/${project.candidate.id}.json` });
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({ candidateId: "candidate_other" }, project.candidate) })).rejects.toThrow(/candidate/i);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({
        claimApprovals: project.request.claimApprovals.map((approval) => approval.claimId === "claim_demand"
        ? { ...approval, expectedVersion: 2 }
        : approval)
      }, project.candidate) })).rejects.toThrow(/version|stale/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects forged Claim hashes, stale content bindings, and evidence-strength changes", async () => {
    const project = await createPreflightProject();
    const forgedHash = request({
      claimApprovals: project.request.claimApprovals.map((approval) => approval.claimId === "claim_demand"
        ? { ...approval, expectedClaimHash: "f".repeat(64) }
        : approval)
    }, project.candidate);
    const forgedStrength = request({
      claimApprovals: project.request.claimApprovals.map((approval) => approval.claimId === "claim_supply"
        ? { ...approval, expectedEvidenceStrength: "weak" }
        : approval)
    }, project.candidate);

    try {
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: forgedHash })).rejects.toThrow(/claim.*hash|stale/i);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: forgedStrength })).rejects.toThrow(/evidence.*strength|stale/i);
      await project.store.write({ ...claims[0], statement: "Demand content changed without a version increment." }, claimSnapshots[0].body);
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request })).rejects.toThrow(/binding|hash|stale/i);
      await project.store.write(claims[0], claimSnapshots[0].body);
      await project.store.write(claims[1], "# Supply body changed\n");
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request })).rejects.toThrow(/binding|hash|stale/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects unsafe IDs, missing reviewer or reason, invalid hashes, and unknown fields", () => {
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), candidateId: "../candidate" })).toThrow();
    for (const reserved of ["CON", "aux.md", "NUL.json", "COM9.txt", "lpt1.audit"]) {
      expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), candidateId: reserved })).toThrow(/identifier|reserved|device/i);
      expect(() => InitialBaselineApprovalRequestSchema.parse({
        ...request(),
        claimApprovals: [{ ...request().claimApprovals[0], claimId: reserved }, request().claimApprovals[1]]
      })).toThrow(/identifier|reserved|device/i);
    }
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), reviewer: "" })).toThrow();
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), reason: "" })).toThrow();
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), expectedCandidateHash: "bad" })).toThrow();
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), unexpected: true })).toThrow();
  });

  it("bounds initial approval identifiers, review text, and Claim count", () => {
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), projectId: `p${"x".repeat(128)}` })).toThrow(/128|project/i);
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), candidateId: `c${"x".repeat(128)}` })).toThrow(/128|candidate/i);
    expect(() => InitialBaselineApprovalRequestSchema.parse({
      ...request(),
      claimApprovals: [{ ...request().claimApprovals[0], claimId: `c${"x".repeat(128)}` }]
    })).toThrow(/128|claim/i);
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), reviewer: "r".repeat(129) })).toThrow(/128|reviewer/i);
    expect(() => InitialBaselineApprovalRequestSchema.parse({ ...request(), reason: "r".repeat(2001) })).toThrow(/2000|reason/i);
    expect(() => InitialBaselineApprovalRequestSchema.parse({
      ...request(),
      claimApprovals: Array.from({ length: 101 }, (_, index) => ({
        claimId: `claim_${index}`,
        expectedVersion: 1,
        expectedClaimHash: index.toString(16).padStart(64, "0"),
        expectedEvidenceStrength: "insufficient"
      }))
    })).toThrow(/100|claim/i);
  });

  it("requires an auditable version increment while preserving evidence strength", () => {
    const audit = {
      kind: "initial_baseline_approval_audit" as const,
      id: "approval_candidate_acme",
      projectId: "project_acme",
      candidateId: "candidate_acme",
      candidateHash: candidate.candidateHash,
      claimTransitions: [
        {
          claimId: "claim_demand",
          beforeVersion: 1,
          afterVersion: 2,
          beforeStatus: "draft" as const,
          afterStatus: "active" as const,
          beforeHash: "a".repeat(64),
          afterHash: "c".repeat(64),
          beforeEvidenceStrength: "insufficient" as const,
          afterEvidenceStrength: "insufficient" as const
        },
        {
          claimId: "claim_supply",
          beforeVersion: 2,
          afterVersion: 3,
          beforeStatus: "draft" as const,
          afterStatus: "active" as const,
          beforeHash: "b".repeat(64),
          afterHash: "d".repeat(64),
          beforeEvidenceStrength: "insufficient" as const,
          afterEvidenceStrength: "insufficient" as const
        }
      ],
      reviewer: "project_owner",
      reason: "Explicitly activate the reviewed initial Claim set.",
      approvedAt: "2026-09-01T02:00:00Z"
    };

    expect(InitialBaselineApprovalAuditSchema.parse(audit)).toEqual(audit);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], afterVersion: 1 }]
    })).toThrow(/version|increment/i);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], afterEvidenceStrength: "weak" }]
    })).toThrow(/evidence|strength|preserve/i);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], beforeStatus: "active" }]
    })).toThrow(/draft|active|status|transition/i);
    expect(() => InitialBaselineApprovalAuditSchema.parse({
      ...audit,
      claimTransitions: [{ ...audit.claimTransitions[0], afterHash: audit.claimTransitions[0].beforeHash }]
    })).toThrow(/hash|change|different/i);
  });

  it("does not permit an approval-time timestamp to alter the expected candidate hash", () => {
    const base = hashBaselineCandidate(candidateSnapshot);
    expect(() => hashBaselineCandidate({ ...candidateSnapshot, approvedAt: "2026-09-01T02:00:00Z" })).toThrow(/unrecognized|unknown|strict/i);
    expect(hashBaselineCandidate(candidate)).toBe(base);
  });
});

describe("recoverable initial baseline approval", () => {
  for (const pointer of [
    "research/claims",
    ".research/initial-baseline-approvals",
    ".research/baselines",
    "research/baselines"
  ]) {
    it(`rejects a static junction at ${pointer} without writing outside the project`, async () => {
      const project = await createApprovalProject();
      const outside = await mkdtemp(join(tmpdir(), "initial-approval-junction-outside-"));
      try {
        const target = join(project.root, ...pointer.split("/"));
        if (await pathExists(target)) await rename(target, `${target}.original`);
        await mkdir(dirname(target), { recursive: true });
        await linkDirectory(outside, target);
        const failure = await approveInitialBaseline({
          projectRoot: project.root,
          candidateId: project.candidate.id,
          request: project.request,
          now: "2026-09-01T02:00:00Z"
        }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(ProjectPathIntegrityError);
        expect(await recursiveEntries(outside)).toEqual([]);
      } finally {
        await rm(project.root, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
      }
    });
  }

  it("activates the exact draft Claim set once and commits a post-activation accepted Baseline", async () => {
    const project = await createApprovalProject();
    try {
      const before = await Promise.all(claims.map((claim) => project.store.read(claim.id)));
      const result = await approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z"
      });

      const after = await Promise.all(claims.map((claim) => project.store.read(claim.id)));
      for (let index = 0; index < before.length; index += 1) {
        expect(after[index].object).toEqual({
          ...before[index].object,
          status: "active",
          version: before[index].object.version + 1,
          userConfirmedAt: "2026-09-01T02:00:00Z",
          updatedAt: "2026-09-01T02:00:00Z"
        });
        expect(after[index].body).toBe(before[index].body);
      }
      expect(result.audit).toMatchObject({
        id: result.approvalId,
        candidateHash: project.candidate.candidateHash,
        reviewer: "project_owner",
        reason: project.request.reason,
        approvedAt: "2026-09-01T02:00:00Z"
      });
      expect(result.audit.claimTransitions).toHaveLength(2);
      expect(result.audit.claimTransitions.every((transition) => transition.beforeStatus === "draft" && transition.afterStatus === "active")).toBe(true);
      expect(result.audit.claimTransitions.every((transition) => transition.afterVersion === transition.beforeVersion + 1)).toBe(true);
      expect(result.audit.claimTransitions.every((transition) => transition.beforeHash !== transition.afterHash)).toBe(true);
      expect(result.audit.claimTransitions.every((transition) => transition.beforeEvidenceStrength === transition.afterEvidenceStrength)).toBe(true);

      const accepted = await new BaselineStore({ root: project.root }).read(project.candidate.id);
      expect(accepted.object).toEqual(result.baseline);
      expect(accepted.object.claimVersions).toEqual({ claim_demand: 2, claim_supply: 3 });
      expect(accepted.object.factIds).toEqual(["fact_revenue"]);
      expect(accepted.object.relationshipIds).toEqual(["relationship_customer"]);
      expect(accepted.object.watchpointIds).toEqual(["watchpoint_demand"]);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(project.candidate.id);
      const journalText = await readFile(result.journalPath, "utf8");
      const auditText = await readFile(result.auditPath, "utf8");
      expect(JSON.parse(journalText)).toMatchObject({ status: "committed" });
      expect(InitialBaselineApprovalAuditSchema.parse(JSON.parse(auditText))).toEqual(result.audit);
      expect(`${journalText}\n${auditText}`).not.toMatch(/SOURCE_BODY_SENTINEL|User-Agent|FRH_SEC_USER_AGENT/i);
      expect(await readFile(join(project.root, "research", "baselines", `${project.candidate.id}.md`), "utf8")).not.toMatch(/Demand remains durable|User-Agent|source body/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("fails closed for non-draft Claims, an existing accepted Baseline, and unknown persisted fields", async () => {
    const cases: Array<{
      mutate: (project: Awaited<ReturnType<typeof createApprovalProject>>) => Promise<void>;
      expectedPointer?: string;
    }> = [
      { mutate: async (project) => {
        const snapshot = await project.store.read("claim_demand");
        await project.store.write({ ...snapshot.object, status: "active" }, snapshot.body);
      } },
      { mutate: async (project) => {
        const path = join(project.root, "research-project.yaml");
        await writeFile(path, `${await readFile(path, "utf8")}acceptedBaselineId: baseline_existing\n`, "utf8");
      }, expectedPointer: "baseline_existing" },
      { mutate: async (project) => {
        const path = project.store.pathFor("claim_demand");
        const content = await readFile(path, "utf8");
        await writeFile(path, content.replace("status: draft", "unknownPersistedField: forbidden\nstatus: draft"), "utf8");
      } }
    ];

    for (const testCase of cases) {
      const project = await createApprovalProject();
      try {
        await testCase.mutate(project);
        await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" })).rejects.toThrow(/draft|accepted|unknown|unrecognized|stale|binding|persisted state/i);
        expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(testCase.expectedPointer);
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    }
  });

  it("rejects stale Fact, Relationship, Watchpoint, project, and candidate state before writing a journal", async () => {
    const mutations: Array<(project: Awaited<ReturnType<typeof createApprovalProject>>) => Promise<InitialBaselineApprovalRequest>> = [
      async (project) => {
        const path = join(project.root, "extracted", "documents", "source_primary", "facts.jsonl");
        const fact = JSON.parse((await readFile(path, "utf8")).trim());
        await writeFile(path, `${JSON.stringify({ ...fact, value: "101" })}\n`, "utf8");
        return project.request;
      },
      async (project) => {
        const store = new MarkdownObjectStore({ root: project.root, directory: "research/relationships", schema: RelationshipSchema });
        const current = await store.read("relationship_customer");
        await store.write({ ...current.object, status: "disputed" }, current.body);
        return project.request;
      },
      async (project) => {
        const store = new MarkdownObjectStore({ root: project.root, directory: "research/watchpoints", schema: WatchpointSchema });
        const current = await store.read("watchpoint_demand");
        await store.write({ ...current.object, description: "Changed." }, current.body);
        return project.request;
      },
      async (project) => ({ ...project.request, projectId: "project_other" }),
      async (project) => ({ ...project.request, expectedCandidateHash: "a".repeat(64) })
    ];

    for (const mutate of mutations) {
      const project = await createApprovalProject();
      try {
        const mutatedRequest = await mutate(project);
        await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: mutatedRequest, now: "2026-09-01T02:00:00Z" })).rejects.toThrow(/stale|project|candidate|content|snapshot|binding/i);
        expect(await pathExists(join(project.root, ".research", "initial-baseline-approvals"))).toBe(false);
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    }
  });

  for (const stage of ["journal_prepared", "first_claim_replaced", "baseline_written", "manifest_committed"] as const satisfies readonly InitialBaselineApprovalStage[]) {
    it(`recovers deterministically after interruption at ${stage} without double activation`, async () => {
      const project = await createApprovalProject();
      let interrupted = false;
      let firstJournalPath = "";
      try {
        await expect(approveInitialBaseline({
          projectRoot: project.root,
          candidateId: project.candidate.id,
          request: project.request,
          now: "2026-09-01T02:00:00Z",
          onStage: async (observed, context) => {
            firstJournalPath = context.journalPath;
            if (!interrupted && observed === stage) {
              interrupted = true;
              throw new Error(`simulated interruption after ${stage}`);
            }
          }
        })).rejects.toThrow(`simulated interruption after ${stage}`);

        const manifestAfterFailure = parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8"));
        if (stage !== "manifest_committed") expect(manifestAfterFailure.acceptedBaselineId).toBeUndefined();
        const recovered = await approveInitialBaseline({
          projectRoot: project.root,
          candidateId: project.candidate.id,
          request: project.request,
          now: "2026-09-01T05:00:00Z"
        });
        expect(recovered.journalPath).toBe(firstJournalPath);
        expect(recovered.audit.approvedAt).toBe("2026-09-01T02:00:00Z");
        expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(project.candidate.id);
        expect((await project.store.read("claim_demand")).object.version).toBe(2);
        expect((await project.store.read("claim_supply")).object.version).toBe(3);
        expect(JSON.parse(await readFile(recovered.journalPath, "utf8"))).toMatchObject({ status: "committed" });
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    });
  }

  it("fails closed when recovery encounters a Claim state outside journal before/after hashes", async () => {
    const project = await createApprovalProject();
    try {
      let resultJournalPath = "";
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage, context) => {
          resultJournalPath = context.journalPath;
          if (stage === "first_claim_replaced") throw new Error("simulated interruption");
        }
      })).rejects.toThrow("simulated interruption");
      const supply = await project.store.read("claim_supply");
      await project.store.write({ ...supply.object, statement: "Unexpected recovery mutation." }, supply.body);

      const recovery = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" }).catch((error: unknown) => error);
      expect(recovery).toBeInstanceOf(ProjectStateRecoveryRequiredError);
      expect(recovery).toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect(JSON.parse(await readFile(resultJournalPath, "utf8"))).toMatchObject({ status: "prepared" });
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("freshly compares each Claim before replacement instead of overwriting a hook mutation", async () => {
    const project = await createApprovalProject();
    try {
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage) => {
          if (stage !== "first_claim_replaced") return;
          const supply = await project.store.read("claim_supply");
          await project.store.write({ ...supply.object, statement: "Mutated after cached preflight." }, supply.body);
        }
      })).rejects.toThrow(/unexpected|hash|recovery|state/i);
      expect((await project.store.read("claim_supply")).object.statement).toBe("Mutated after cached preflight.");
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("freshly validates the complete durable state immediately before manifest commit", async () => {
    const project = await createApprovalProject();
    try {
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage) => {
          if (stage !== "before_manifest_commit") return;
          const demand = await project.store.read("claim_demand");
          await project.store.write({ ...demand.object, statement: "Mutated after Claim activation." }, demand.body);
        }
      })).rejects.toThrow(/unexpected|hash|recovery|state/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects a prepared journal whose status alone is flipped to committed before the manifest pointer", async () => {
    const project = await createApprovalProject();
    let journalPath = "";
    try {
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage, context) => {
          journalPath = context.journalPath;
          if (stage === "before_manifest_commit") throw new Error("stop before manifest commit");
        }
      })).rejects.toThrow("stop before manifest commit");
      const forged = JSON.parse(await readFile(journalPath, "utf8"));
      expect(forged).toMatchObject({ status: "prepared" });
      forged.status = "committed";
      await writeFile(journalPath, `${JSON.stringify(forged, null, 2)}\n`, "utf8");

      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" })).rejects.toThrow(/receipt|committed|journal|persisted state/i);
      forged.commitReceipt = { kind: "initial_baseline_approval_commit_receipt", version: 1, status: "committed" };
      await writeFile(journalPath, `${JSON.stringify(forged, null, 2)}\n`, "utf8");
      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:30:00Z" })).rejects.toThrow(/receipt|committed|journal|persisted state/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("creates a valid commit receipt when recovering after manifest commit but before journal commit", async () => {
    const project = await createApprovalProject();
    let journalPath = "";
    try {
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage, context) => {
          journalPath = context.journalPath;
          if (stage === "manifest_committed") throw new Error("stop after manifest commit");
        }
      })).rejects.toThrow("stop after manifest commit");
      const prepared = JSON.parse(await readFile(journalPath, "utf8"));
      expect(prepared.status).toBe("prepared");
      expect(Object.prototype.hasOwnProperty.call(prepared, "commitReceipt")).toBe(false);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(project.candidate.id);

      const recovered = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" });
      const committed = JSON.parse(await readFile(recovered.journalPath, "utf8"));
      expect(committed.status).toBe("committed");
      expect(committed.commitReceipt).toMatchObject({
        status: "committed",
        planHash: committed.planHash,
        requestHash: committed.requestHash,
        candidateId: committed.candidate.id,
        candidateHash: committed.candidate.hash,
        manifestAfterHash: committed.manifest.afterHash,
        baselineObjectHash: committed.baseline.objectFile.hash,
        baselineSummaryHash: committed.baseline.summaryFile.hash,
        auditHash: committed.auditFile.hash
      });
      expect(committed.commitReceipt.receiptHash).toBe(expectedCommitReceiptHash(committed.commitReceipt));
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("blocks ordinary baseline-bound writers while a manifest-before approval recovery is pending", async () => {
    const project = await createApprovalProject();
    try {
      await prepareInterruptedApproval(project, "2026-09-01T02:00:00Z");
      await expect(buildBaselineCandidate({ projectRoot: project.root, candidateId: "candidate_must_not_write", now: "2026-09-01T03:00:00Z" })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect(await pathExists(join(project.root, ".research", "baseline-candidates", "candidate_must_not_write.json"))).toBe(false);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("fails closed when a committed journal has an unknown top-level field", async () => {
    const project = await createApprovalProject();
    try {
      const approval = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });
      const journal = JSON.parse(await readFile(approval.journalPath, "utf8"));
      journal.unexpected = true;
      await writeFile(approval.journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");

      await expect(buildBaselineCandidate({ projectRoot: project.root, candidateId: "candidate_unknown_journal", now: "2026-09-01T03:00:00Z" })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect(await pathExists(join(project.root, ".research", "baseline-candidates", "candidate_unknown_journal.json"))).toBe(false);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  for (const target of ["audit.reason", "claim.after", "manifest.afterContent"] as const) {
    it(`blocks ordinary writers when committed journal deep field ${target} is tampered`, async () => {
      const project = await createApprovalProject();
      try {
        const approval = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });
        const journal = JSON.parse(await readFile(approval.journalPath, "utf8"));
        if (target === "audit.reason") journal.audit.reason = "tampered deep audit reason";
        if (target === "claim.after") journal.claims[0].after.object.statement = "tampered deep Claim after";
        if (target === "manifest.afterContent") journal.manifest.afterContent += "tampered: true\n";
        await writeFile(approval.journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");

        const candidateId = `candidate_blocked_${target.replaceAll(".", "_")}`;
        await expect(buildBaselineCandidate({ projectRoot: project.root, candidateId, now: "2026-09-01T03:00:00Z" })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
        expect(await pathExists(join(project.root, ".research", "baseline-candidates", `${candidateId}.json`))).toBe(false);
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    });
  }

  it("does not let the named approval recovery path bypass prepared journal integrity", async () => {
    const project = await createApprovalProject();
    try {
      const prepared = await prepareInterruptedApproval(project, "2026-09-01T02:00:00Z");
      prepared.journal.claims[0].after.object.statement = "tampered prepared Claim";
      await writeFile(prepared.journalPath, `${JSON.stringify(prepared.journal, null, 2)}\n`, "utf8");

      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" })).rejects.toThrow(/integrity|journal|hash|recovery/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("blocks all baseline-bound writers after pointer commit until approval recovery creates the receipt", async () => {
    const project = await createApprovalProject();
    const promotionFixture = await setupConcurrentFactPromotion(project);
    const proposals = new ProposalStore({ root: project.root, projectId: "project_acme" });
    const before = (await project.store.read("claim_demand")).object;
    const pendingProposal = UpdateProposalSchema.parse({
      id: "proposal_during_recovery",
      changeId: "change_recovery",
      targetObjectType: "claim",
      targetObjectId: before.id,
      before,
      after: { ...before, statement: "Must not apply before recovery." },
      rationale: "Recovery guard test.",
      evidenceLinks: [],
      status: "pending"
    });
    let journalPath = "";
    try {
      await proposals.create(pendingProposal);
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage, context) => {
          journalPath = context.journalPath;
          if (stage === "manifest_committed") throw new Error("leave prepared journal after pointer");
        }
      })).rejects.toThrow("leave prepared journal after pointer");
      expect(JSON.parse(await readFile(journalPath, "utf8"))).toMatchObject({ status: "prepared" });
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(project.candidate.id);

      const sourceInput = { sourceDocument: promotionFixture.source, expectedSubjectEntityId: "entity_acme" };
      await expect(promotionFixture.store.promote(promotionFixture.candidate.id, sourceInput)).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      await expect(proposals.review(pendingProposal.id, "accept", { reviewedAt: "2026-09-01T02:10:00Z" })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      await expect(buildBaselineCandidate({ projectRoot: project.root, candidateId: "candidate_during_recovery", now: "2026-09-01T02:20:00Z" })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      await expect(promoteBaselineCandidate({ projectRoot: project.root, candidateId: project.candidate.id, now: "2026-09-01T02:30:00Z" })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect((await promotionFixture.store.read(promotionFixture.candidate.id)).promotedFactId).toBeUndefined();
      expect((await proposals.read(pendingProposal.id)).object.status).toBe("pending");
      expect(await pathExists(join(project.root, ".research", "baseline-candidates", "candidate_during_recovery.json"))).toBe(false);

      await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" });
      expect(JSON.parse(await readFile(journalPath, "utf8"))).toMatchObject({ status: "committed", commitReceipt: { status: "committed" } });
      await expect(promotionFixture.store.promote(promotionFixture.candidate.id, sourceInput)).resolves.toMatchObject({ id: `fact_${promotionFixture.candidate.id}` });
      await expect(buildBaselineCandidate({ projectRoot: project.root, candidateId: "candidate_after_recovery", now: "2026-09-01T03:10:00Z" })).resolves.toMatchObject({ id: "candidate_after_recovery" });

      const active = (await project.store.read("claim_demand")).object;
      const afterRecoveryProposal = UpdateProposalSchema.parse({
        id: "proposal_after_recovery",
        changeId: "change_after_recovery",
        targetObjectType: "claim",
        targetObjectId: active.id,
        before: active,
        after: { ...active, statement: "Legitimate post-recovery update." },
        rationale: "Recovery completed.",
        evidenceLinks: [],
        status: "pending"
      });
      await proposals.create(afterRecoveryProposal);
      await expect(proposals.review(afterRecoveryProposal.id, "accept", { reviewedAt: "2026-09-01T03:20:00Z" })).resolves.toMatchObject({ object: { status: "accepted" } });
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects a tampered committed receipt", async () => {
    const project = await createApprovalProject();
    try {
      const result = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });
      const journal = JSON.parse(await readFile(result.journalPath, "utf8"));
      journal.commitReceipt.manifestAfterHash = "a".repeat(64);
      journal.commitReceipt.receiptHash = expectedCommitReceiptHash(journal.commitReceipt);
      await writeFile(result.journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");

      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" })).rejects.toThrow(/receipt|hash|journal|persisted state/i);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("fails closed on a tampered prepared journal", async () => {
    const project = await createApprovalProject();
    let journalPath = "";
    try {
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage, context) => {
          journalPath = context.journalPath;
          if (stage === "journal_prepared") throw new Error("simulated interruption");
        }
      })).rejects.toThrow("simulated interruption");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      journal.audit.reason = "tampered";
      await writeFile(journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");

      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" })).rejects.toThrow(/journal|hash|tamper/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("rejects an audit file plan that is not derived from the content-addressed audit semantics", async () => {
    const project = await createApprovalProject();
    try {
      const prepared = await prepareInterruptedApproval(project, "2026-09-01T02:00:00Z");
      prepared.journal.auditFile.content = "{}\n";
      prepared.journal.auditFile.hash = createHash("sha256").update(prepared.journal.auditFile.content, "utf8").digest("hex");
      await writeFile(prepared.journalPath, `${JSON.stringify(prepared.journal, null, 2)}\n`, "utf8");

      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T03:00:00Z"
      })).rejects.toThrow(/audit|journal|derived|identity|content/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  for (const testCase of [
    { name: "Baseline object only", files: ["objectFile"] as const, shouldRecover: true },
    { name: "Baseline summary only", files: ["summaryFile"] as const, shouldRecover: false },
    { name: "complete Baseline without audit", files: ["objectFile", "summaryFile"] as const, shouldRecover: true },
    { name: "audit only", files: ["auditFile"] as const, shouldRecover: false }
  ]) {
    it(`${testCase.shouldRecover ? "recovers" : "rejects"} the ${testCase.name} partial state`, async () => {
      const project = await createApprovalProject();
      try {
        const prepared = await prepareInterruptedApproval(project, "2026-09-01T02:00:00Z");
        await activateJournalClaims(project, prepared.journal);
        for (const file of testCase.files) {
          const plan = file === "auditFile" ? prepared.journal.auditFile : prepared.journal.baseline[file];
          await writeJournalPlanFile(project.root, plan);
        }
        const operation = approveInitialBaseline({
          projectRoot: project.root,
          candidateId: project.candidate.id,
          request: project.request,
          now: "2026-09-01T03:00:00Z"
        });
        if (testCase.shouldRecover) {
          const recovered = await operation;
          expect(recovered.journalPath).toBe(prepared.journalPath);
          expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(project.candidate.id);
        } else {
          await expect(operation).rejects.toThrow(/unexpected|summary|audit|baseline|state/i);
          expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
        }
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    });
  }

  it("fails closed when strict request-hash discovery finds two valid journals", async () => {
    const first = await createApprovalProject();
    const second = await createApprovalProject();
    try {
      const firstPrepared = await prepareInterruptedApproval(first, "2026-09-01T02:00:00Z");
      const secondPrepared = await prepareInterruptedApproval(second, "2026-09-01T03:00:00Z");
      expect(secondPrepared.journal.id).not.toBe(firstPrepared.journal.id);
      const duplicatePath = join(dirname(firstPrepared.journalPath), `${secondPrepared.journal.id}.json`);
      await writeFile(duplicatePath, await readFile(secondPrepared.journalPath, "utf8"), "utf8");

      await expect(approveInitialBaseline({
        projectRoot: first.root,
        candidateId: first.candidate.id,
        request: first.request,
        now: "2026-09-01T04:00:00Z"
      })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED", path: ".research/initial-baseline-approvals/journals" });
      expect(parseManifest(await readFile(join(first.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
    }
  });

  it("removes only an owned atomic journal temp left before domain writes", async () => {
    const project = await createApprovalProject();
    const journals = join(project.root, ".research", "initial-baseline-approvals", "journals");
    const ownedTemp = join(journals, `initial_baseline_${"a".repeat(64)}.json.123e4567-e89b-42d3-a456-426614174000.tmp`);
    try {
      await mkdir(journals, { recursive: true });
      await writeFile(ownedTemp, "partial journal temp", "utf8");
      const result = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });

      expect(result.baseline.id).toBe(project.candidate.id);
      expect(await pathExists(ownedTemp)).toBe(false);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("does not generalize atomic temp cleanup to an unowned temp name", async () => {
    const project = await createApprovalProject();
    const journals = join(project.root, ".research", "initial-baseline-approvals", "journals");
    try {
      await mkdir(journals, { recursive: true });
      await writeFile(join(journals, "unrelated.tmp"), "must not be ignored", "utf8");
      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" })).rejects.toThrow(/unexpected|journal|entry/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("is idempotent for repeated and concurrent identical requests", async () => {
    const project = await createApprovalProject();
    try {
      const [left, right] = await Promise.all([
        approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" }),
        approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T04:00:00Z" })
      ]);
      const repeated = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T06:00:00Z" });

      expect(right).toEqual(left);
      expect(repeated).toEqual(left);
      const journal = JSON.parse(await readFile(left.journalPath, "utf8"));
      const contentHash = expectedApprovalContentHash(journal);
      expect(journal.planHash).toBe(contentHash);
      expect(left.approvalId).toBe(`initial_baseline_${contentHash}`);
      expect(["2026-09-01T02:00:00Z", "2026-09-01T04:00:00Z"]).toContain(left.audit.approvedAt);
      expect((await project.store.read("claim_demand")).object.version).toBe(2);
      expect((await project.store.read("claim_supply")).object.version).toBe(3);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("classifies missing committed records and unexpected prepared state as recovery-required", async () => {
    const committed = await createApprovalProject();
    try {
      const approval = await approveInitialBaseline({ projectRoot: committed.root, candidateId: committed.candidate.id, request: committed.request, now: "2026-09-01T02:00:00Z" });
      await rm(approval.auditPath);
      const failure = await approveInitialBaseline({ projectRoot: committed.root, candidateId: committed.candidate.id, request: committed.request, now: "2026-09-01T03:00:00Z" }).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect((failure as { path: string }).path).toMatch(/^\.research\/initial-baseline-approvals\/journals\//);
    } finally {
      await rm(committed.root, { recursive: true, force: true });
    }

    const prepared = await createApprovalProject();
    const injection = new Error("test injection must remain unwrapped");
    try {
      await expect(approveInitialBaseline({
        projectRoot: prepared.root,
        candidateId: prepared.candidate.id,
        request: prepared.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage) => {
          if (stage === "first_claim_replaced") throw injection;
        }
      })).rejects.toBe(injection);
      const supply = await prepared.store.read("claim_supply");
      await prepared.store.write({ ...supply.object, statement: "unexpected partial recovery state" }, supply.body);
      const failure = await approveInitialBaseline({ projectRoot: prepared.root, candidateId: prepared.candidate.id, request: prepared.request, now: "2026-09-01T03:00:00Z" }).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect((failure as { path: string }).path).toMatch(/^\.research\/initial-baseline-approvals\/journals\//);
    } finally {
      await rm(prepared.root, { recursive: true, force: true });
    }
  });

  it("enforces one prepared approval transaction before committed replay or new requests", async () => {
    const project = await createApprovalProject();
    const injection = new Error("leave one prepared journal");
    try {
      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T02:00:00Z",
        onStage: async (stage) => {
          if (stage === "journal_prepared") throw injection;
        }
      })).rejects.toBe(injection);
      const journalsRoot = join(project.root, ".research", "initial-baseline-approvals", "journals");
      expect(await readdir(journalsRoot)).toHaveLength(1);

      for (const changed of [
        { request: { ...project.request, reason: "different reason" }, candidateId: project.candidate.id },
        { request: { ...project.request, reviewer: "different_reviewer" }, candidateId: project.candidate.id },
        { request: { ...project.request, candidateId: "candidate_other" }, candidateId: "candidate_other" }
      ]) {
        await expect(approveInitialBaseline({
          projectRoot: project.root,
          candidateId: changed.candidateId,
          request: changed.request,
          now: "2026-09-01T03:00:00Z"
        })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
        expect(await readdir(journalsRoot)).toHaveLength(1);
        expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
      }

      await expect(approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: project.request,
        now: "2026-09-01T04:00:00Z"
      })).resolves.toMatchObject({ baseline: { id: project.candidate.id } });
      const laterFailure = await approveInitialBaseline({
        projectRoot: project.root,
        candidateId: project.candidate.id,
        request: { ...project.request, reason: "post-commit new request" },
        now: "2026-09-01T05:00:00Z"
      }).catch((error: unknown) => error);
      expect((laterFailure as { code?: string }).code).not.toBe("PROJECT_STATE_RECOVERY_REQUIRED");
      expect(await readdir(journalsRoot)).toHaveLength(1);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(project.candidate.id);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("prioritizes an unrelated prepared journal over a matching committed replay", async () => {
    const committed = await createApprovalProject();
    const prepared = await createApprovalProject();
    let preparedJournalPath = "";
    try {
      await approveInitialBaseline({ projectRoot: committed.root, candidateId: committed.candidate.id, request: committed.request, now: "2026-09-01T02:00:00Z" });
      await expect(approveInitialBaseline({
        projectRoot: prepared.root,
        candidateId: prepared.candidate.id,
        request: { ...prepared.request, reason: "unrelated prepared request" },
        now: "2026-09-01T03:00:00Z",
        onStage: async (stage, context) => {
          preparedJournalPath = context.journalPath;
          if (stage === "journal_prepared") throw new Error("leave unrelated prepared journal");
        }
      })).rejects.toThrow("leave unrelated prepared journal");
      const committedJournalRoot = join(committed.root, ".research", "initial-baseline-approvals", "journals");
      const copiedPath = join(committedJournalRoot, preparedJournalPath.split(/[\\/]/).at(-1)!);
      await writeFile(copiedPath, await readFile(preparedJournalPath, "utf8"), "utf8");

      await expect(approveInitialBaseline({
        projectRoot: committed.root,
        candidateId: committed.candidate.id,
        request: committed.request,
        now: "2026-09-01T04:00:00Z"
      })).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED" });
      expect(await readdir(committedJournalRoot)).toHaveLength(2);
    } finally {
      await rm(committed.root, { recursive: true, force: true });
      await rm(prepared.root, { recursive: true, force: true });
    }
  });

  it("uses ordinal code-unit Claim ordering for case-sensitive identifiers", () => {
    expect(["claim_i", "claim_I"].sort(compareApprovalClaimIds)).toEqual(["claim_I", "claim_i"]);
  });

  it("does not expose a generic prepared-transaction bypass on the ordinary project mutex", () => {
    expect(withProjectStateMutex.length).toBe(2);
    if (false) {
      // @ts-expect-error prepared approval recovery is available only through the named recovery coordinator
      void withProjectStateMutex("unused", async () => undefined, { allowPreparedInitialBaselineApproval: true });
    }
  });

  it("replays a committed approval from immutable records after later legitimate project evolution", async () => {
    const project = await createApprovalProject();
    try {
      const first = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });
      const demand = await project.store.read("claim_demand");
      await project.store.write({ ...demand.object, statement: "Legitimate later Claim update.", version: demand.object.version + 1, updatedAt: "2026-09-02T00:00:00Z" }, demand.body);
      const factsPath = join(project.root, "extracted", "documents", "source_primary", "facts.jsonl");
      await writeFile(factsPath, `${await readFile(factsPath, "utf8")}${JSON.stringify({ id: "fact_later", subjectEntityId: "entity_acme", predicate: "later_fact", value: "1", sourceDocumentId: "source_primary", sourceLocator: "later:1", extractionStatus: "reviewed" })}\n`, "utf8");
      const manifestPath = join(project.root, "research-project.yaml");
      await writeFile(manifestPath, (await readFile(manifestPath, "utf8")).replace(`acceptedBaselineId: ${project.candidate.id}`, "acceptedBaselineId: baseline_later"), "utf8");
      const evolvedClaim = await readFile(project.store.pathFor("claim_demand"), "utf8");
      const evolvedFacts = await readFile(factsPath, "utf8");
      const evolvedManifest = await readFile(manifestPath, "utf8");

      const replayed = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-03T00:00:00Z" });
      expect(replayed).toEqual(first);
      expect(await readFile(project.store.pathFor("claim_demand"), "utf8")).toBe(evolvedClaim);
      expect(await readFile(factsPath, "utf8")).toBe(evolvedFacts);
      expect(await readFile(manifestPath, "utf8")).toBe(evolvedManifest);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  for (const target of ["baseline", "audit"] as const) {
    it(`rejects committed replay when the immutable ${target} record is tampered`, async () => {
      const project = await createApprovalProject();
      try {
        const first = await approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });
        const path = target === "baseline"
          ? join(project.root, ".research", "baselines", `${project.candidate.id}.json`)
          : first.auditPath;
        await writeFile(path, `${await readFile(path, "utf8")}tampered`, "utf8");
        await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-03T00:00:00Z" })).rejects.toThrow(/unexpected|baseline|audit|immutable|state/i);
      } finally {
        await rm(project.root, { recursive: true, force: true });
      }
    });
  }

  it("maps persisted Claim parser failures to a safe coded error without source values", async () => {
    const project = await createApprovalProject();
    const secret = "SECRET_SENTINEL_MUST_NOT_LEAK";
    try {
      await writeFile(project.store.pathFor("claim_demand"), `---\nid: claim_demand\ntitle: [${secret}\n---\n${secret}\n`, "utf8");
      const failure = await preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(PersistedProjectStateError);
      expect(failure).toMatchObject({ code: "PROJECT_STATE_PARSE_FAILED", objectType: "Claim", path: "research/claims/claim_demand.md" });
      expect(String(failure)).not.toContain(secret);
      expect(JSON.stringify(failure)).not.toContain(secret);
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  });

  it("serializes Candidate Fact promotion before approval and rejects the now-stale approval snapshot", async () => {
    const project = await createApprovalProject();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    try {
      const promotionFixture = await setupConcurrentFactPromotion(project);
      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
      const holder = withProjectStateMutex(project.root, async () => {
        signalLocked();
        await held;
      });
      await locked;
      const promotion = promotionFixture.store.promote(promotionFixture.candidate.id, { sourceDocument: promotionFixture.source, expectedSubjectEntityId: "entity_acme" });
      const approval = approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" });
      expect(await Promise.race([Promise.allSettled([promotion, approval]).then(() => "settled"), delay(75).then(() => "blocked")])).toBe("blocked");

      release();
      await holder;
      await expect(promotion).resolves.toMatchObject({ id: `fact_${promotionFixture.candidate.id}` });
      await expect(approval).rejects.toThrow(/stale|snapshot|content|binding/i);
      expect(parseManifest(await readFile(join(project.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      release?.();
      await rm(project.root, { recursive: true, force: true });
    }
  });
});
