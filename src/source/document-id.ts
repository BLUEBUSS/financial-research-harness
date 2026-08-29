import { createHash } from "node:crypto";

export function contentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function documentIdFromHash(hash: string): string {
  if (!/^[0-9a-f]{64}$/i.test(hash)) throw new Error("document hash must be a SHA-256 hex digest");
  return `doc_${hash.slice(0, 16).toLowerCase()}`;
}
