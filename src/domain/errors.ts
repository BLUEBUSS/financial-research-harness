import { SafeRelativePathSchema } from "./schemas.js";

export class StaleStateError extends Error {
  readonly code = "STALE_STATE";

  constructor(readonly pointer: string) {
    const safePointer = SafeRelativePathSchema.parse(pointer.replaceAll("\\", "/"));
    super(`Persisted state is stale at ${safePointer}`);
    this.name = "StaleStateError";
    this.pointer = safePointer;
  }
}
