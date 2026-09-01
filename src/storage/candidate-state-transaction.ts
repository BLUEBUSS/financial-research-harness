import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "../change/assessment-hash.js";
import { SafeIdentifierSchema } from "../domain/schemas.js";
import {
  atomicWriteProjectText,
  listProjectDirectory,
  readOptionalProjectText,
  readProjectText,
  removeProjectFile
} from "./project-path.js";
import { ProjectStateRecoveryRequiredError } from "./project-state-coordinator.js";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const filePointer = z.enum(["candidates/state.json", "candidates/manifest.json", "candidates/review.md"]);
const exactFile = z.object({ state: z.literal("exact"), pointer: filePointer, content: z.string(), hash: sha256 }).strict();
const missingFile = z.object({ state: z.literal("missing"), pointer: filePointer }).strict();
const beforeFile = z.discriminatedUnion("state", [exactFile, missingFile]);
const afterFile = z.object({ pointer: filePointer, content: z.string(), hash: sha256 }).strict();
const fileSet = <T extends z.ZodTypeAny>(schema: T) => z.object({ state: schema, manifest: schema, view: schema }).strict();
const CandidateStateTransactionPlanSchema = z.object({
  kind: z.literal("candidate-state-transaction"),
  version: z.literal(1),
  id: SafeIdentifierSchema,
  projectId: SafeIdentifierSchema,
  operationId: SafeIdentifierSchema,
  planHash: sha256,
  before: fileSet(beforeFile),
  after: fileSet(afterFile)
}).strict();
const PreparedCandidateStateTransactionSchema = CandidateStateTransactionPlanSchema.safeExtend({ status: z.literal("prepared") }).strict();
const CandidateStateCommitReceiptSchema = z.object({
  kind: z.literal("candidate-state-commit-receipt"),
  version: z.literal(1),
  status: z.literal("committed"),
  planHash: sha256,
  afterStateHash: sha256,
  afterManifestHash: sha256,
  afterViewHash: sha256,
  receiptHash: sha256
}).strict();
const CommittedCandidateStateTransactionSchema = CandidateStateTransactionPlanSchema.safeExtend({
  status: z.literal("committed"),
  receipt: CandidateStateCommitReceiptSchema
}).strict();
const CandidateStateTransactionSchema = z.discriminatedUnion("status", [
  PreparedCandidateStateTransactionSchema,
  CommittedCandidateStateTransactionSchema
]);

export type CandidateStateTransactionStage = "journal_prepared" | "state_written" | "manifest_written" | "view_written" | "journal_committed";
export interface CandidateStateContents { state: string; manifest: string; view: string }
type CandidateStateTransaction = z.infer<typeof CandidateStateTransactionSchema>;
type PreparedCandidateStateTransaction = z.infer<typeof PreparedCandidateStateTransactionSchema>;
type CandidateStateTransactionPlan = z.infer<typeof CandidateStateTransactionPlanSchema>;

const TRANSACTION_DIRECTORY = ".research/candidates/transactions";
const MAX_TRANSACTION_BYTES = 256 * 1024 * 1024;
const MAX_HISTORY = 20_000;

