import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { SafeIdentifierSchema, SafeRelativePathSchema } from "../domain/schemas.js";

const SourceLockEntrySchema = z.object({
  sourceId: SafeIdentifierSchema,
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
    if (ids.has(source.sourceId)) {
      context.addIssue({ code: "custom", path: ["sources", index, "sourceId"], message: "source ids must be unique" });
    }
    ids.add(source.sourceId);
  });
});

export type SourceLockEntry = z.infer<typeof SourceLockEntrySchema>;
export type SourceLock = z.infer<typeof SourceLockSchema>;

export function emptySourceLock(): SourceLock {
  return { kind: "financial-research-source-lock", version: 1, sources: [] };
}

export async function readSourceLock(path: string): Promise<SourceLock> {
  try {
    return SourceLockSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return emptySourceLock();
    throw error;
  }
}

export async function writeSourceLock(path: string, lock: SourceLock): Promise<void> {
  const parsed = SourceLockSchema.parse(lock);
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  await rename(tempPath, path);
}

export async function upsertSourceLock(path: string, entry: SourceLockEntry): Promise<SourceLock> {
  const lock = await readSourceLock(path);
  const sources = lock.sources.filter((source) => source.sourceId !== entry.sourceId);
  sources.push(SourceLockEntrySchema.parse(entry));
  const next = SourceLockSchema.parse({ ...lock, sources });
  await writeSourceLock(path, next);
  return next;
}
