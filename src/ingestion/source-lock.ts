import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SafeIdentifierSchema, SafeRelativePathSchema } from "../domain/schemas.js";

const WindowsSourceIdSchema = SafeIdentifierSchema.refine((value) => {
  if (/[. ]$/.test(value)) return false;
  const stem = value.split(".", 1)[0]!.toUpperCase();
  return !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem);
}, "source id must be safe on Windows");

const SourceLockEntrySchema = z.object({
  sourceId: WindowsSourceIdSchema,
  requestedUrl: z.string().url(),
  finalUrl: z.string().url(),
  observedAt: z.string().min(1),
  mediaType: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/i),
  etag: z.string().optional(),
  lastModified: z.string().optional(),
  originalPath: SafeRelativePathSchema
}).strict();

export const SourceLockSchema = z.object({
  kind: z.literal("financial-research-source-lock"),
  version: z.literal(1),
  sources: z.array(SourceLockEntrySchema)
}).strict().superRefine((lock, context) => {
  const ids = new Set<string>();
  lock.sources.forEach((source, index) => {
    const canonicalId = source.sourceId.toLowerCase();
    if (ids.has(canonicalId)) {
      context.addIssue({ code: "custom", path: ["sources", index, "sourceId"], message: "source ids must be unique" });
    }
    ids.add(canonicalId);
  });
});

export type SourceLockEntry = z.infer<typeof SourceLockEntrySchema>;
export type SourceLock = z.infer<typeof SourceLockSchema>;

export function emptySourceLock(): SourceLock {
  return { kind: "financial-research-source-lock", version: 1, sources: [] };
}

function canonicalEntry(entry: SourceLockEntry): Omit<SourceLockEntry, "observedAt"> {
  const { observedAt: _observedAt, ...identity } = entry;
  return identity;
}

async function withSourceLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const mutexPath = `${path}.mutex`;
  await mkdir(dirname(path), { recursive: true });
  const deadline = Date.now() + 10_000;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  while (!handle) {
    try {
      handle = await open(mutexPath, "wx");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || Date.now() >= deadline) throw error;
      await delay(10);
    }
  }
  try {
    return await operation();
  } finally {
    await handle.close();
    await rm(mutexPath, { force: true });
  }
}

export async function readSourceLock(path: string): Promise<SourceLock> {
  try {
    return SourceLockSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return emptySourceLock();
    throw error;
  }
}

async function writeSourceLockUnlocked(path: string, lock: SourceLock): Promise<void> {
  const parsed = SourceLockSchema.parse(lock);
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  try {
    await rename(tempPath, path);
  } finally {
    await rm(tempPath, { force: true });
  }
}

export async function writeSourceLock(path: string, lock: SourceLock): Promise<void> {
  const validated = SourceLockSchema.parse(lock);
  await withSourceLock(path, async () => {
    const existing = await readSourceLock(path);
    for (const source of existing.sources) {
      const replacement = validated.sources.find((candidate) => candidate.sourceId === source.sourceId);
      if (!replacement || !isDeepStrictEqual(canonicalEntry(source), canonicalEntry(replacement))) {
        throw new Error(`source lock entry ${source.sourceId} is immutable and cannot be replaced`);
      }
    }
    await writeSourceLockUnlocked(path, validated);
  });
}

export async function upsertSourceLock(path: string, entry: SourceLockEntry): Promise<SourceLock> {
  const validated = SourceLockEntrySchema.parse(entry);
  return withSourceLock(path, async () => {
    const lock = await readSourceLock(path);
    const existing = lock.sources.find((source) => source.sourceId === validated.sourceId);
    if (existing) {
      if (isDeepStrictEqual(canonicalEntry(existing), canonicalEntry(validated))) return lock;
      throw new Error(`source lock entry ${validated.sourceId} is immutable and cannot be replaced`);
    }
    const next = SourceLockSchema.parse({ ...lock, sources: [...lock.sources, validated] });
    await writeSourceLockUnlocked(path, next);
    return next;
  });
}
