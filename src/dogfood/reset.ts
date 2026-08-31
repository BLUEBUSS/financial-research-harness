import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readPreparedFacts } from "../change/prepare-deltas.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import { parseManifest } from "../project/manifest.js";
import { withFileMutex } from "../storage/file-mutex.js";
import { atomicWriteText } from "../storage/atomic-write.js";
import { replaceWithRetry } from "../storage/atomic-write.js";
import { readDogfoodCheckpoint } from "./run.js";

const ResetInputSchema = z.object({
  projectRoot: z.string().min(1),
  window: z.enum(["baseline", "update"]),
  reason: z.string().trim().min(1),
  reviewer: z.string().trim().min(1).default("local_user"),
  archivePendingCandidates: z.boolean().default(false),
  now: z.string().min(1).optional()
}).strict();

export interface DogfoodResetResult {
  status: "archived" | "already_archived" | "nothing_to_reset";
  window: "baseline" | "update";
  archivePath?: string;
  auditPath?: string;
  checkpointHash?: string;
}

export async function resetDogfood(input: z.input<typeof ResetInputSchema>): Promise<DogfoodResetResult> {
  const parsedInput = ResetInputSchema.parse(input);
  const projectRoot = parsedInput.projectRoot;
  const mutexPath = join(projectRoot, ".research", "dogfood", "checkpoint.mutex");
  return withFileMutex(mutexPath, async () => {
    const checkpoint = await readDogfoodCheckpoint(projectRoot, parsedInput.window);
    if (!checkpoint) return { status: "nothing_to_reset", window: parsedInput.window };
    const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
    if (manifest.acceptedBaselineId) throw new Error("cannot reset a project with an accepted baseline");
    const facts = await readPreparedFacts(projectRoot);
    if (facts.issues.length > 0) throw new Error("cannot reset a project with Facts integrity or parse issues");
    if (facts.facts.length > 0) throw new Error("cannot reset a project with promoted Facts");
    const candidateStore = new CandidateStore({ root: projectRoot, projectId: manifest.id });
    const lifecycle = await candidateStore.lifecycleSummary();
    if (checkpoint.candidateIds.length > 0 && !parsedInput.archivePendingCandidates) throw new Error("cannot reset a checkpoint that references candidates");
    if (lifecycle.candidateCount > 0 || lifecycle.reviewEventCount > 0 || lifecycle.promotedCount > 0) {
      if (!parsedInput.archivePendingCandidates || checkpoint.candidateIds.length === 0) throw new Error("cannot reset a project with candidate lifecycle state");
      const activeCandidates = await candidateStore.list();
      const ids = new Set(checkpoint.candidateIds);
      if (activeCandidates.length !== ids.size || activeCandidates.some((candidate) => !ids.has(candidate.id))) throw new Error("archive flag must cover every active candidate");
      await candidateStore.archivePending({ ids: checkpoint.candidateIds, reason: parsedInput.reason, reviewer: parsedInput.reviewer, now: parsedInput.now });
      const remaining = await candidateStore.lifecycleSummary();
      if (remaining.candidateCount > 0 || remaining.reviewEventCount > 0 || remaining.promotedCount > 0) throw new Error("candidate lifecycle state remains after archive");
    }

    const activePath = join(projectRoot, ".research", "dogfood", `${parsedInput.window}.checkpoint.json`);
    const archiveDirectory = join(projectRoot, ".research", "dogfood", "archive");
    await mkdir(archiveDirectory, { recursive: true });
    const archivePath = join(archiveDirectory, `${parsedInput.window}-${checkpoint.checkpointHash}.checkpoint.json`);
    try {
      const existingArchive = await readFile(archivePath, "utf8");
      const active = await readFile(activePath, "utf8");
      if (existingArchive === active) return { status: "already_archived", window: parsedInput.window, archivePath, checkpointHash: checkpoint.checkpointHash };
      throw new Error("archive destination exists with different content; refusing overwrite");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await replaceWithRetry(activePath, archivePath);
    const auditPath = join(archiveDirectory, `${parsedInput.window}-${checkpoint.checkpointHash}.audit.json`);
    await atomicWriteText(auditPath, `${JSON.stringify({ kind: "financial-research-dogfood-reset", version: 1, window: parsedInput.window, checkpointHash: checkpoint.checkpointHash, reason: parsedInput.reason, reviewer: parsedInput.reviewer, archivedAt: parsedInput.now ?? new Date().toISOString(), archivePath: archivePath.replaceAll("\\", "/") }, null, 2)}\n`);
    return { status: "archived", window: parsedInput.window, archivePath, auditPath, checkpointHash: checkpoint.checkpointHash };
  });
}
