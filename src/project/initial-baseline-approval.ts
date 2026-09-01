import { join, relative, resolve } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { canonicalJson } from "../change/assessment-hash.js";
import {
  BaselineCandidateSchema,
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
import {
  ClaimJournalEntrySchema,
  ClaimSnapshotSchema,
  CommitReceiptSchema,
  CommitReceiptSnapshotSchema,
  CommittedInitialBaselineApprovalJournalSchema,
  PreparedInitialBaselineApprovalJournalSchema,
  StrictBaselineSchema,
  StrictClaimSchema,
  assertJournalIntegrity,
  hashClaimSnapshot,
  hashRequest,
  hashText,
  planHash,
  receiptHash,
  type ClaimJournalEntry,
  type CommittedInitialBaselineApprovalJournal,
  type InitialBaselineApprovalJournal,
  type PreparedInitialBaselineApprovalJournal,
  type StoredFilePlan
} from "../storage/initial-baseline-approval-journal.js";
import { parseMarkdownObject, serializeMarkdownObject } from "../storage/markdown-object.js";
import {
  isOwnedInitialBaselineApprovalJournalTempName,
  PersistedProjectStateError,
  ProjectStateRecoveryRequiredError,
  parsePersistedProjectState,
  withInitialBaselineApprovalRecoveryMutex
} from "../storage/project-state-coordinator.js";
import { ProjectManifestSchema } from "./manifest.js";
import {
  hashBaselineCandidate,
  preflightInitialBaselineApproval,
  readCurrentProjectSnapshot
} from "./baseline-candidate.js";
import { StaleStateError } from "../domain/errors.js";
import {
  atomicWriteProjectText,
  listProjectDirectory,
  ProjectPathIntegrityError,
  readOptionalProjectText,
  readProjectText,
  removeProjectFile,
  withProjectFileMutex
} from "../storage/project-path.js";

export type InitialBaselineApprovalStage =
  | "journal_prepared"
  | "first_claim_replaced"
  | "baseline_written"
  | "before_manifest_commit"
  | "manifest_committed";

export function compareApprovalClaimIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function asRecoveryRequired<T>(
  path: string,
  operation: () => Promise<T>,
  preserve?: (error: unknown) => boolean
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (
      preserve?.(error)
      || error instanceof ProjectStateRecoveryRequiredError
      || error instanceof PersistedProjectStateError
      || error instanceof ProjectPathIntegrityError
    ) {
      throw error;
    }
    throw new ProjectStateRecoveryRequiredError(SafeRelativePathSchema.parse(path));
  }
}

function journalRecoveryPath(projectRoot: string, journalPath: string): string {
  return SafeRelativePathSchema.parse(relative(resolve(projectRoot), resolve(journalPath)).replaceAll("\\", "/"));
}

export interface InitialBaselineApprovalResult {
  approvalId: string;
  audit: InitialBaselineApprovalAudit;
  baseline: Baseline;
  manifestPath: string;
  journalPath: string;
  auditPath: string;
}

const StrictManifestSchema = ProjectManifestSchema.strict();

