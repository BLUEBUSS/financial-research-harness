import { join } from "node:path";
import { withFileMutex } from "./file-mutex.js";

export function projectStateMutexPath(projectRoot: string): string {
  return join(projectRoot, ".research", "project-state.mutex");
}

// Production domain writes take this project mutex before any subsystem mutex.
export function withProjectStateMutex<T>(projectRoot: string, operation: () => Promise<T>): Promise<T> {
  return withFileMutex(projectStateMutexPath(projectRoot), operation);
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