function hashText(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function planSnapshot(value: Pick<CandidateStateTransactionPlan, "kind" | "version" | "projectId" | "operationId" | "before" | "after">) {
  return { kind: value.kind, version: value.version, projectId: value.projectId, operationId: value.operationId, before: value.before, after: value.after };
}

function planHash(value: Parameters<typeof planSnapshot>[0]): string {
  return createHash("sha256").update(canonicalJson(planSnapshot(value)), "utf8").digest("hex");
}

function receiptSnapshot(journal: CandidateStateTransactionPlan) {
  return {
    kind: "candidate-state-commit-receipt" as const,
    version: 1 as const,
    status: "committed" as const,
    planHash: journal.planHash,
    afterStateHash: journal.after.state.hash,
    afterManifestHash: journal.after.manifest.hash,
    afterViewHash: journal.after.view.hash
  };
}

function receipt(journal: CandidateStateTransactionPlan) {
  const snapshot = receiptSnapshot(journal);
  return CandidateStateCommitReceiptSchema.parse({
    ...snapshot,
    receiptHash: createHash("sha256").update(canonicalJson(snapshot), "utf8").digest("hex")
  });
}

function assertFileHash(file: { content: string; hash: string }): void {
  if (hashText(file.content) !== file.hash) throw new Error("candidate state transaction file hash mismatch");
}

function assertTransaction(input: unknown, fileName: string): CandidateStateTransaction {
  const journal = CandidateStateTransactionSchema.parse(input);
  for (const file of Object.values(journal.before)) if (file.state === "exact") assertFileHash(file);
  for (const file of Object.values(journal.after)) assertFileHash(file);
  if (journal.planHash !== planHash(journal)) throw new Error("candidate state transaction plan hash mismatch");
  const expectedId = `candidate_state_${journal.operationId}_${journal.planHash}`;
  if (journal.id !== expectedId || fileName !== `${expectedId}.json`) throw new Error("candidate state transaction identity mismatch");
  if (journal.status === "committed") {
    const expectedReceipt = receipt(journal);
    if (canonicalJson(journal.receipt) !== canonicalJson(expectedReceipt)) throw new Error("candidate state transaction receipt mismatch");
  }
  return journal;
}

function transactionPointer(id: string): string {
  return `${TRANSACTION_DIRECTORY}/${id}.json`;
}

function recovery(path = TRANSACTION_DIRECTORY): never {
  throw new ProjectStateRecoveryRequiredError(path);
}

async function scanTransactions(projectRoot: string, projectId: string): Promise<{ active?: CandidateStateTransaction }> {
  let entries;
  try {
    entries = await listProjectDirectory({ projectRoot, pointer: TRANSACTION_DIRECTORY, allowMissing: true });
  } catch {
    return recovery(TRANSACTION_DIRECTORY);
  }
  if (entries.length > MAX_HISTORY) recovery(TRANSACTION_DIRECTORY);
  if (entries.length > 1) recovery(TRANSACTION_DIRECTORY);
  let active: CandidateStateTransaction | undefined;
  for (const entry of entries) {
    const pointer = `${TRANSACTION_DIRECTORY}/${entry.name}`;
    if (!entry.isFile() || !/^candidate_state_[A-Za-z0-9._-]+_[0-9a-f]{64}\.json$/.test(entry.name)) recovery(pointer);
    try {
      const journal = assertTransaction(JSON.parse(await readProjectText({ projectRoot, pointer, maxBytes: MAX_TRANSACTION_BYTES })), entry.name);
      if (journal.projectId !== projectId) recovery(pointer);
      active = journal;
    } catch (error) {
      if (error instanceof ProjectStateRecoveryRequiredError) throw error;
      recovery(pointer);
    }
  }
  return active ? { active } : {};
}

async function currentFile(projectRoot: string, pointer: string): Promise<string | undefined> {
  return readOptionalProjectText({ projectRoot, pointer, maxBytes: MAX_TRANSACTION_BYTES });
}

function matchesBefore(content: string | undefined, before: z.infer<typeof beforeFile>): boolean {
  return before.state === "missing" ? content === undefined : content === before.content && hashText(content) === before.hash;
}

function matchesAfter(content: string | undefined, after: z.infer<typeof afterFile>): boolean {
  return content === after.content && hashText(content) === after.hash;
}

async function recoverPrepared(
  projectRoot: string,
  journal: PreparedCandidateStateTransaction,
  onStage?: (stage: CandidateStateTransactionStage) => Promise<void>
): Promise<void> {
  const ordered = [
    ["state", "state_written"],
    ["manifest", "manifest_written"],
    ["view", "view_written"]
  ] as const;
  for (const [key, stage] of ordered) {
    const before = journal.before[key];
    const after = journal.after[key];
    const current = await currentFile(projectRoot, after.pointer);
    if (!matchesAfter(current, after)) {
      if (!matchesBefore(current, before)) recovery(transactionPointer(journal.id));
      await atomicWriteProjectText({ projectRoot, pointer: after.pointer, content: after.content, maxBytes: MAX_TRANSACTION_BYTES });
    }
    if (!matchesAfter(await currentFile(projectRoot, after.pointer), after)) recovery(transactionPointer(journal.id));
    await onStage?.(stage);
  }
  const committed = CommittedCandidateStateTransactionSchema.parse({ ...journal, status: "committed", receipt: receipt(journal) });
  const pointer = transactionPointer(journal.id);
  await atomicWriteProjectText({ projectRoot, pointer, content: `${JSON.stringify(committed, null, 2)}\n`, maxBytes: MAX_TRANSACTION_BYTES });
  assertTransaction(JSON.parse(await readProjectText({ projectRoot, pointer, maxBytes: MAX_TRANSACTION_BYTES })), `${journal.id}.json`);
  await onStage?.("journal_committed");
  await removeProjectFile({ projectRoot, pointer });
}

export async function recoverCandidateStateTransaction(projectRoot: string, projectId: string): Promise<void> {
  const found = await scanTransactions(projectRoot, projectId);
  if (!found.active) return;
  if (found.active.status === "prepared") {
    await recoverPrepared(projectRoot, found.active);
    return;
  }
  for (const after of Object.values(found.active.after)) {
    if (!matchesAfter(await currentFile(projectRoot, after.pointer), after)) recovery(transactionPointer(found.active.id));
  }
  await removeProjectFile({ projectRoot, pointer: transactionPointer(found.active.id) });
}

function beforeFileSnapshot(pointer: z.infer<typeof filePointer>, content: string | undefined) {
  return content === undefined ? { state: "missing" as const, pointer } : { state: "exact" as const, pointer, content, hash: hashText(content) };
}

function afterFileSnapshot(pointer: z.infer<typeof filePointer>, content: string) {
  return { pointer, content, hash: hashText(content) };
}

export async function commitCandidateStateTransaction(input: {
  projectRoot: string;
  projectId: string;
  operationId: string;
  after: CandidateStateContents;
  onStage?: (stage: CandidateStateTransactionStage) => Promise<void>;
}): Promise<void> {
  SafeIdentifierSchema.parse(input.projectId);
  const operationId = SafeIdentifierSchema.parse(input.operationId);
  await recoverCandidateStateTransaction(input.projectRoot, input.projectId);
  const beforeContents = {
    state: await currentFile(input.projectRoot, "candidates/state.json"),
    manifest: await currentFile(input.projectRoot, "candidates/manifest.json"),
    view: await currentFile(input.projectRoot, "candidates/review.md")
  };
  const base = {
    kind: "candidate-state-transaction" as const,
    version: 1 as const,
    projectId: input.projectId,
    operationId,
    before: {
      state: beforeFileSnapshot("candidates/state.json", beforeContents.state),
      manifest: beforeFileSnapshot("candidates/manifest.json", beforeContents.manifest),
      view: beforeFileSnapshot("candidates/review.md", beforeContents.view)
    },
    after: {
      state: afterFileSnapshot("candidates/state.json", input.after.state),
      manifest: afterFileSnapshot("candidates/manifest.json", input.after.manifest),
      view: afterFileSnapshot("candidates/review.md", input.after.view)
    }
  };
  const hash = planHash(base);
  const id = SafeIdentifierSchema.parse(`candidate_state_${operationId}_${hash}`);
  const journal = PreparedCandidateStateTransactionSchema.parse({ ...base, status: "prepared", id, planHash: hash });
  const pointer = transactionPointer(id);
  if (await readOptionalProjectText({ projectRoot: input.projectRoot, pointer, maxBytes: MAX_TRANSACTION_BYTES }) !== undefined) recovery(pointer);
  await atomicWriteProjectText({ projectRoot: input.projectRoot, pointer, content: `${JSON.stringify(journal, null, 2)}\n`, maxBytes: MAX_TRANSACTION_BYTES });
  await input.onStage?.("journal_prepared");
  await recoverPrepared(input.projectRoot, journal, input.onStage);
}

export async function assertCandidateStateTransactionHistory(projectRoot: string, projectId: string): Promise<void> {
  const found = await scanTransactions(projectRoot, projectId);
  if (found.active) recovery(transactionPointer(found.active.id));
}
