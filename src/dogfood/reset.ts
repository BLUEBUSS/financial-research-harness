import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readPreparedFacts } from "../change/prepare-deltas.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import { parseManifest } from "../project/manifest.js";
import { withFileMutex } from "../storage/file-mutex.js";
import { atomicWriteText } from "../storage/atomic-write.js";
import { readDogfoodCheckpoint } from "./run.js";

const ResetInputSchema = z.object({
  projectRoot: z.string().min(1),
  window: z.enum(["baseline", "update"]),
  reason: z.string().trim().min(1),
  reviewer: z.string().trim().min(1).default("local_user"),
  now: z.string().min(1).optional()
}).strict();

export interface DogfoodResetResult {
  status: "archived" | "nothing_to_reset";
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
    if (checkpoint.candidateIds.length > 0) throw new Error("cannot reset a checkpoint that references candidates");
    const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
    if (manifest.acceptedBaselineId) throw new Error("cannot reset a project with an accepted baseline");
    const candidateStore = new CandidateStore({ root: projectRoot, projectId: manifest.id });
    const candidates = await candidateStore.list();
    if (candidates.length > 0) throw new Error("cannot reset a project with candidate state");
    const facts = await readPreparedFacts(projectRoot);
    if (facts.facts.length > 0) throw new Error("cannot reset a project with promoted Facts");

    const activePath = join(projectRoot, ".research", "dogfood", `${parsedInput.window}.checkpoint.json`);
    const archiveDirectory = join(projectRoot, ".research", "dogfood", "archive");
    await mkdir(archiveDirectory, { recursive: true });
    const archivePath = join(archiveDirectory, `${parsedInput.window}-${checkpoint.checkpointHash}.checkpoint.json`);
    await rename(activePath, archivePath);
    const auditPath = join(archiveDirectory, `${parsedInput.window}-${checkpoint.checkpointHash}.audit.json`);
    await atomicWriteText(auditPath, `${JSON.stringify({ kind: "financial-research-dogfood-reset", version: 1, window: parsedInput.window, checkpointHash: checkpoint.checkpointHash, reason: parsedInput.reason, reviewer: parsedInput.reviewer, archivedAt: parsedInput.now ?? new Date().toISOString(), archivePath: archivePath.replaceAll("\\", "/") }, null, 2)}\n`);
    return { status: "archived", window: parsedInput.window, archivePath, auditPath, checkpointHash: checkpoint.checkpointHash };
  });
}
