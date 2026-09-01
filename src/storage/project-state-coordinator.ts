import { join } from "node:path";
import { assertJournalIntegrity } from "./initial-baseline-approval-journal.js";
import {
  listProjectDirectory,
  ProjectPathIntegrityError,
  readProjectText,
  removeProjectFile,
  withProjectFileMutex
} from "./project-path.js";

export function isOwnedInitialBaselineApprovalJournalTempName(name: string): boolean {
  return /^initial_baseline_[0-9a-f]{64}\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/i.test(name);
}

export function projectStateMutexPath(projectRoot: string): string {
  return join(projectRoot, ".research", "project-state.mutex");
}

// Production domain writes take this project mutex before any subsystem mutex.
// Never call either coordinator while already holding the same project mutex.
function withCoordinatedProjectState<T>(projectRoot: string, operation: () => Promise<T>, allowPrepared: boolean): Promise<T> {
  return withProjectFileMutex(projectRoot, ".research/project-state.mutex", async () => {
    await assertNoPendingInitialBaselineApproval(projectRoot, allowPrepared);
    return operation();
  });
}

export function withProjectStateMutex<T>(projectRoot: string, operation: () => Promise<T>): Promise<T> {
  return withCoordinatedProjectState(projectRoot, operation, false);
}

export function withInitialBaselineApprovalRecoveryMutex<T>(projectRoot: string, operation: () => Promise<T>): Promise<T> {
  return withCoordinatedProjectState(projectRoot, operation, true);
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
  let entries;
  try {
    entries = await listProjectDirectory({ projectRoot, pointer: relativeDirectory, allowMissing: true });
  } catch (error) {
    if (error instanceof ProjectPathIntegrityError) throw error;
    recoveryRequired(relativeDirectory);
  }
  for (const entry of entries) {
    const relativePath = `${relativeDirectory}/${entry.name}`;
    if (entry.isFile() && isOwnedInitialBaselineApprovalJournalTempName(entry.name)) {
      await removeProjectFile({ projectRoot, pointer: relativePath, allowMissing: true });
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".json")) recoveryRequired(relativePath);
    let journal;
    try {
      journal = assertJournalIntegrity(JSON.parse(await readProjectText({ projectRoot, pointer: relativePath, maxBytes: 16 * 1024 * 1024 })), entry.name);
    } catch {
      recoveryRequired(relativePath);
    }
    if (journal.status === "prepared") {
      if (!allowPrepared) recoveryRequired(relativePath);
    }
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
