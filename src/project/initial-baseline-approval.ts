import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import {
  BaselineCandidateSchema,
  BaselineSchema,
  ClaimSchema,
  InitialBaselineApprovalAuditSchema,
  InitialBaselineApprovalRequestSchema,
  PortableFileIdentifierSchema,
  SafeRelativePathSchema,
  type Baseline,
  type BaselineCandidate,
  type Claim,
  type InitialBaselineApprovalAudit,
  type InitialBaselineApprovalRequest
} from "../domain/schemas.js";
import { atomicWriteText } from "../storage/atomic-write.js";
import { parseMarkdownObject, serializeMarkdownObject } from "../storage/markdown-object.js";
import {
  isOwnedInitialBaselineApprovalJournalTempName,
  parsePersistedProjectState,
  withProjectStateMutex
} from "../storage/project-state-coordinator.js";
import { ProjectManifestSchema } from "./manifest.js";
import {
  hashBaselineCandidate,
  hashBaselineMarkdownObject,
  preflightInitialBaselineApproval,
  readCurrentProjectSnapshot
} from "./baseline-candidate.js";

export type InitialBaselineApprovalStage =
  | "journal_prepared"
  | "first_claim_replaced"
  | "baseline_written"
  | "before_manifest_commit"
  | "manifest_committed";

export function compareApprovalClaimIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export interface InitialBaselineApprovalResult {
  approvalId: string;
  audit: InitialBaselineApprovalAudit;
  baseline: Baseline;
  manifestPath: string;
  journalPath: string;
  auditPath: string;
}

const sha256Hash = z.string().regex(/^[0-9a-f]{64}$/i);
const StrictClaimSchema = ClaimSchema.strict();
const StrictBaselineSchema = BaselineSchema.strict();
const StrictManifestSchema = ProjectManifestSchema.strict();
const ClaimSnapshotSchema = z.object({
  object: StrictClaimSchema,
  body: z.string()
}).strict();

const ClaimJournalEntrySchema = z.object({
  claimId: PortableFileIdentifierSchema,
  path: SafeRelativePathSchema,
  before: ClaimSnapshotSchema,
  after: ClaimSnapshotSchema,
  beforeHash: sha256Hash,
  afterHash: sha256Hash
}).strict();

const StoredFilePlanSchema = z.object({
  path: SafeRelativePathSchema,
  content: z.string(),
  hash: sha256Hash
}).strict();
type StoredFilePlan = z.infer<typeof StoredFilePlanSchema>;

const ManifestPlanSchema = z.object({
  path: SafeRelativePathSchema,
  beforeContent: z.string(),
  beforeHash: sha256Hash,
  afterContent: z.string(),
  afterHash: sha256Hash
}).strict();

const CommitReceiptSnapshotSchema = z.object({
  kind: z.literal("initial_baseline_approval_commit_receipt"),
  version: z.literal(1),
  status: z.literal("committed"),
  planHash: sha256Hash,
  requestHash: sha256Hash,
  candidateId: PortableFileIdentifierSchema,
  candidateHash: sha256Hash,
  manifestAfterHash: sha256Hash,
  baselineObjectHash: sha256Hash,
  baselineSummaryHash: sha256Hash,
  auditHash: sha256Hash
}).strict();

const CommitReceiptSchema = CommitReceiptSnapshotSchema.safeExtend({
  receiptHash: sha256Hash
}).strict();

const journalCommonShape = {
  kind: z.literal("initial_baseline_approval_journal"),
  version: z.literal(1),
  id: PortableFileIdentifierSchema,
  requestHash: sha256Hash,
  planHash: sha256Hash,
  request: InitialBaselineApprovalRequestSchema,
  candidate: z.object({
    id: PortableFileIdentifierSchema,
    path: SafeRelativePathSchema,
    hash: sha256Hash
  }).strict(),
  claims: z.array(ClaimJournalEntrySchema).min(1),
  baseline: z.object({
    object: StrictBaselineSchema,
    objectFile: StoredFilePlanSchema,
    summaryFile: StoredFilePlanSchema
  }).strict(),
  manifest: ManifestPlanSchema,
  audit: InitialBaselineApprovalAuditSchema,
  auditFile: StoredFilePlanSchema
};

