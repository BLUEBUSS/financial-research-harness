import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import {
  BaselineSchema,
  ClaimSchema,
  InitialBaselineApprovalAuditSchema,
  InitialBaselineApprovalRequestSchema,
  PortableFileIdentifierSchema,
  SafeRelativePathSchema
} from "../domain/schemas.js";

const sha256Hash = z.string().regex(/^[0-9a-f]{64}$/i);
export const StrictClaimSchema = ClaimSchema.strict();
export const StrictBaselineSchema = BaselineSchema.strict();

export const ClaimSnapshotSchema = z.object({
  object: StrictClaimSchema,
  body: z.string()
}).strict();

export const ClaimJournalEntrySchema = z.object({
  claimId: PortableFileIdentifierSchema,
  path: SafeRelativePathSchema,
  before: ClaimSnapshotSchema,
  after: ClaimSnapshotSchema,
  beforeHash: sha256Hash,
  afterHash: sha256Hash
}).strict();

export const StoredFilePlanSchema = z.object({
  path: SafeRelativePathSchema,
  content: z.string(),
  hash: sha256Hash
}).strict();

export const ManifestPlanSchema = z.object({
  path: SafeRelativePathSchema,
  beforeContent: z.string(),
  beforeHash: sha256Hash,
  afterContent: z.string(),
  afterHash: sha256Hash
}).strict();