async function readOptionalText(projectRoot: string, pointer: string): Promise<string | undefined> {
  return readOptionalProjectText({ projectRoot, pointer, maxBytes: 16 * 1024 * 1024 });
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

function claimSnapshotFromText(content: string): { object: Claim; body: string } {
  const parsed = parseMarkdownObject(content, StrictClaimSchema);
  return ClaimSnapshotSchema.parse(parsed);
}

async function readClaimJournalState(
  projectRoot: string,
  entry: ClaimJournalEntry
): Promise<"before" | "after"> {
  const content = await readProjectText({ projectRoot, pointer: entry.path, maxBytes: 16 * 1024 * 1024 });
  const snapshot = parsePersistedProjectState("Claim", entry.path, () => claimSnapshotFromText(content));
  if (snapshot.object.id !== entry.claimId) throw new StaleStateError(entry.path);
  const hash = hashClaimSnapshot(snapshot);
  if (hash === entry.beforeHash) return "before";
  if (hash === entry.afterHash) return "after";
  throw new StaleStateError(entry.path);
}

async function validateJournalProjectState(projectRoot: string, journal: InitialBaselineApprovalJournal): Promise<{
  claimStates: Map<string, "before" | "after">;
  baselineObjectState: "missing" | "exact";
  baselineSummaryState: "missing" | "exact";
  auditState: "missing" | "exact";
  manifestState: "before" | "after";
}> {
  const candidateText = await readProjectText({ projectRoot, pointer: journal.candidate.path, maxBytes: 16 * 1024 * 1024 });
  const candidate = parsePersistedProjectState("BaselineCandidate", journal.candidate.path, () => BaselineCandidateSchema.parse(JSON.parse(candidateText)));
  if (candidate.id !== journal.candidate.id || candidate.candidateHash !== journal.candidate.hash || hashBaselineCandidate(candidate) !== journal.candidate.hash) {
    throw new StaleStateError(journal.candidate.path);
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
    await readOptionalText(projectRoot, journal.baseline.objectFile.path),
    journal.baseline.objectFile
  );
  const baselineSummaryState = assertExactFileState(
    await readOptionalText(projectRoot, journal.baseline.summaryFile.path),
    journal.baseline.summaryFile
  );
  const auditState = assertExactFileState(
    await readOptionalText(projectRoot, journal.auditFile.path),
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

  const manifestContent = await readProjectText({ projectRoot, pointer: journal.manifest.path, maxBytes: 16 * 1024 * 1024 });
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
  const written = await atomicWriteProjectText({ projectRoot, pointer: plan.path, content: plan.content, maxBytes: 16 * 1024 * 1024 });
  if (written.contentHash !== plan.hash) throw new ProjectPathIntegrityError(plan.path);
}

async function ensurePlannedFile(projectRoot: string, plan: StoredFilePlan): Promise<void> {
  const current = assertExactFileState(await readOptionalText(projectRoot, plan.path), plan);
  if (current === "missing") await writePlannedFile(projectRoot, plan);
  if (assertExactFileState(await readOptionalText(projectRoot, plan.path), plan) !== "exact") {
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
  await atomicWriteProjectText({ projectRoot, pointer: journalRecoveryPath(projectRoot, journalPath), content: `${JSON.stringify(committed, null, 2)}\n`, maxBytes: 16 * 1024 * 1024 });
  return resultFromJournal(projectRoot, journalPath, committed);
}

async function validateCommittedApprovalRecords(
  projectRoot: string,
  journal: CommittedInitialBaselineApprovalJournal
): Promise<void> {
  const baselineObjectContent = await readOptionalText(projectRoot, journal.baseline.objectFile.path);
  const baselineSummaryContent = await readOptionalText(projectRoot, journal.baseline.summaryFile.path);
  const auditContent = await readOptionalText(projectRoot, journal.auditFile.path);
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
      await atomicWriteProjectText({ projectRoot, pointer: entry.path, content: serializeMarkdownObject(entry.after.object, entry.after.body), maxBytes: 16 * 1024 * 1024 });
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
  await atomicWriteProjectText({ projectRoot, pointer: journal.manifest.path, content: journal.manifest.afterContent, maxBytes: 16 * 1024 * 1024 });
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
      beforeHash: hashClaimSnapshot(before),
      afterHash: hashClaimSnapshot(after)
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
  cleanupOwnedTemps?: boolean;
}): Promise<{ journalPath: string; journal: InitialBaselineApprovalJournal } | undefined> {
  const directoryPointer = ".research/initial-baseline-approvals/journals";
  const entries = await listProjectDirectory({ projectRoot: input.projectRoot, pointer: directoryPointer, allowMissing: true });
  const prepared: Array<{ journalPath: string; journal: InitialBaselineApprovalJournal }> = [];
  const committedMatches: Array<{ journalPath: string; journal: InitialBaselineApprovalJournal }> = [];
  for (const entry of [...entries].sort((left, right) => compareApprovalClaimIds(left.name, right.name))) {
    const entryPointer = `${directoryPointer}/${entry.name}`;
    const ownedAtomicTemp = isOwnedInitialBaselineApprovalJournalTempName(entry.name);
    if (entry.isFile() && ownedAtomicTemp) {
      if (input.cleanupOwnedTemps === false) throw new ProjectStateRecoveryRequiredError(entryPointer);
      await removeProjectFile({ projectRoot: input.projectRoot, pointer: entryPointer, allowMissing: true });
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      throw new Error(`unexpected initial baseline approval journal directory entry ${entry.name}`);
    }
    const journalPath = absolute(input.projectRoot, entryPointer);
    const journalContent = await readProjectText({ projectRoot: input.projectRoot, pointer: entryPointer, maxBytes: 16 * 1024 * 1024 });
    const journal = parsePersistedProjectState("InitialBaselineApprovalJournal", entryPointer, () => assertJournalIntegrity(JSON.parse(journalContent), entry.name));
    const located = { journalPath, journal };
    if (journal.status === "prepared") prepared.push(located);
    else if (journal.requestHash === input.requestHash) committedMatches.push(located);
  }
  if (prepared.length > 1) {
    throw new ProjectStateRecoveryRequiredError(".research/initial-baseline-approvals/journals");
  }
  const pending = prepared[0];
  if (pending) {
    if (
      pending.journal.requestHash !== input.requestHash
      || canonicalJson(pending.journal.request) !== canonicalJson(input.request)
      || pending.journal.candidate.id !== input.candidateId
    ) {
      throw new ProjectStateRecoveryRequiredError(journalRecoveryPath(input.projectRoot, pending.journalPath));
    }
    return pending;
  }
  if (committedMatches.length > 1) {
    throw new ProjectStateRecoveryRequiredError(".research/initial-baseline-approvals/journals");
  }
  const match = committedMatches[0];
  if (!match) return undefined;
  if (canonicalJson(match.journal.request) !== canonicalJson(input.request) || match.journal.candidate.id !== input.candidateId) {
    throw new Error("initial baseline approval request does not match the existing recovery journal");
  }
  return match;
}

export interface InitialBaselineConsoleRecoveryAuthorization {
  kind: "initial-baseline-console-recovery-authorization";
  projectId: string;
  candidateId: string;
  candidateHash: string;
  requestHash: string;
  journalId: string;
  journalPointer: string;
}

export async function preflightInitialBaselineRecoveryForConsole(input: {
  projectRoot: string;
  candidateId: string;
  request: unknown;
}): Promise<InitialBaselineConsoleRecoveryAuthorization> {
  return withProjectFileMutex(input.projectRoot, ".research/project-state.mutex", async () => {
    const candidateId = PortableFileIdentifierSchema.parse(input.candidateId);
    const request = InitialBaselineApprovalRequestSchema.parse(input.request);
    const requestDigest = hashRequest(request);
    const found = await asRecoveryRequired(
      ".research/initial-baseline-approvals/journals",
      () => findJournalForRequest({ projectRoot: input.projectRoot, requestHash: requestDigest, request, candidateId, cleanupOwnedTemps: false })
    );
    if (!found || found.journal.status !== "prepared") throw new ProjectStateRecoveryRequiredError(".research/initial-baseline-approvals/journals");
    await asRecoveryRequired(journalRecoveryPath(input.projectRoot, found.journalPath), () => validateJournalProjectState(input.projectRoot, found.journal));
    return {
      kind: "initial-baseline-console-recovery-authorization",
      projectId: request.projectId,
      candidateId,
      candidateHash: found.journal.candidate.hash,
      requestHash: requestDigest,
      journalId: found.journal.id,
      journalPointer: journalRecoveryPath(input.projectRoot, found.journalPath)
    };
  });
}

async function recoverJournal(input: {
  projectRoot: string;
  journalPath: string;
  journal: InitialBaselineApprovalJournal;
  onStage?: (
    stage: InitialBaselineApprovalStage,
    context: { journalPath: string }
  ) => Promise<void>;
}): Promise<InitialBaselineApprovalResult> {
  let didInjectError = false;
  let injectedError: unknown;
  const trackedOnStage = input.onStage
    ? async (stage: InitialBaselineApprovalStage, context: { journalPath: string }) => {
      try {
        await input.onStage!(stage, context);
      } catch (error) {
        didInjectError = true;
        injectedError = error;
        throw error;
      }
    }
    : undefined;
  return asRecoveryRequired(
    journalRecoveryPath(input.projectRoot, input.journalPath),
    () => recoverForward(input.projectRoot, input.journalPath, input.journal, trackedOnStage),
    (error) => didInjectError && error === injectedError
  );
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
  return withInitialBaselineApprovalRecoveryMutex(input.projectRoot, async () => {
    const candidateId = PortableFileIdentifierSchema.parse(input.candidateId);
    const request = InitialBaselineApprovalRequestSchema.parse(input.request);
    const requestHash = hashRequest(request);
    const journalDirectory = ".research/initial-baseline-approvals/journals";
    const existing = await asRecoveryRequired(journalDirectory, () => findJournalForRequest({ projectRoot: input.projectRoot, requestHash, request, candidateId }));
    if (existing) return recoverJournal({ projectRoot: input.projectRoot, ...existing, onStage: input.onStage });

    const preflight = await preflightInitialBaselineApproval({
      projectRoot: input.projectRoot,
      candidateId,
      request
    });
    const manifestContent = await readProjectText({ projectRoot: input.projectRoot, pointer: "research-project.yaml", maxBytes: 16 * 1024 * 1024 });
    const journal = buildPreparedJournal({
      candidate: preflight.candidate,
      request: preflight.request,
      claims: preflight.claims,
      manifestContent,
      approvedAt: input.now ?? new Date().toISOString()
    });
    const journalPointer = `.research/initial-baseline-approvals/journals/${journal.id}.json`;
    const journalPath = absolute(input.projectRoot, journalPointer);
    await atomicWriteProjectText({ projectRoot: input.projectRoot, pointer: journalPointer, content: `${JSON.stringify(journal, null, 2)}\n`, maxBytes: 16 * 1024 * 1024 });
    await input.onStage?.("journal_prepared", { journalPath });
    return recoverJournal({ projectRoot: input.projectRoot, journalPath, journal, onStage: input.onStage });
  });
}
