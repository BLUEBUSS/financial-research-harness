import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats, Dirent } from "node:fs";
import { link, lstat, mkdir, open, opendir, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { SafeRelativePathSchema } from "../domain/schemas.js";
import { replaceWithRetry } from "./atomic-write.js";
import { BoundedFileReadError, readBoundedProjectBuffer, readBoundedProjectText } from "./bounded-file.js";
import { withFileMutex, type FileMutexOptions } from "./file-mutex.js";

export class ProjectPathIntegrityError extends Error {
  readonly code = "PROJECT_PATH_INTEGRITY_FAILED";

  constructor(readonly pointer: string) {
    super(`Project path integrity check failed at ${pointer}`);
    this.name = "ProjectPathIntegrityError";
  }
}

interface ProjectPathInput {
  projectRoot: string;
  pointer: string;
}

interface ProjectDirectoryReadInput extends ProjectPathInput {
  maxEntries?: number;
  /** Fault-injection/coordination seam used to verify path identity after the directory handle is opened. */
  onDirectoryOpened?: () => Promise<void>;
}

interface ParsedProjectPath {
  projectRoot: string;
  rootRealPath: string;
  pointer: string;
  targetPath: string;
  expectedRealPath: string;
}

const projectMutexQueues = new Map<string, Promise<void>>();

function enqueueProjectMutex<T>(keyInput: string, operation: () => Promise<T>): Promise<T> {
  const key = process.platform === "win32" ? keyInput.toLowerCase() : keyInput;
  const previous = projectMutexQueues.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  const marker = current.then(() => undefined, () => undefined);
  projectMutexQueues.set(key, marker);
  return current.finally(() => {
    if (projectMutexQueues.get(key) === marker) projectMutexQueues.delete(key);
  });
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function inside(root: string, target: string): boolean {
  const value = relative(root, target);
  return Boolean(value) && !value.startsWith("..") && !isAbsolute(value);
}

function safePointer(pointerInput: string): string {
  try {
    const pointer = SafeRelativePathSchema.parse(pointerInput.replaceAll("\\", "/"));
    if (!pointer || pointer === "." || pointer.endsWith("/") || pointer.split("/").some((segment) => !segment || segment === "." || segment === "..")) throw new Error("invalid pointer");
    return pointer;
  } catch {
    throw new ProjectPathIntegrityError("invalid-relative-pointer");
  }
}

async function parsePath(input: ProjectPathInput): Promise<ParsedProjectPath> {
  const pointer = safePointer(input.pointer);
  const projectRoot = resolve(input.projectRoot);
  let rootRealPath: string;
  try {
    rootRealPath = await realpath(projectRoot);
  } catch {
    throw new ProjectPathIntegrityError(pointer);
  }
  const targetPath = resolve(projectRoot, ...pointer.split("/"));
  const lexical = relative(projectRoot, targetPath);
  if (!lexical || lexical.startsWith("..") || isAbsolute(lexical)) throw new ProjectPathIntegrityError(pointer);
  const expectedRealPath = resolve(rootRealPath, ...pointer.split("/"));
  if (!inside(rootRealPath, expectedRealPath)) throw new ProjectPathIntegrityError(pointer);
  return { projectRoot, rootRealPath, pointer, targetPath, expectedRealPath };
}

async function verifyDirectory(path: string, expectedRealPath: string, rootRealPath: string, pointer: string): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw new ProjectPathIntegrityError(pointer);
  const actualRealPath = await realpath(path);
  if (!inside(rootRealPath, actualRealPath) || !samePath(actualRealPath, expectedRealPath)) throw new ProjectPathIntegrityError(pointer);
}

interface DirectorySnapshot {
  metadata: BigIntStats;
  realPath: string;
}

function sameDirectoryIdentity(left: BigIntStats, right: BigIntStats): boolean {
  if (left.dev !== right.dev || left.ino !== right.ino || left.size !== right.size || left.mtimeNs !== right.mtimeNs || left.ctimeNs !== right.ctimeNs) return false;
  if (left.ino === 0n && right.ino === 0n) return left.birthtimeNs === right.birthtimeNs && left.ctimeNs === right.ctimeNs;
  return true;
}

async function directorySnapshot(parsed: ParsedProjectPath): Promise<DirectorySnapshot> {
  const metadata = await lstat(parsed.targetPath, { bigint: true });
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw new ProjectPathIntegrityError(parsed.pointer);
  const realPath = await realpath(parsed.targetPath);
  if (!inside(parsed.rootRealPath, realPath) || !samePath(realPath, parsed.expectedRealPath)) throw new ProjectPathIntegrityError(parsed.pointer);
  return { metadata, realPath };
}

async function ensureDirectoryPath(parsed: ParsedProjectPath): Promise<void> {
  const segments = parsed.pointer.split("/");
  let currentPath = parsed.projectRoot;
  let expectedRealPath = parsed.rootRealPath;
  const walked: string[] = [];
  for (const segment of segments) {
    walked.push(segment);
    currentPath = resolve(currentPath, segment);
    expectedRealPath = resolve(expectedRealPath, segment);
    try {
      await verifyDirectory(currentPath, expectedRealPath, parsed.rootRealPath, walked.join("/"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error instanceof ProjectPathIntegrityError ? error : new ProjectPathIntegrityError(walked.join("/"));
      try {
        await mkdir(currentPath);
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw new ProjectPathIntegrityError(walked.join("/"));
      }
      await verifyDirectory(currentPath, expectedRealPath, parsed.rootRealPath, walked.join("/"));
    }
  }
}

async function existingRegularFile(parsed: ParsedProjectPath): Promise<"missing" | "file"> {
  try {
    const metadata = await lstat(parsed.targetPath);
    if (metadata.isSymbolicLink() || !metadata.isFile()) throw new ProjectPathIntegrityError(parsed.pointer);
    const actualRealPath = await realpath(parsed.targetPath);
    if (!inside(parsed.rootRealPath, actualRealPath) || !samePath(actualRealPath, parsed.expectedRealPath)) throw new ProjectPathIntegrityError(parsed.pointer);
    return "file";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error instanceof ProjectPathIntegrityError ? error : new ProjectPathIntegrityError(parsed.pointer);
  }
}

async function verifyParent(parsed: ParsedProjectPath): Promise<void> {
  const parentPointer = parsed.pointer.split("/").slice(0, -1).join("/");
  if (!parentPointer) return;
  const parent = await parsePath({ projectRoot: parsed.projectRoot, pointer: parentPointer });
  await verifyDirectory(parent.targetPath, parent.expectedRealPath, parent.rootRealPath, parent.pointer);
}

export async function ensureProjectDirectory(input: ProjectPathInput): Promise<string> {
  const parsed = await parsePath(input);
  await ensureDirectoryPath(parsed);
  await verifyDirectory(parsed.targetPath, parsed.expectedRealPath, parsed.rootRealPath, parsed.pointer);
  return parsed.targetPath;
}

export async function readProjectText(input: ProjectPathInput & { maxBytes: number }): Promise<string> {
  try {
    return await readBoundedProjectText({ projectRoot: input.projectRoot, pointer: safePointer(input.pointer), maxBytes: input.maxBytes });
  } catch (error) {
    if (error instanceof BoundedFileReadError && error.code === "REQUIRED_STATE_MISSING") throw error;
    if (error instanceof ProjectPathIntegrityError) throw error;
    throw new ProjectPathIntegrityError(safePointer(input.pointer));
  }
}

export async function readOptionalProjectText(input: ProjectPathInput & { maxBytes: number }): Promise<string | undefined> {
  try {
    return await readProjectText(input);
  } catch (error) {
    if (error instanceof BoundedFileReadError && error.code === "REQUIRED_STATE_MISSING") return undefined;
    throw error;
  }
}

async function readProjectDirectoryInternal(input: ProjectDirectoryReadInput & { optional: boolean }): Promise<Dirent<string>[] | undefined> {
  const parsed = await parsePath(input);
  const maxEntries = input.maxEntries ?? 100_000;
  if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) throw new ProjectPathIntegrityError(parsed.pointer);
  let directory;
  let initialSnapshotPending = true;
  try {
    const before = await directorySnapshot(parsed);
    initialSnapshotPending = false;
    directory = await opendir(parsed.targetPath, { encoding: "utf8" });
    await input.onDirectoryOpened?.();
    const entries: Dirent<string>[] = [];
    while (true) {
      const entry = await directory.read();
      if (entry === null) break;
      entries.push(entry);
      if (entries.length > maxEntries) throw new ProjectPathIntegrityError(parsed.pointer);
    }
    await directory.close();
    directory = undefined;
    const after = await directorySnapshot(parsed);
    if (!samePath(before.realPath, after.realPath) || !sameDirectoryIdentity(before.metadata, after.metadata)) throw new ProjectPathIntegrityError(parsed.pointer);
    return entries;
  } catch (error) {
    if (input.optional && initialSnapshotPending && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error instanceof ProjectPathIntegrityError ? error : new ProjectPathIntegrityError(parsed.pointer);
  } finally {
    await directory?.close().catch(() => undefined);
  }
}

export async function readProjectDirectory(input: ProjectDirectoryReadInput): Promise<Dirent<string>[]> {
  return await readProjectDirectoryInternal({ ...input, optional: false }) as Dirent<string>[];
}

export async function readOptionalProjectDirectory(input: ProjectDirectoryReadInput): Promise<Dirent<string>[] | undefined> {
  return readProjectDirectoryInternal({ ...input, optional: true });
}

export async function listProjectDirectory(input: ProjectPathInput & { allowMissing?: boolean; maxEntries?: number }): Promise<Dirent<string>[]> {
  if (input.allowMissing) return await readOptionalProjectDirectory(input) ?? [];
  return readProjectDirectory(input);
}

export async function removeProjectFile(input: ProjectPathInput & { allowMissing?: boolean }): Promise<void> {
  const parsed = await parsePath(input);
  await verifyParent(parsed);
  const state = await existingRegularFile(parsed);
  if (state === "missing") {
    if (input.allowMissing) return;
    throw new ProjectPathIntegrityError(parsed.pointer);
  }
  try {
    await rm(parsed.targetPath);
  } catch {
    throw new ProjectPathIntegrityError(parsed.pointer);
  }
  await verifyParent(parsed);
  if (await existingRegularFile(parsed) !== "missing") throw new ProjectPathIntegrityError(parsed.pointer);
}

export async function projectAbsolutePath(input: ProjectPathInput): Promise<string> {
  return (await parsePath(input)).targetPath;
}

export async function atomicWriteProjectText(input: ProjectPathInput & {
  content: string;
  maxBytes: number;
  onTemporaryWritten?: (context: { temporaryPointer: string; targetPointer: string }) => Promise<void>;
}): Promise<{ pointer: string; contentHash: string }> {
  const parsed = await parsePath(input);
  const byteLength = Buffer.byteLength(input.content, "utf8");
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0 || byteLength > input.maxBytes) throw new ProjectPathIntegrityError(parsed.pointer);
  const parentPointer = parsed.pointer.split("/").slice(0, -1).join("/");
  if (parentPointer) await ensureProjectDirectory({ projectRoot: parsed.projectRoot, pointer: parentPointer });
  await verifyParent(parsed);
  await existingRegularFile(parsed);
  const temporaryPointer = `${parsed.pointer}.${randomUUID()}.tmp`;
  const temporary = await parsePath({ projectRoot: parsed.projectRoot, pointer: temporaryPointer });
  let handle;
  try {
    await verifyParent(parsed);
    handle = await open(temporary.targetPath, "wx");
    await handle.writeFile(input.content, "utf8");
    await handle.close();
    handle = undefined;
    if (await existingRegularFile(temporary) !== "file") throw new ProjectPathIntegrityError(parsed.pointer);
    const temporaryContent = await readProjectText({ projectRoot: parsed.projectRoot, pointer: temporary.pointer, maxBytes: input.maxBytes });
    if (temporaryContent !== input.content) throw new ProjectPathIntegrityError(parsed.pointer);
    await input.onTemporaryWritten?.({ temporaryPointer: temporary.pointer, targetPointer: parsed.pointer });
    await verifyParent(parsed);
    await existingRegularFile(parsed);
    await replaceWithRetry(temporary.targetPath, parsed.targetPath);
    if (await existingRegularFile(parsed) !== "file") throw new ProjectPathIntegrityError(parsed.pointer);
    const finalContent = await readProjectText({ projectRoot: parsed.projectRoot, pointer: parsed.pointer, maxBytes: input.maxBytes });
    const contentHash = createHash("sha256").update(input.content, "utf8").digest("hex");
    if (finalContent !== input.content || createHash("sha256").update(finalContent, "utf8").digest("hex") !== contentHash) throw new ProjectPathIntegrityError(parsed.pointer);
    return { pointer: parsed.pointer, contentHash };
  } catch (error) {
    throw error instanceof ProjectPathIntegrityError ? error : new ProjectPathIntegrityError(parsed.pointer);
  } finally {
    await handle?.close().catch(() => undefined);
    try {
      await verifyParent(temporary);
      if (await existingRegularFile(temporary) === "file") await rm(temporary.targetPath);
    } catch {
      // Never follow an unsafe parent during cleanup.
    }
  }
}

export async function atomicWriteProjectBuffer(input: ProjectPathInput & {
  content: Buffer;
  maxBytes: number;
}): Promise<{ pointer: string; contentHash: string; byteSize: number }> {
  const parsed = await parsePath(input);
  const content = Buffer.from(input.content);
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0 || content.length > input.maxBytes) {
    throw new ProjectPathIntegrityError(parsed.pointer);
  }
  const parentPointer = parsed.pointer.split("/").slice(0, -1).join("/");
  if (parentPointer) await ensureProjectDirectory({ projectRoot: parsed.projectRoot, pointer: parentPointer });
  await verifyParent(parsed);
  if (await existingRegularFile(parsed) !== "missing") throw new ProjectPathIntegrityError(parsed.pointer);
  const temporaryPointer = `${parsed.pointer}.${randomUUID()}.tmp`;
  const temporary = await parsePath({ projectRoot: parsed.projectRoot, pointer: temporaryPointer });
  let handle;
  try {
    await verifyParent(parsed);
    handle = await open(temporary.targetPath, "wx");
    await handle.writeFile(content);
    await handle.close();
    handle = undefined;
    if (await existingRegularFile(temporary) !== "file") throw new ProjectPathIntegrityError(parsed.pointer);
    const temporaryContent = await readBoundedProjectBuffer({ projectRoot: parsed.projectRoot, pointer: temporary.pointer, maxBytes: input.maxBytes });
    const contentHash = createHash("sha256").update(content).digest("hex");
    if (!temporaryContent.equals(content) || createHash("sha256").update(temporaryContent).digest("hex") !== contentHash) {
      throw new ProjectPathIntegrityError(parsed.pointer);
    }
    await verifyParent(parsed);
    if (await existingRegularFile(parsed) !== "missing") throw new ProjectPathIntegrityError(parsed.pointer);
    await link(temporary.targetPath, parsed.targetPath);
    if (await existingRegularFile(parsed) !== "file") throw new ProjectPathIntegrityError(parsed.pointer);
    const finalContent = await readBoundedProjectBuffer({ projectRoot: parsed.projectRoot, pointer: parsed.pointer, maxBytes: input.maxBytes });
    if (!finalContent.equals(content) || createHash("sha256").update(finalContent).digest("hex") !== contentHash) {
      throw new ProjectPathIntegrityError(parsed.pointer);
    }
    return { pointer: parsed.pointer, contentHash, byteSize: content.length };
  } catch (error) {
    throw error instanceof ProjectPathIntegrityError ? error : new ProjectPathIntegrityError(parsed.pointer);
  } finally {
    await handle?.close().catch(() => undefined);
    try {
      await verifyParent(temporary);
      if (await existingRegularFile(temporary) === "file") await rm(temporary.targetPath);
    } catch {
      // Never follow an unsafe parent during cleanup.
    }
  }
}

export async function withProjectFileMutex<T>(
  projectRoot: string,
  pointerInput: string,
  operation: () => Promise<T>,
  options: FileMutexOptions = {}
): Promise<T> {
  const pointer = safePointer(pointerInput);
  const queueKey = resolve(projectRoot, ...pointer.split("/"));
  return enqueueProjectMutex(queueKey, async () => {
    const parsed = await parsePath({ projectRoot, pointer });
    const parentPointer = parsed.pointer.split("/").slice(0, -1).join("/");
    if (parentPointer) await ensureProjectDirectory({ projectRoot: parsed.projectRoot, pointer: parentPointer });
    await verifyParent(parsed);
    await existingRegularFile(parsed);
    return withFileMutex(parsed.targetPath, async () => {
      await verifyParent(parsed);
      await existingRegularFile(parsed);
      const result = await operation();
      await verifyParent(parsed);
      if (await existingRegularFile(parsed) !== "file") throw new ProjectPathIntegrityError(parsed.pointer);
      return result;
    }, options);
  });
}
