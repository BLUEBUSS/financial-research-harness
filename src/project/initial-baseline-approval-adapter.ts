import type { Dirent } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SafeRelativePathSchema, type Baseline, type Claim, type InitialBaselineApprovalAudit } from "../domain/schemas.js";
import {
  assertJournalIntegrity,
  hashText
} from "../storage/initial-baseline-approval-journal.js";
import { PersistedProjectStateError, ProjectStateRecoveryRequiredError, parsePersistedProjectState } from "../storage/project-state-coordinator.js";
import { readBoundedProjectText } from "../storage/bounded-file.js";
import type { InitialBaselineApprovalResult } from "./initial-baseline-approval.js";
import { parseManifest } from "./manifest.js";
import { readOptionalProjectDirectory } from "../storage/project-path.js";

export async function readInitialBaselineApprovalProjectId(projectRoot: string): Promise<string> {
  let content: string;
  try {
    content = await readBoundedProjectText({ projectRoot, pointer: "research-project.yaml", maxBytes: 16 * 1024 * 1024 });
  } catch {
    throw new PersistedProjectStateError("ProjectManifest", "research-project.yaml");
  }
  return parsePersistedProjectState("ProjectManifest", "research-project.yaml", () => parseManifest(content)).id;
}

export function initialBaselineApprovalFailureCode(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return code === "PROJECT_STATE_RECOVERY_REQUIRED" || code === "PROJECT_STATE_PARSE_FAILED"
    ? "INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED"
    : "INITIAL_BASELINE_APPROVAL_REJECTED";
}

function safeProjectPointer(projectRoot: string, targetPath: string): string {
  if (!isAbsolute(targetPath)) throw new Error("initial baseline approval pointer must be absolute");
  const root = resolve(projectRoot);
  const target = resolve(targetPath);
  const pointer = relative(root, target).replaceAll("\\", "/");
  if (!pointer || isAbsolute(pointer)) throw new Error("initial baseline approval pointer must stay within the project root");
  return SafeRelativePathSchema.parse(pointer);
}

export function assembleInitialBaselineApprovalSummary(projectRoot: string, result: InitialBaselineApprovalResult) {
  return {
    approvalId: result.approvalId,
    candidateId: result.audit.candidateId,
    candidateHash: result.audit.candidateHash,
    acceptedBaselineId: result.baseline.id,
    claimVersions: result.baseline.claimVersions,
    counts: {
      claims: Object.keys(result.baseline.claimVersions).length,
      facts: result.baseline.factIds.length,
      relationships: result.baseline.relationshipIds.length,
      watchpoints: result.baseline.watchpointIds.length
    },
    auditPointer: safeProjectPointer(projectRoot, result.auditPath),
    journalPointer: safeProjectPointer(projectRoot, result.journalPath)
  };
}

const MAX_APPROVAL_FILE_BYTES = 16 * 1024 * 1024;
const MAX_APPROVAL_RECORDS = 100;

export interface CommittedInitialBaselineApprovalRecord {
  id: string;
  audit: InitialBaselineApprovalAudit;
  baseline: Baseline;
  candidate: { id: string; path: string; hash: string };
  claimAfterBindings: Array<{
    claimId: string;
    candidateHash: string;
    acceptedSnapshot: { object: Claim; hash: string };
  }>;
  auditPointer: string;
  journalPointer: string;
  baselinePointer: string;
  summaryPointer: string;
  summaryHash: string;
}

export interface AllowedPreparedInitialBaselineApproval {
  id: string;
  requestHash: string;
  candidateId: string;
}

async function readBoundedApprovalFile(projectRoot: string, pointer: string): Promise<string> {
  return readBoundedProjectText({ projectRoot, pointer: SafeRelativePathSchema.parse(pointer), maxBytes: MAX_APPROVAL_FILE_BYTES });
}

