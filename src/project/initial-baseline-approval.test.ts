import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import {
  ClaimSchema,
  FactSchema,
  InitialBaselineApprovalAuditSchema,
  InitialBaselineApprovalRequestSchema,
  RelationshipSchema,
  WatchpointSchema,
  type Claim,
  type BaselineCandidate,
  type InitialBaselineApprovalRequest
} from "../domain/schemas.js";
import {
  buildBaselineCandidate,
  hashBaselineCandidate,
  hashBaselineMarkdownObject,
  preflightInitialBaselineApproval
} from "./baseline-candidate.js";
import { initializeProject } from "./initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { parseManifest } from "./manifest.js";
import { approveInitialBaseline, compareApprovalClaimIds, type InitialBaselineApprovalStage } from "./initial-baseline-approval.js";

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

function expectedApprovalContentHash(journal: Record<string, unknown>): string {
  const {
    id: _id,
    status: _status,
    planHash: _planHash,
    audit: auditInput,
    auditFile: _auditFile,
    ...semanticPlan
  } = journal;
  const { id: _auditId, ...audit } = auditInput as Record<string, unknown>;
  return createHash("sha256").update(canonicalJson({ ...semanticPlan, audit }), "utf8").digest("hex");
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
      await expect(preflightInitialBaselineApproval({ projectRoot: project.root, candidateId: project.candidate.id, request: request({ expectedCandidateHash: "c".repeat(64) }, project.candidate) })).rejects.toThrow(/candidate.*hash|stale/i);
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
        await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T02:00:00Z" })).rejects.toThrow(/draft|accepted|unknown|unrecognized|stale|binding/i);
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

      await expect(approveInitialBaseline({ projectRoot: project.root, candidateId: project.candidate.id, request: project.request, now: "2026-09-01T03:00:00Z" })).rejects.toThrow(/unexpected|hash|recovery|state/i);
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
      })).rejects.toThrow(/multiple|journal|request hash/i);
      expect(parseManifest(await readFile(join(first.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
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

  it("uses ordinal code-unit Claim ordering for case-sensitive identifiers", () => {
    expect(["claim_i", "claim_I"].sort(compareApprovalClaimIds)).toEqual(["claim_I", "claim_i"]);
  });
});