export const CommitReceiptSnapshotSchema = z.object({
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

export const CommitReceiptSchema = CommitReceiptSnapshotSchema.safeExtend({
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

export const PreparedInitialBaselineApprovalJournalSchema = z.object({
  ...journalCommonShape,
  status: z.literal("prepared")
}).strict();

export const CommittedInitialBaselineApprovalJournalSchema = z.object({
  ...journalCommonShape,
  status: z.literal("committed"),
  commitReceipt: CommitReceiptSchema
}).strict();

export const InitialBaselineApprovalJournalSchema = z.discriminatedUnion("status", [
  PreparedInitialBaselineApprovalJournalSchema,
  CommittedInitialBaselineApprovalJournalSchema
]);

export type ClaimSnapshot = z.infer<typeof ClaimSnapshotSchema>;
export type ClaimJournalEntry = z.infer<typeof ClaimJournalEntrySchema>;
export type StoredFilePlan = z.infer<typeof StoredFilePlanSchema>;
export type InitialBaselineApprovalJournal = z.infer<typeof InitialBaselineApprovalJournalSchema>;
export type PreparedInitialBaselineApprovalJournal = z.infer<typeof PreparedInitialBaselineApprovalJournalSchema>;
export type CommittedInitialBaselineApprovalJournal = z.infer<typeof CommittedInitialBaselineApprovalJournalSchema>;

export function hashText(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function hashRequest(request: z.infer<typeof InitialBaselineApprovalRequestSchema>): string {
  return createHash("sha256").update(canonicalJson(request), "utf8").digest("hex");
}

export function hashClaimSnapshot(snapshot: ClaimSnapshot): string {
  return createHash("sha256").update(canonicalJson({
    object: snapshot.object,
    body: snapshot.body.replace(/\r\n?/g, "\n")
  }), "utf8").digest("hex");
}

export function receiptHash(receiptInput: unknown): string {
  if (!receiptInput || typeof receiptInput !== "object") throw new Error("initial baseline approval commit receipt must be an object");
  const { receiptHash: _receiptHash, ...snapshot } = receiptInput as Record<string, unknown>;
  const validated = CommitReceiptSnapshotSchema.parse(snapshot);
  return createHash("sha256").update(canonicalJson(validated), "utf8").digest("hex");
}

export function planSnapshot(journal: InitialBaselineApprovalJournal): unknown {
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

export function planHash(journal: InitialBaselineApprovalJournal): string {
  return createHash("sha256").update(canonicalJson(planSnapshot(journal)), "utf8").digest("hex");
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function assertJournalIntegrity(journalInput: unknown, fileName?: string): InitialBaselineApprovalJournal {
  const journal = InitialBaselineApprovalJournalSchema.parse(journalInput);
  if (journal.requestHash !== hashRequest(journal.request)) throw new Error("initial baseline approval journal request hash is invalid");
  if (journal.planHash !== planHash(journal)) throw new Error("initial baseline approval journal plan hash is invalid or tampered");
  if (journal.id !== `initial_baseline_${journal.planHash}`) throw new Error("initial baseline approval journal identity is invalid");
  if (fileName !== undefined && fileName !== `${journal.id}.json`) throw new Error("initial baseline approval journal filename does not match its content identity");
  if (journal.request.candidateId !== journal.candidate.id || journal.request.expectedCandidateHash !== journal.candidate.hash) {
    throw new Error("initial baseline approval journal candidate does not match its request");
  }
  if (journal.candidate.path !== `.research/baseline-candidates/${journal.candidate.id}.json`) {
    throw new Error("initial baseline approval candidate path is invalid");
  }
  if (journal.manifest.path !== "research-project.yaml" || journal.manifest.beforeHash !== hashText(journal.manifest.beforeContent) || journal.manifest.afterHash !== hashText(journal.manifest.afterContent)) {
    throw new Error("initial baseline approval manifest hashes are invalid");
  }

  const approvals = new Map(journal.request.claimApprovals.map((approval) => [approval.claimId, approval]));
  const transitions = new Map(journal.audit.claimTransitions.map((transition) => [transition.claimId, transition]));
  const claimIds = journal.claims.map((entry) => entry.claimId);
  if (new Set(claimIds).size !== claimIds.length || !same([...approvals.keys()].sort(), [...claimIds].sort()) || !same([...transitions.keys()].sort(), [...claimIds].sort())) {
    throw new Error("initial baseline approval Claim sets are inconsistent");
  }
  for (const entry of journal.claims) {
    const approval = approvals.get(entry.claimId)!;
    const transition = transitions.get(entry.claimId)!;
    if (entry.path !== `research/claims/${entry.claimId}.md` || entry.before.object.id !== entry.claimId || entry.after.object.id !== entry.claimId) {
      throw new Error(`initial baseline approval Claim path or identity is invalid for ${entry.claimId}`);
    }
    if (entry.beforeHash !== hashClaimSnapshot(entry.before) || entry.afterHash !== hashClaimSnapshot(entry.after)) {
      throw new Error(`initial baseline approval Claim hash is invalid for ${entry.claimId}`);
    }
    const expectedAfter = StrictClaimSchema.parse({
      ...entry.before.object,
      status: "active",
      version: entry.before.object.version + 1,
      userConfirmedAt: journal.audit.approvedAt,
      updatedAt: journal.audit.approvedAt
    });
    if (entry.before.object.status !== "draft" || !same(entry.after.object, expectedAfter) || entry.after.body !== entry.before.body) {
      throw new Error(`initial baseline approval Claim transition is invalid for ${entry.claimId}`);
    }
    if (approval.expectedVersion !== entry.before.object.version || approval.expectedClaimHash !== entry.beforeHash || approval.expectedEvidenceStrength !== entry.before.object.evidenceStrength) {
      throw new Error(`initial baseline approval request binding is invalid for ${entry.claimId}`);
    }
    if (!same(transition, {
      claimId: entry.claimId,
      beforeVersion: entry.before.object.version,
      afterVersion: entry.after.object.version,
      beforeStatus: "draft",
      afterStatus: "active",
      beforeHash: entry.beforeHash,
      afterHash: entry.afterHash,
      beforeEvidenceStrength: entry.before.object.evidenceStrength,
      afterEvidenceStrength: entry.after.object.evidenceStrength
    })) throw new Error(`initial baseline approval audit transition is invalid for ${entry.claimId}`);
  }

  if (journal.audit.id !== journal.id || journal.audit.projectId !== journal.request.projectId || journal.audit.candidateId !== journal.candidate.id || journal.audit.candidateHash !== journal.candidate.hash || journal.audit.reviewer !== journal.request.reviewer || journal.audit.reason !== journal.request.reason) {
    throw new Error("initial baseline approval audit semantics do not match the request and candidate");
  }
  const expectedClaimVersions = Object.fromEntries(journal.claims.map((entry) => [entry.claimId, entry.after.object.version]));
  if (journal.baseline.object.id !== journal.candidate.id || journal.baseline.object.projectId !== journal.request.projectId || journal.baseline.object.acceptedAt !== journal.audit.approvedAt || !same(journal.baseline.object.claimVersions, expectedClaimVersions)) {
    throw new Error("initial baseline approval Baseline semantics do not match the approval");
  }
  const baselineContent = `${JSON.stringify(journal.baseline.object, null, 2)}\n`;
  if (journal.baseline.objectFile.path !== `.research/baselines/${journal.baseline.object.id}.json` || journal.baseline.objectFile.content !== baselineContent || journal.baseline.objectFile.hash !== hashText(baselineContent) || journal.baseline.summaryFile.path !== `research/baselines/${journal.baseline.object.id}.md` || journal.baseline.summaryFile.hash !== hashText(journal.baseline.summaryFile.content)) {
    throw new Error("initial baseline approval Baseline files are invalid");
  }
  const auditContent = `${JSON.stringify(journal.audit, null, 2)}\n`;
  if (journal.auditFile.path !== `.research/initial-baseline-approvals/audits/${journal.id}.json` || journal.auditFile.content !== auditContent || journal.auditFile.hash !== hashText(auditContent)) {
    throw new Error("initial baseline approval audit file is invalid");
  }
  if (journal.status === "committed") {
    const receipt = journal.commitReceipt;
    if (receipt.receiptHash !== receiptHash(receipt) || receipt.planHash !== journal.planHash || receipt.requestHash !== journal.requestHash || receipt.candidateId !== journal.candidate.id || receipt.candidateHash !== journal.candidate.hash || receipt.manifestAfterHash !== journal.manifest.afterHash || receipt.baselineObjectHash !== journal.baseline.objectFile.hash || receipt.baselineSummaryHash !== journal.baseline.summaryFile.hash || receipt.auditHash !== journal.auditFile.hash) {
      throw new Error("initial baseline approval commit receipt is invalid");
    }
  }
  return journal;
}