async function strictJsonEntries(projectRoot: string, pointer: string): Promise<Dirent<string>[]> {
  const entries = await readOptionalProjectDirectory({ projectRoot, pointer, maxEntries: MAX_APPROVAL_RECORDS }) ?? [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error("unexpected initial baseline approval record directory entry");
  }
  return entries;
}

async function assertExactPlannedFile(projectRoot: string, plan: { path: string; content: string; hash: string }): Promise<void> {
  const content = await readBoundedApprovalFile(projectRoot, plan.path);
  if (content !== plan.content || hashText(content) !== plan.hash) {
    throw new Error("initial baseline approval immutable persisted file integrity mismatch");
  }
}

export async function readCommittedInitialBaselineApprovalRecords(
  projectRoot: string,
  projectId: string,
  options: { allowPrepared?: AllowedPreparedInitialBaselineApproval } = {}
): Promise<CommittedInitialBaselineApprovalRecord[]> {
  const journalDirectory = ".research/initial-baseline-approvals/journals";
  const auditDirectory = ".research/initial-baseline-approvals/audits";
  const [journalEntries, auditEntries] = await Promise.all([strictJsonEntries(projectRoot, journalDirectory), strictJsonEntries(projectRoot, auditDirectory)]);
  const auditsByName = new Map(auditEntries.map((entry) => [entry.name, entry]));
  const records: CommittedInitialBaselineApprovalRecord[] = [];
  let allowedPreparedSeen = false;
  for (const entry of [...journalEntries].sort((left, right) => left.name.localeCompare(right.name))) {
    const journalContent = await readBoundedApprovalFile(projectRoot, `.research/initial-baseline-approvals/journals/${entry.name}`);
    const journal = assertJournalIntegrity(JSON.parse(journalContent), entry.name);
    if (journal.request.projectId !== projectId) throw new Error("initial baseline approval project identity mismatch");
    const auditName = `${journal.id}.json`;
    if (journal.status === "prepared") {
      const allowed = options.allowPrepared;
      if (!allowed || allowedPreparedSeen || journal.id !== allowed.id || journal.requestHash !== allowed.requestHash || journal.candidate.id !== allowed.candidateId) {
        throw new ProjectStateRecoveryRequiredError(`.research/initial-baseline-approvals/journals/${entry.name}`);
      }
      allowedPreparedSeen = true;
      if (auditsByName.delete(auditName)) await assertExactPlannedFile(projectRoot, journal.auditFile);
      continue;
    }
    if (!auditsByName.delete(auditName)) throw new Error("initial baseline approval audit is missing or orphaned");
    await Promise.all([
      assertExactPlannedFile(projectRoot, journal.baseline.objectFile),
      assertExactPlannedFile(projectRoot, journal.baseline.summaryFile),
      assertExactPlannedFile(projectRoot, journal.auditFile)
    ]);
    records.push({
      id: journal.id,
      audit: journal.audit,
      baseline: journal.baseline.object,
      candidate: journal.candidate,
      claimAfterBindings: journal.claims.map((claim) => ({
        claimId: claim.claimId,
        candidateHash: claim.beforeHash,
        acceptedSnapshot: { object: claim.after.object, hash: claim.afterHash }
      })),
      auditPointer: safeProjectPointer(projectRoot, join(projectRoot, journal.auditFile.path)),
      journalPointer: safeProjectPointer(projectRoot, join(projectRoot, journalDirectory, entry.name)),
      baselinePointer: safeProjectPointer(projectRoot, join(projectRoot, journal.baseline.objectFile.path)),
      summaryPointer: safeProjectPointer(projectRoot, join(projectRoot, journal.baseline.summaryFile.path)),
      summaryHash: journal.baseline.summaryFile.hash
    });
  }
  if (options.allowPrepared && !allowedPreparedSeen) throw new ProjectStateRecoveryRequiredError(".research/initial-baseline-approvals/journals");
  if (auditsByName.size > 0) throw new Error("orphan initial baseline approval audit");
  if (new Set(records.map((record) => record.id)).size !== records.length) throw new Error("duplicate initial baseline approval id");
  return records;
}
