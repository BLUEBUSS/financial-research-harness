import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { SourceClassSchema, SourceDocumentSchema, type SourceDocument } from "../domain/schemas.js";
import { contentHash, documentIdFromHash } from "./document-id.js";

const sourceDirectories: Record<SourceDocument["sourceClass"], string> = {
  primary: "sources/official",
  verified_external: "sources/external",
  external_signal: "sources/external",
  user_material: "sources/user/uploads"
};

function toProtocolPath(path: string): string {
  return path.split("\\").join("/");
}

function safeFileName(inputPath: string): string {
  const fileName = basename(inputPath);
  if (!fileName || fileName === "." || fileName === "..") {
    throw new Error("source filename is not safe");
  }
  const sanitized = fileName.replace(/[^A-Za-z0-9._-]+/g, "_");
  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error("source filename is not safe");
  }
  return sanitized;
}

async function existingMetadata(path: string): Promise<SourceDocument | undefined> {
  try {
    return SourceDocumentSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeMetadata(path: string, document: SourceDocument): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  try {
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export interface ImportSourceDocumentInput {
  projectRoot: string;
  inputPath: string;
  sourceClass: SourceDocument["sourceClass"];
  publisher: string;
  sourceUrl?: string;
  publishedAt?: string;
  upstreamSourceId?: string;
  now?: string;
}

export async function importSourceDocument(input: ImportSourceDocumentInput): Promise<SourceDocument> {
  const sourceClass = SourceClassSchema.parse(input.sourceClass);
  const projectRoot = resolve(input.projectRoot);
  const bytes = await readFile(input.inputPath);
  const hash = contentHash(bytes);
  const id = documentIdFromHash(hash);
  const metadataPath = join(projectRoot, "extracted", "documents", id, "metadata.json");
  const existing = await existingMetadata(metadataPath);
  if (existing) return existing;

  const originalPath = join(sourceDirectories[sourceClass], id, safeFileName(input.inputPath));
  const document: SourceDocument = SourceDocumentSchema.parse({
    id,
    title: safeFileName(input.inputPath),
    sourceClass,
    publisher: input.publisher,
    sourceUrl: input.sourceUrl,
    publishedAt: input.publishedAt,
    observedAt: input.now ?? new Date().toISOString(),
    originalPath: toProtocolPath(originalPath),
    extractedPath: toProtocolPath(relative(projectRoot, metadataPath)),
    contentHash: hash,
    upstreamSourceId: input.upstreamSourceId,
    parseStatus: "pending"
  });

  const originalAbsolutePath = join(projectRoot, originalPath);
  await mkdir(join(projectRoot, sourceDirectories[sourceClass], id), { recursive: true });
  await mkdir(join(projectRoot, "extracted", "documents", id), { recursive: true });
  await writeFile(originalAbsolutePath, bytes, { flag: "wx" });
  await writeMetadata(metadataPath, document);
  return document;
}
