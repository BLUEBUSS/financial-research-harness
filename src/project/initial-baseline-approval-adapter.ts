import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SafeRelativePathSchema } from "../domain/schemas.js";
import { PersistedProjectStateError, parsePersistedProjectState } from "../storage/project-state-coordinator.js";
import type { InitialBaselineApprovalResult } from "./initial-baseline-approval.js";
import { parseManifest } from "./manifest.js";

export async function readInitialBaselineApprovalProjectId(projectRoot: string): Promise<string> {
  const manifestPath = join(projectRoot, "research-project.yaml");
  let content: string;
  try {
    content = await readFile(manifestPath, "utf8");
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
