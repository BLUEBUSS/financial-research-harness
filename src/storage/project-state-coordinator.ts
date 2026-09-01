import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { withFileMutex } from "./file-mutex.js";

const sha256Hash = z.string().regex(/^[0-9a-f]{64}$/i);
const safeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const CommitReceiptHeaderSchema = z.object({
  kind: z.literal("initial_baseline_approval_commit_receipt"),
  version: z.literal(1),
  status: z.literal("committed"),
  planHash: sha256Hash,
  requestHash: sha256Hash,
  candidateId: safeId,
  candidateHash: sha256Hash,
  manifestAfterHash: sha256Hash,
  baselineObjectHash: sha256Hash,
  baselineSummaryHash: sha256Hash,
  auditHash: sha256Hash,
  receiptHash: sha256Hash
}).strict();

const journalCommonHeaderShape = {
  kind: z.literal("initial_baseline_approval_journal"),
  version: z.literal(1),
  id: safeId,
  requestHash: sha256Hash,
  planHash: sha256Hash
};

const PreparedJournalHeaderSchema = z.object({
  ...journalCommonHeaderShape,
  status: z.literal("prepared")
}).passthrough();

const CommittedJournalHeaderSchema = z.object({
  ...journalCommonHeaderShape,
  status: z.literal("committed"),
  candidate: z.object({ id: safeId, hash: sha256Hash }).passthrough(),
  manifest: z.object({ afterHash: sha256Hash }).passthrough(),
  baseline: z.object({
    objectFile: z.object({ hash: sha256Hash }).passthrough(),
    summaryFile: z.object({ hash: sha256Hash }).passthrough()
  }).passthrough(),
  auditFile: z.object({ hash: sha256Hash }).passthrough(),
  commitReceipt: CommitReceiptHeaderSchema
}).passthrough();

const JournalHeaderSchema = z.discriminatedUnion("status", [PreparedJournalHeaderSchema, CommittedJournalHeaderSchema]);
const preparedJournalKeys = ["audit", "auditFile", "baseline", "candidate", "claims", "id", "kind", "manifest", "planHash", "request", "requestHash", "status", "version"];
const committedJournalKeys = [...preparedJournalKeys, "commitReceipt"].sort();

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, entry]) => [key, canonicalize(entry)]));
  }
  return value;
}

function canonicalHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(value)), "utf8").digest("hex");
}

export function isOwnedInitialBaselineApprovalJournalTempName(name: string): boolean {
  return /^initial_baseline_[0-9a-f]{64}\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/i.test(name);
}

export function projectStateMutexPath(projectRoot: string): string {
  return join(projectRoot, ".research", "project-state.mutex");
}

// Production domain writes take this project mutex before any subsystem mutex.
export function withProjectStateMutex<T>(
  projectRoot: string,
  operation: () => Promise<T>,
  options: {
    allowPreparedInitialBaselineApproval?: boolean;
    recoveryOperation?: "initial_baseline_approval";
  } = {}
): Promise<T> {
  return withFileMutex(projectStateMutexPath(projectRoot), async () => {
    const allowPrepared = options.allowPreparedInitialBaselineApproval === true
      && options.recoveryOperation === "initial_baseline_approval";
    await assertNoPendingInitialBaselineApproval(projectRoot, allowPrepared);
    return operation();
  });
}

export class ProjectStateRecoveryRequiredError extends Error {
  readonly code = "PROJECT_STATE_RECOVERY_REQUIRED";

  constructor(readonly path: string) {
    super(`project state recovery is required at ${path}`);
    this.name = "ProjectStateRecoveryRequiredError";
  }
}

function recoveryRequired(path: string): never {
  throw new ProjectStateRecoveryRequiredError(path.replaceAll("\\", "/"));
}

async function assertNoPendingInitialBaselineApproval(projectRoot: string, allowPrepared: boolean): Promise<void> {
  const relativeDirectory = ".research/initial-baseline-approvals/journals";
  const directory = join(projectRoot, relativeDirectory);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    recoveryRequired(relativeDirectory);
  }
  for (const entry of entries) {
    const relativePath = `${relativeDirectory}/${entry.name}`;
    const absolutePath = join(directory, entry.name);
    if (entry.isFile() && isOwnedInitialBaselineApprovalJournalTempName(entry.name)) {
      await rm(absolutePath, { force: true });
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".json")) recoveryRequired(relativePath);
    let header: z.infer<typeof JournalHeaderSchema>;
    let persisted: unknown;
    try {
      persisted = JSON.parse(await readFile(absolutePath, "utf8"));
      header = JournalHeaderSchema.parse(persisted);
    } catch {
      recoveryRequired(relativePath);
    }
    const actualKeys = Object.keys(persisted as Record<string, unknown>).sort();
    const expectedKeys = header.status === "prepared" ? preparedJournalKeys : committedJournalKeys;
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) recoveryRequired(relativePath);
    if (entry.name !== `${header.id}.json`) recoveryRequired(relativePath);
    if (header.id !== `initial_baseline_${header.planHash}`) recoveryRequired(relativePath);
    if (header.status === "prepared") {
      if (!allowPrepared) recoveryRequired(relativePath);
      continue;
    }
    const { receiptHash, ...receiptSnapshot } = header.commitReceipt;
    if (
      receiptHash !== canonicalHash(receiptSnapshot)
      || header.commitReceipt.planHash !== header.planHash
      || header.commitReceipt.requestHash !== header.requestHash
      || header.commitReceipt.candidateId !== header.candidate.id
      || header.commitReceipt.candidateHash !== header.candidate.hash
      || header.commitReceipt.manifestAfterHash !== header.manifest.afterHash
      || header.commitReceipt.baselineObjectHash !== header.baseline.objectFile.hash
      || header.commitReceipt.baselineSummaryHash !== header.baseline.summaryFile.hash
      || header.commitReceipt.auditHash !== header.auditFile.hash
    ) recoveryRequired(relativePath);
  }
}

export class PersistedProjectStateError extends Error {
  readonly code = "PROJECT_STATE_PARSE_FAILED";

  constructor(
    readonly objectType: string,
    readonly path: string
  ) {
    super(`${objectType} persisted state is invalid at ${path}`);
    this.name = "PersistedProjectStateError";
  }
}

export function parsePersistedProjectState<T>(
  objectType: string,
  path: string,
  operation: () => T
): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof PersistedProjectStateError) throw error;
    throw new PersistedProjectStateError(objectType, path.replaceAll("\\", "/"));
  }
}
