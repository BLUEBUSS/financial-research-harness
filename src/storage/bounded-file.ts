import type { BigIntStats } from "node:fs";
import { lstat, open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { SafeRelativePathSchema } from "../domain/schemas.js";

export type BoundedFileErrorCode = "REQUIRED_STATE_MISSING" | "INTEGRITY_CHECK_FAILED" | "POINTER_ESCAPE" | "INVALID_INPUT";

export class BoundedFileReadError extends Error {
  constructor(readonly code: BoundedFileErrorCode, readonly pointer: string) {
    super(`Bounded project file rejected: ${code}`);
    this.name = "BoundedFileReadError";
  }
}

export interface BoundedProjectFileInput {
  projectRoot: string;
  pointer: string;
  maxBytes: number;
}

export interface BoundedProjectFileHandle {
  handle: FileHandle;
  size: number;
  pointer: string;
}

function safeInput(input: BoundedProjectFileInput) {
  let pointer: string;
  try {
    pointer = SafeRelativePathSchema.parse(input.pointer.replaceAll("\\", "/"));
  } catch {
    throw new BoundedFileReadError("POINTER_ESCAPE", "invalid-relative-pointer");
  }
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0) throw new BoundedFileReadError("INVALID_INPUT", pointer);
  const projectRoot = resolve(input.projectRoot);
  const targetPath = resolve(projectRoot, ...pointer.split("/"));
  const lexical = relative(projectRoot, targetPath);
  if (!lexical || lexical.startsWith("..") || isAbsolute(lexical)) throw new BoundedFileReadError("POINTER_ESCAPE", pointer);
  return { projectRoot, targetPath, pointer, maxBytes: input.maxBytes };
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return Boolean(path) && !path.startsWith("..") && !isAbsolute(path);
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  if (left.dev !== right.dev || left.ino !== right.ino || left.size !== right.size || left.mtimeNs !== right.mtimeNs || left.ctimeNs !== right.ctimeNs) return false;
  if (left.ino === 0n && right.ino === 0n) return left.birthtimeNs === right.birthtimeNs && left.ctimeNs === right.ctimeNs;
  return true;
}

function asBoundedError(error: unknown, pointer: string): BoundedFileReadError {
  if (error instanceof BoundedFileReadError) return error;
  if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return new BoundedFileReadError("REQUIRED_STATE_MISSING", pointer);
  return new BoundedFileReadError("INTEGRITY_CHECK_FAILED", pointer);
}

async function verifyPath(root: string, rootRealPath: string, pointer: string, targetPath: string): Promise<{ pathStat: BigIntStats; targetRealPath: string }> {
  let current = root;
  let expectedRealPath = rootRealPath;
  for (const segment of pointer.split("/")) {
    current = resolve(current, segment);
    expectedRealPath = resolve(expectedRealPath, segment);
    const metadata = await lstat(current, { bigint: true });
    if (metadata.isSymbolicLink()) throw new Error("project file path contains a symbolic link or junction");
    const currentRealPath = await realpath(current);
    if (!samePath(currentRealPath, expectedRealPath)) throw new Error("project file path contains a reparse redirect");
  }
  const targetRealPath = await realpath(targetPath);
  if (!inside(rootRealPath, targetRealPath) || !samePath(targetRealPath, expectedRealPath)) throw new Error("project file resolves outside its project root");
  const pathStat = await stat(targetPath, { bigint: true });
  if (!pathStat.isFile()) throw new Error("bounded project path is not a regular file");
  return { pathStat, targetRealPath };
}

export async function withBoundedProjectFileHandle<T>(input: BoundedProjectFileInput, operation: (file: BoundedProjectFileHandle) => Promise<T>): Promise<T> {
  const parsed = safeInput(input);
  let handle: FileHandle | undefined;
  let operationResult: T | undefined;
  let operationError: unknown;
  try {
    const rootRealPath = await realpath(parsed.projectRoot);
    const beforePath = await verifyPath(parsed.projectRoot, rootRealPath, parsed.pointer, parsed.targetPath);
    handle = await open(parsed.targetPath, "r");
    const beforeHandle = await handle.stat({ bigint: true });
    if (!sameIdentity(beforePath.pathStat, beforeHandle) || beforeHandle.size > BigInt(parsed.maxBytes)) throw new Error("bounded project file identity or size changed before read");
    try {
      operationResult = await operation({ handle, size: Number(beforeHandle.size), pointer: parsed.pointer });
    } catch (error) {
      operationError = error;
    }
    const afterHandle = await handle.stat({ bigint: true });
    const afterPath = await verifyPath(parsed.projectRoot, rootRealPath, parsed.pointer, parsed.targetPath);
    if (!sameIdentity(beforeHandle, afterHandle)
      || !sameIdentity(beforeHandle, afterPath.pathStat)
      || beforeHandle.size !== afterHandle.size
      || beforeHandle.size !== afterPath.pathStat.size
      || afterHandle.size > BigInt(parsed.maxBytes)
      || !samePath(beforePath.targetRealPath, afterPath.targetRealPath)) {
      throw new Error("bounded project file changed during read");
    }
    if (operationError !== undefined) throw operationError;
    return operationResult as T;
  } catch (error) {
    throw asBoundedError(error, parsed.pointer);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function readBoundedProjectBuffer(input: BoundedProjectFileInput): Promise<Buffer> {
  return withBoundedProjectFileHandle(input, async ({ handle }) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let position = 0;
    while (true) {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > input.maxBytes) throw new Error("bounded project file exceeded byte limit during read");
      chunks.push(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return Buffer.concat(chunks, total);
  });
}

export async function readBoundedProjectText(input: BoundedProjectFileInput): Promise<string> {
  const content = await readBoundedProjectBuffer(input);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    throw new BoundedFileReadError("INTEGRITY_CHECK_FAILED", SafeRelativePathSchema.parse(input.pointer.replaceAll("\\", "/")));
  }
}
