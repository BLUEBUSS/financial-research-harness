import { createHash } from "node:crypto";
import type { ImpactAssessment } from "../domain/types.js";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, entry]) => [key, canonicalize(entry)])
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function hashImpactAssessment(assessment: unknown): string {
  if (!assessment || typeof assessment !== "object") throw new Error("assessment must be an object");
  const { outputHash: _ignored, ...withoutHash } = assessment as Record<string, unknown>;
  return createHash("sha256").update(canonicalJson(withoutHash)).digest("hex");
}