const PreparedInitialBaselineApprovalJournalSchema = z.object({
  ...journalCommonShape,
  status: z.literal("prepared")
}).strict();

const CommittedInitialBaselineApprovalJournalSchema = z.object({
  ...journalCommonShape,
  status: z.literal("committed"),
  commitReceipt: CommitReceiptSchema
}).strict();

const InitialBaselineApprovalJournalSchema = z.discriminatedUnion("status", [
  PreparedInitialBaselineApprovalJournalSchema,
  CommittedInitialBaselineApprovalJournalSchema
]);

type InitialBaselineApprovalJournal = z.infer<typeof InitialBaselineApprovalJournalSchema>;
type PreparedInitialBaselineApprovalJournal = z.infer<typeof PreparedInitialBaselineApprovalJournalSchema>;
type CommittedInitialBaselineApprovalJournal = z.infer<typeof CommittedInitialBaselineApprovalJournalSchema>;

function hashText(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function hashRequest(request: InitialBaselineApprovalRequest): string {
  return createHash("sha256").update(canonicalJson(request), "utf8").digest("hex");
}

function receiptHash(receiptInput: unknown): string {
  if (!receiptInput || typeof receiptInput !== "object") throw new Error("initial baseline approval commit receipt must be an object");
  const { receiptHash: _receiptHash, ...snapshot } = receiptInput as Record<string, unknown>;
  const validated = CommitReceiptSnapshotSchema.parse(snapshot);
  return createHash("sha256").update(canonicalJson(validated), "utf8").digest("hex");
}

function planSnapshot(journal: InitialBaselineApprovalJournal): unknown {
  const record = journal as unknown as Record<string, unknown>;
  const {
    id: _id,
    status: _status,
    planHash: _planHash,
    commitReceipt: _commitReceipt,
    audit: auditInput,
    auditFile: _auditFile,
    ...semanticPlan
  } = record;
  const { id: _auditId, ...audit } = InitialBaselineApprovalAuditSchema.parse(auditInput);
  return { ...semanticPlan, audit };
}

function planHash(journal: InitialBaselineApprovalJournal): string {
  return createHash("sha256").update(canonicalJson(planSnapshot(journal)), "utf8").digest("hex");
}

async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function absolute(projectRoot: string, relativePath: string): string {
  SafeRelativePathSchema.parse(relativePath);
  return join(projectRoot, relativePath);
}

function parseStrictManifest(content: string) {
  return parsePersistedProjectState("ProjectManifest", "research-project.yaml", () => StrictManifestSchema.parse(parseYaml(content)));
}

function assertExactFileState(content: string | undefined, expected: StoredFilePlan): "missing" | "exact" {
  if (content === undefined) return "missing";
  if (hashText(content) !== expected.hash || content !== expected.content) {
    throw new Error(`unexpected recovery state for ${expected.path}`);
  }
  return "exact";
}

function assertJournalIntegrity(journalInput: unknown): InitialBaselineApprovalJournal {
  const journal = InitialBaselineApprovalJournalSchema.parse(journalInput);
  if (journal.planHash !== planHash(journal)) throw new Error("initial baseline approval journal hash is invalid or tampered");
  if (journal.requestHash !== hashRequest(journal.request)) throw new Error("initial baseline approval journal request hash is invalid");
  if (journal.id !== `initial_baseline_${journal.planHash}`) throw new Error("initial baseline approval journal identity is invalid");
  if (journal.candidate.hash !== journal.request.expectedCandidateHash) throw new Error("initial baseline approval journal candidate hash is inconsistent");
  if (journal.audit.id !== journal.id) throw new Error("initial baseline approval audit identity is not derived from the journal identity");
  const expectedAuditContent = `${JSON.stringify(journal.audit, null, 2)}\n`;
  if (
    journal.auditFile.path !== `.research/initial-baseline-approvals/audits/${journal.id}.json`
    || journal.auditFile.content !== expectedAuditContent
    || journal.auditFile.hash !== hashText(expectedAuditContent)
  ) {
    throw new Error("initial baseline approval audit file is not derived from the content-addressed audit semantics");
  }
  if (journal.audit.projectId !== journal.request.projectId || journal.audit.candidateId !== journal.candidate.id || journal.audit.candidateHash !== journal.candidate.hash) {
    throw new Error("initial baseline approval audit semantics do not match the request and candidate");
  }
  if (journal.audit.reviewer !== journal.request.reviewer || journal.audit.reason !== journal.request.reason) {
    throw new Error("initial baseline approval audit reviewer or reason does not match the request");
  }
  if (journal.baseline.object.id !== journal.candidate.id || journal.baseline.object.projectId !== journal.request.projectId || journal.baseline.object.acceptedAt !== journal.audit.approvedAt) {
    throw new Error("initial baseline approval Baseline semantics do not match the approval audit");
  }
  const expectedClaimVersions = Object.fromEntries(journal.audit.claimTransitions.map((transition) => [transition.claimId, transition.afterVersion]));
  if (canonicalJson(journal.baseline.object.claimVersions) !== canonicalJson(expectedClaimVersions)) {
    throw new Error("initial baseline approval Baseline Claim versions do not match the audit transitions");
  }
  const expectedBaselineContent = `${JSON.stringify(journal.baseline.object, null, 2)}\n`;
  if (
    journal.baseline.objectFile.path !== `.research/baselines/${journal.baseline.object.id}.json`
    || journal.baseline.objectFile.content !== expectedBaselineContent
    || journal.baseline.objectFile.hash !== hashText(expectedBaselineContent)
    || journal.baseline.summaryFile.path !== `research/baselines/${journal.baseline.object.id}.md`
    || journal.baseline.summaryFile.hash !== hashText(journal.baseline.summaryFile.content)
  ) {
    throw new Error("initial baseline approval Baseline files are not derived from the content-addressed Baseline semantics");
  }
  if (journal.status === "committed") {
    const receipt = journal.commitReceipt;
    if (receipt.receiptHash !== receiptHash(receipt)) throw new Error("initial baseline approval commit receipt hash is invalid");
    if (
      receipt.planHash !== journal.planHash
      || receipt.requestHash !== journal.requestHash
      || receipt.candidateId !== journal.candidate.id
      || receipt.candidateHash !== journal.candidate.hash
      || receipt.manifestAfterHash !== journal.manifest.afterHash
      || receipt.baselineObjectHash !== journal.baseline.objectFile.hash
      || receipt.baselineSummaryHash !== journal.baseline.summaryFile.hash
      || receipt.auditHash !== journal.auditFile.hash
    ) {
      throw new Error("initial baseline approval commit receipt does not bind the committed journal state");
    }
  }
  return journal;
}

function claimSnapshotFromText(content: string): { object: Claim; body: string } {
  const parsed = parseMarkdownObject(content, StrictClaimSchema);
  return ClaimSnapshotSchema.parse(parsed);
}

async function readClaimJournalState(
  projectRoot: string,
  entry: z.infer<typeof ClaimJournalEntrySchema>
): Promise<"before" | "after"> {
  const content = await readFile(absolute(projectRoot, entry.path), "utf8");
  const snapshot = parsePersistedProjectState("Claim", entry.path, () => claimSnapshotFromText(content));
  if (snapshot.object.id !== entry.claimId) throw new Error(`unexpected recovery Claim identity for ${entry.claimId}`);
  const hash = hashBaselineMarkdownObject(snapshot);
  if (hash === entry.beforeHash) return "before";
  if (hash === entry.afterHash) return "after";
  throw new Error(`unexpected recovery Claim hash for ${entry.claimId}`);
}

async function validateJournalProjectState(projectRoot: string, journal: InitialBaselineApprovalJournal): Promise<{
  claimStates: Map<string, "before" | "after">;
  baselineObjectState: "missing" | "exact";
  baselineSummaryState: "missing" | "exact";
  auditState: "missing" | "exact";
  manifestState: "before" | "after";
}> {
  const candidateText = await readFile(absolute(projectRoot, journal.candidate.path), "utf8");
  const candidate = parsePersistedProjectState("BaselineCandidate", journal.candidate.path, () => BaselineCandidateSchema.parse(JSON.parse(candidateText)));
  if (candidate.id !== journal.candidate.id || candidate.candidateHash !== journal.candidate.hash || hashBaselineCandidate(candidate) !== journal.candidate.hash) {
    throw new Error("stale recovery state: baseline candidate changed");
  }

  const current = await readCurrentProjectSnapshot(projectRoot);
  if (current.projectId !== journal.request.projectId || current.projectId !== candidate.projectId) {
    throw new Error("stale recovery state: project identity changed");
  }
  const nonClaimCandidateState = {
    factIds: candidate.factIds,
    relationshipIds: candidate.relationshipIds,
    watchpointIds: candidate.watchpointIds,
    facts: candidate.contentBindings.facts,
    relationships: candidate.contentBindings.relationships,
    watchpoints: candidate.contentBindings.watchpoints
  };
  const nonClaimCurrentState = {
    factIds: current.factIds,
    relationshipIds: current.relationshipIds,
    watchpointIds: current.watchpointIds,
    facts: current.contentBindings.facts,
    relationships: current.contentBindings.relationships,
    watchpoints: current.contentBindings.watchpoints
  };
  if (canonicalJson(nonClaimCurrentState) !== canonicalJson(nonClaimCandidateState)) {
    throw new Error("stale recovery state: current Fact, Relationship, or Watchpoint snapshot changed");
  }

  const expectedClaimIds = journal.claims.map((entry) => entry.claimId).sort();
  if (canonicalJson(Object.keys(current.claimVersions).sort()) !== canonicalJson(expectedClaimIds)) {
    throw new Error("unexpected recovery state: current Claim set changed");
  }
  const claimStates = new Map<string, "before" | "after">();
  for (const entry of journal.claims) {
    claimStates.set(entry.claimId, await readClaimJournalState(projectRoot, entry));
  }

  const baselineObjectState = assertExactFileState(
    await readOptionalText(absolute(projectRoot, journal.baseline.objectFile.path)),
    journal.baseline.objectFile
  );
  const baselineSummaryState = assertExactFileState(
    await readOptionalText(absolute(projectRoot, journal.baseline.summaryFile.path)),
    journal.baseline.summaryFile
  );
  const auditState = assertExactFileState(
    await readOptionalText(absolute(projectRoot, journal.auditFile.path)),
    journal.auditFile
  );
  if (baselineSummaryState === "exact" && baselineObjectState !== "exact") {
    throw new Error("unexpected recovery state: Baseline summary exists without its object");
  }
  if (auditState === "exact" && (baselineObjectState !== "exact" || baselineSummaryState !== "exact")) {
    throw new Error("unexpected recovery state: approval audit exists before complete Baseline persistence");
  }
  if (baselineObjectState === "exact" && [...claimStates.values()].some((state) => state !== "after")) {
    throw new Error("unexpected recovery state: Baseline exists before all Claims are active");
  }

  const manifestContent = await readFile(absolute(projectRoot, journal.manifest.path), "utf8");
  parseStrictManifest(manifestContent);
  const manifestHash = hashText(manifestContent);
  const manifestState = manifestHash === journal.manifest.beforeHash && manifestContent === journal.manifest.beforeContent
    ? "before"
    : manifestHash === journal.manifest.afterHash && manifestContent === journal.manifest.afterContent
      ? "after"
      : undefined;
  if (!manifestState) throw new Error("unexpected recovery state: manifest does not match journal before/after hash");
  if (manifestState === "after" && (
    [...claimStates.values()].some((state) => state !== "after")
    || baselineObjectState !== "exact"
    || baselineSummaryState !== "exact"
    || auditState !== "exact"
  )) {
    throw new Error("unexpected recovery state: accepted Baseline pointer precedes durable approval state");
  }
  if (journal.status === "committed" && manifestState !== "after") {
    throw new Error("unexpected recovery state: committed journal has no accepted Baseline pointer");
  }

  return { claimStates, baselineObjectState, baselineSummaryState, auditState, manifestState };
}

async function writePlannedFile(projectRoot: string, plan: StoredFilePlan): Promise<void> {
  const path = absolute(projectRoot, plan.path);
  await mkdir(dirname(path), { recursive: true });
  await atomicWriteText(path, plan.content);
}

async function ensurePlannedFile(projectRoot: string, plan: StoredFilePlan): Promise<void> {
  const current = assertExactFileState(await readOptionalText(absolute(projectRoot, plan.path)), plan);
  if (current === "missing") await writePlannedFile(projectRoot, plan);
  if (assertExactFileState(await readOptionalText(absolute(projectRoot, plan.path)), plan) !== "exact") {
    throw new Error(`unexpected recovery state after writing ${plan.path}`);
  }
}

function assertReadyForManifestCommit(state: Awaited<ReturnType<typeof validateJournalProjectState>>): void {
  if ([...state.claimStates.values()].some((claimState) => claimState !== "after")) {
    throw new Error("unexpected recovery state: not all Claims match their approved after hashes");
  }
  if (state.baselineObjectState !== "exact" || state.baselineSummaryState !== "exact" || state.auditState !== "exact") {
    throw new Error("unexpected recovery state: Baseline or approval audit is incomplete");
  }
  if (state.manifestState !== "before") {
    throw new Error("unexpected recovery state: manifest pointer changed before commit");
  }
}

function assertReadyForCommitReceipt(state: Awaited<ReturnType<typeof validateJournalProjectState>>): void {
  if (
    [...state.claimStates.values()].some((claimState) => claimState !== "after")
    || state.baselineObjectState !== "exact"
    || state.baselineSummaryState !== "exact"
    || state.auditState !== "exact"
    || state.manifestState !== "after"
  ) {
    throw new Error("initial baseline approval commit receipt requires fully committed durable state");
  }
}

function buildCommitReceipt(journal: PreparedInitialBaselineApprovalJournal) {
  const snapshot = CommitReceiptSnapshotSchema.parse({
    kind: "initial_baseline_approval_commit_receipt",
    version: 1,
    status: "committed",
    planHash: journal.planHash,
    requestHash: journal.requestHash,
    candidateId: journal.candidate.id,
    candidateHash: journal.candidate.hash,
    manifestAfterHash: journal.manifest.afterHash,
    baselineObjectHash: journal.baseline.objectFile.hash,
    baselineSummaryHash: journal.baseline.summaryFile.hash,
    auditHash: journal.auditFile.hash
  });
  return CommitReceiptSchema.parse({ ...snapshot, receiptHash: receiptHash(snapshot) });
}

async function writeCommittedJournal(
  projectRoot: string,
  journalPath: string,
  journal: PreparedInitialBaselineApprovalJournal
): Promise<InitialBaselineApprovalResult> {
  assertReadyForCommitReceipt(await validateJournalProjectState(projectRoot, journal));
  const committed = CommittedInitialBaselineApprovalJournalSchema.parse({
    ...journal,
    status: "committed",
    commitReceipt: buildCommitReceipt(journal)
  });
  if (committed.planHash !== planHash(committed)) throw new Error("committed journal plan hash changed unexpectedly");
  assertJournalIntegrity(committed);
  await atomicWriteText(journalPath, `${JSON.stringify(committed, null, 2)}\n`);
  return resultFromJournal(projectRoot, journalPath, committed);
}

async function validateCommittedApprovalRecords(
  projectRoot: string,
  journal: CommittedInitialBaselineApprovalJournal
): Promise<void> {
  const baselineObjectContent = await readOptionalText(absolute(projectRoot, journal.baseline.objectFile.path));
  const baselineSummaryContent = await readOptionalText(absolute(projectRoot, journal.baseline.summaryFile.path));
  const auditContent = await readOptionalText(absolute(projectRoot, journal.auditFile.path));
  if (
    assertExactFileState(baselineObjectContent, journal.baseline.objectFile) !== "exact"
    || assertExactFileState(baselineSummaryContent, journal.baseline.summaryFile) !== "exact"
    || assertExactFileState(auditContent, journal.auditFile) !== "exact"
  ) {
    throw new Error("committed initial baseline approval immutable records are incomplete");
  }
  const storedBaseline = parsePersistedProjectState("AcceptedBaseline", journal.baseline.objectFile.path, () =>
    StrictBaselineSchema.parse(JSON.parse(baselineObjectContent!))
  );
  const storedAudit = parsePersistedProjectState("InitialBaselineApprovalAudit", journal.auditFile.path, () =>
    InitialBaselineApprovalAuditSchema.parse(JSON.parse(auditContent!))
  );
  if (canonicalJson(storedBaseline) !== canonicalJson(journal.baseline.object) || canonicalJson(storedAudit) !== canonicalJson(journal.audit)) {
    throw new Error("committed initial baseline approval immutable records do not match the journal semantics");
  }
}

async function recoverForward(
  projectRoot: string,
  journalPath: string,
  journal: InitialBaselineApprovalJournal,
  onStage?: (stage: InitialBaselineApprovalStage, context: { journalPath: string }) => Promise<void>
): Promise<InitialBaselineApprovalResult> {
  if (journal.status === "committed") {
    await validateCommittedApprovalRecords(projectRoot, journal);
    return resultFromJournal(projectRoot, journalPath, journal);
  }
  const state = await validateJournalProjectState(projectRoot, journal);
  if (state.manifestState === "after") return writeCommittedJournal(projectRoot, journalPath, journal);

  for (let index = 0; index < journal.claims.length; index += 1) {
    const entry = journal.claims[index];
    const claimState = await readClaimJournalState(projectRoot, entry);
    if (claimState === "before") {
      await atomicWriteText(absolute(projectRoot, entry.path), serializeMarkdownObject(entry.after.object, entry.after.body));
    }
    if (await readClaimJournalState(projectRoot, entry) !== "after") {
      throw new Error(`unexpected recovery Claim state after replacing ${entry.claimId}`);
    }
    if (index === 0) await onStage?.("first_claim_replaced", { journalPath });
  }

  await ensurePlannedFile(projectRoot, journal.baseline.objectFile);
  await ensurePlannedFile(projectRoot, journal.baseline.summaryFile);
  await onStage?.("baseline_written", { journalPath });
  await ensurePlannedFile(projectRoot, journal.auditFile);
  await onStage?.("before_manifest_commit", { journalPath });
  assertReadyForManifestCommit(await validateJournalProjectState(projectRoot, journal));
  await atomicWriteText(absolute(projectRoot, journal.manifest.path), journal.manifest.afterContent);
  const afterManifest = await validateJournalProjectState(projectRoot, journal);
  if (afterManifest.manifestState !== "after") throw new Error("manifest pointer did not commit to the approved Baseline");
  await onStage?.("manifest_committed", { journalPath });
  return writeCommittedJournal(projectRoot, journalPath, journal);
}

function resultFromJournal(
  projectRoot: string,
  journalPath: string,
  journal: InitialBaselineApprovalJournal
): InitialBaselineApprovalResult {
  return {
    approvalId: journal.id,
    audit: journal.audit,
    baseline: journal.baseline.object,
    manifestPath: absolute(projectRoot, journal.manifest.path),
    journalPath,
    auditPath: absolute(projectRoot, journal.auditFile.path)
  };
}

function buildPreparedJournal(input: {
  candidate: BaselineCandidate;
  request: InitialBaselineApprovalRequest;
  claims: Array<{ object: Claim; body: string }>;
  manifestContent: string;
  approvedAt: string;
}): PreparedInitialBaselineApprovalJournal {
  const requestHash = hashRequest(input.request);
  const claims = [...input.claims].sort((left, right) => compareApprovalClaimIds(left.object.id, right.object.id)).map((before) => {
    if (before.object.status !== "draft") throw new Error(`Claim ${before.object.id} must be draft for initial baseline approval`);
    const after = ClaimSnapshotSchema.parse({
      object: {
        ...before.object,
        status: "active",
        version: before.object.version + 1,
        userConfirmedAt: input.approvedAt,
        updatedAt: input.approvedAt
      },
      body: before.body
    });
    return ClaimJournalEntrySchema.parse({
      claimId: before.object.id,
      path: `research/claims/${before.object.id}.md`,
      before,
      after,
      beforeHash: hashBaselineMarkdownObject(before),
      afterHash: hashBaselineMarkdownObject(after)
    });
  });
  const claimVersions = Object.fromEntries(claims.map((entry) => [entry.claimId, entry.after.object.version]));
  const baseline = StrictBaselineSchema.parse({
    id: input.candidate.id,
    projectId: input.candidate.projectId,
    acceptedAt: input.approvedAt,
    claimVersions,
    factIds: input.candidate.factIds,
    relationshipIds: input.candidate.relationshipIds,
    watchpointIds: input.candidate.watchpointIds
  });
  const baselineObjectContent = `${JSON.stringify(baseline, null, 2)}\n`;
  const baselineSummaryContent = `# Accepted baseline\n\nApproved from candidate ${input.candidate.id}.\n\nClaims: ${claims.length}\nFacts: ${baseline.factIds.length}\nRelationships: ${baseline.relationshipIds.length}\nWatchpoints: ${baseline.watchpointIds.length}\n`;
  const placeholderId = PortableFileIdentifierSchema.parse(`initial_baseline_${"0".repeat(64)}`);
  const audit = InitialBaselineApprovalAuditSchema.parse({
    kind: "initial_baseline_approval_audit",
    id: placeholderId,
    projectId: input.candidate.projectId,
    candidateId: input.candidate.id,
    candidateHash: input.candidate.candidateHash,
    claimTransitions: claims.map((entry) => ({
      claimId: entry.claimId,
      beforeVersion: entry.before.object.version,
      afterVersion: entry.after.object.version,
      beforeStatus: "draft",
      afterStatus: "active",
      beforeHash: entry.beforeHash,
      afterHash: entry.afterHash,
      beforeEvidenceStrength: entry.before.object.evidenceStrength,
      afterEvidenceStrength: entry.after.object.evidenceStrength
    })),
    reviewer: input.request.reviewer,
    reason: input.request.reason,
    approvedAt: input.approvedAt
  });
  const auditContent = `${JSON.stringify(audit, null, 2)}\n`;
  const manifest = parseStrictManifest(input.manifestContent);
  if (manifest.id !== input.candidate.projectId) throw new Error("initial baseline approval project does not match manifest");
  if (manifest.acceptedBaselineId) throw new Error("project already has an accepted Baseline");
  const manifestAfter = StrictManifestSchema.parse({
    ...manifest,
    acceptedBaselineId: baseline.id,
    updatedAt: input.approvedAt
  });
  const manifestAfterContent = stringify(manifestAfter);
  const provisional = {
    kind: "initial_baseline_approval_journal" as const,
    version: 1 as const,
    id: placeholderId,
    status: "prepared" as const,
    requestHash,
    planHash: "0".repeat(64),
    request: input.request,
    candidate: {
      id: input.candidate.id,
      path: input.candidate.candidatePath,
      hash: input.candidate.candidateHash
    },
    claims,
    baseline: {
      object: baseline,
      objectFile: {
        path: `.research/baselines/${baseline.id}.json`,
        content: baselineObjectContent,
        hash: hashText(baselineObjectContent)
      },
      summaryFile: {
        path: `research/baselines/${baseline.id}.md`,
        content: baselineSummaryContent,
        hash: hashText(baselineSummaryContent)
      }
    },
    manifest: {
      path: "research-project.yaml",
      beforeContent: input.manifestContent,
      beforeHash: hashText(input.manifestContent),
      afterContent: manifestAfterContent,
      afterHash: hashText(manifestAfterContent)
    },
    audit,
    auditFile: {
      path: `.research/initial-baseline-approvals/audits/${placeholderId}.json`,
      content: auditContent,
      hash: hashText(auditContent)
    }
  };
  const parsed = PreparedInitialBaselineApprovalJournalSchema.parse(provisional);
  const contentHash = planHash(parsed);
  const id = PortableFileIdentifierSchema.parse(`initial_baseline_${contentHash}`);
  const finalizedAudit = InitialBaselineApprovalAuditSchema.parse({ ...audit, id });
  const finalizedAuditContent = `${JSON.stringify(finalizedAudit, null, 2)}\n`;
  const journal = PreparedInitialBaselineApprovalJournalSchema.parse({
    ...parsed,
    id,
    planHash: contentHash,
    audit: finalizedAudit,
    auditFile: {
      path: `.research/initial-baseline-approvals/audits/${id}.json`,
      content: finalizedAuditContent,
      hash: hashText(finalizedAuditContent)
    }
  });
  if (journal.planHash !== planHash(journal)) throw new Error("initial baseline approval content identity is unstable");
  return journal;
}

async function findJournalForRequest(input: {
  projectRoot: string;
  requestHash: string;
  request: InitialBaselineApprovalRequest;
  candidateId: string;
}): Promise<{ journalPath: string; journal: InitialBaselineApprovalJournal } | undefined> {
  const directory = join(input.projectRoot, ".research", "initial-baseline-approvals", "journals");
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const matches: Array<{ journalPath: string; journal: InitialBaselineApprovalJournal }> = [];
  for (const entry of [...entries].sort((left, right) => compareApprovalClaimIds(left.name, right.name))) {
    const entryPath = join(directory, entry.name);
    const ownedAtomicTemp = isOwnedInitialBaselineApprovalJournalTempName(entry.name);
    if (entry.isFile() && ownedAtomicTemp) {
      await rm(entryPath, { force: true });
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      throw new Error(`unexpected initial baseline approval journal directory entry ${entry.name}`);
    }
    const journalPath = entryPath;
    const journalContent = await readFile(journalPath, "utf8");
    const journal = parsePersistedProjectState("InitialBaselineApprovalJournal", `.research/initial-baseline-approvals/journals/${entry.name}`, () => assertJournalIntegrity(JSON.parse(journalContent)));
    if (entry.name !== `${journal.id}.json`) throw new Error("initial baseline approval journal filename does not match its content identity");
    if (journal.requestHash === input.requestHash) matches.push({ journalPath, journal });
  }
  if (matches.length > 1) throw new Error("multiple initial baseline approval journals match the same request hash");
  const match = matches[0];
  if (!match) return undefined;
  if (canonicalJson(match.journal.request) !== canonicalJson(input.request) || match.journal.candidate.id !== input.candidateId) {
    throw new Error("initial baseline approval request does not match the existing recovery journal");
  }
  return match;
}

export async function approveInitialBaseline(input: {
  projectRoot: string;
  candidateId: string;
  request: unknown;
  now?: string;
  onStage?: (
    stage: InitialBaselineApprovalStage,
    context: { journalPath: string }
  ) => Promise<void>;
}): Promise<InitialBaselineApprovalResult> {
  return withProjectStateMutex(input.projectRoot, async () => {
    const candidateId = PortableFileIdentifierSchema.parse(input.candidateId);
    const request = InitialBaselineApprovalRequestSchema.parse(input.request);
    const requestHash = hashRequest(request);
    const existing = await findJournalForRequest({ projectRoot: input.projectRoot, requestHash, request, candidateId });
    if (existing) return recoverForward(input.projectRoot, existing.journalPath, existing.journal, input.onStage);

    const preflight = await preflightInitialBaselineApproval({
      projectRoot: input.projectRoot,
      candidateId,
      request
    });
    const manifestPath = join(input.projectRoot, "research-project.yaml");
    const manifestContent = await readFile(manifestPath, "utf8");
    const journal = buildPreparedJournal({
      candidate: preflight.candidate,
      request: preflight.request,
      claims: preflight.claims,
      manifestContent,
      approvedAt: input.now ?? new Date().toISOString()
    });
    const journalPath = join(input.projectRoot, ".research", "initial-baseline-approvals", "journals", `${journal.id}.json`);
    await mkdir(dirname(journalPath), { recursive: true });
    await atomicWriteText(journalPath, `${JSON.stringify(journal, null, 2)}\n`);
    await input.onStage?.("journal_prepared", { journalPath });
    return recoverForward(input.projectRoot, journalPath, journal, input.onStage);
  }, {
    allowPreparedInitialBaselineApproval: true,
    recoveryOperation: "initial_baseline_approval"
  });
}
