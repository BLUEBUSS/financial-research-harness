import { createHash } from "node:crypto";
import type { BigIntStats, Dirent } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { readBoundedProjectBuffer } from "../storage/bounded-file.js";

const EXCLUDED_OUTPUT = "reports/ui-evals";
const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_MAX_FILE_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_REPORTED_PATHS = 100;

export interface ProjectTreeSnapshotOptions {
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export type ProjectTreeSnapshotEntry =
  | { path: string; type: "directory" }
  | { path: string; type: "file"; size: number; sha256: string };

export interface ProjectTreeSnapshot {
  entries: ProjectTreeSnapshotEntry[];
  totalBytes: number;
}

export class ProjectTreeSnapshotError extends Error {
  readonly code = "PROJECT_TREE_SNAPSHOT_INVALID";
  constructor(readonly pointer: string) {
    super("PROJECT_TREE_SNAPSHOT_INVALID");
    this.name = "ProjectTreeSnapshotError";
  }
}

export class ProjectTreeChangedError extends Error {
  readonly code = "READONLY_PROJECT_CHANGED";
  constructor(readonly changedCount: number, readonly changedPaths: string[]) {
    super("READONLY_PROJECT_CHANGED");
    this.name = "ProjectTreeChangedError";
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function inside(root: string, target: string): boolean {
  const value = relative(root, target);
  return Boolean(value) && !value.startsWith("..") && !isAbsolute(value);
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  if (left.dev !== right.dev || left.ino !== right.ino || left.size !== right.size || left.mtimeNs !== right.mtimeNs || left.ctimeNs !== right.ctimeNs) return false;
  if (left.ino === 0n && right.ino === 0n) return left.birthtimeNs === right.birthtimeNs && left.ctimeNs === right.ctimeNs;
  return true;
}

function boundedPositive(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result <= 0) throw new ProjectTreeSnapshotError("snapshot-limits");
  return result;
}

function isExcluded(pointer: string): boolean {
  return pointer === EXCLUDED_OUTPUT || pointer.startsWith(`${EXCLUDED_OUTPUT}/`);
}

async function verifiedDirectoryEntries(input: {
  absolutePath: string;
  expectedRealPath: string;
  rootRealPath: string;
  pointer: string;
  maxEntries: number;
}): Promise<Dirent<string>[]> {
  let directory;
  try {
    const before = await lstat(input.absolutePath, { bigint: true });
    if (before.isSymbolicLink() || !before.isDirectory()) throw new Error("invalid directory");
    const beforeRealPath = await realpath(input.absolutePath);
    const isRoot = input.pointer === "";
    if ((!isRoot && !inside(input.rootRealPath, beforeRealPath)) || !samePath(beforeRealPath, input.expectedRealPath)) throw new Error("redirected directory");
    directory = await opendir(input.absolutePath, { encoding: "utf8" });
    const entries: Dirent<string>[] = [];
    while (true) {
      const entry = await directory.read();
      if (entry === null) break;
      entries.push(entry);
      if (entries.length > input.maxEntries) throw new Error("directory entry limit exceeded");
    }
    await directory.close();
    directory = undefined;
    const after = await lstat(input.absolutePath, { bigint: true });
    const afterRealPath = await realpath(input.absolutePath);
    if (!sameIdentity(before, after) || !samePath(beforeRealPath, afterRealPath)) throw new Error("directory changed during snapshot");
    return entries;
  } catch {
    throw new ProjectTreeSnapshotError(input.pointer || "project-root");
  } finally {
    await directory?.close().catch(() => undefined);
  }
}

export async function snapshotProjectTree(projectRootInput: string, options: ProjectTreeSnapshotOptions = {}): Promise<ProjectTreeSnapshot> {
  const maxEntries = boundedPositive(options.maxEntries, DEFAULT_MAX_ENTRIES);
  const maxFileBytes = boundedPositive(options.maxFileBytes, DEFAULT_MAX_FILE_BYTES);
  const maxTotalBytes = boundedPositive(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES);
  const projectRoot = resolve(projectRootInput);
  let rootRealPath: string;
  try {
    const rootMetadata = await lstat(projectRoot);
    if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) throw new Error("invalid root");
    rootRealPath = await realpath(projectRoot);
  } catch {
    throw new ProjectTreeSnapshotError("project-root");
  }

  const entries: ProjectTreeSnapshotEntry[] = [];
  let totalBytes = 0;
  const walk = async (pointer: string): Promise<void> => {
    const absolutePath = pointer ? resolve(projectRoot, ...pointer.split("/")) : projectRoot;
    const expectedRealPath = pointer ? resolve(rootRealPath, ...pointer.split("/")) : rootRealPath;
    const children = await verifiedDirectoryEntries({ absolutePath, expectedRealPath, rootRealPath, pointer, maxEntries });
    for (const child of children.sort((left, right) => left.name.localeCompare(right.name, "en"))) {
      const childPointer = pointer ? `${pointer}/${child.name}` : child.name;
      if (isExcluded(childPointer)) continue;
      if (entries.length >= maxEntries) throw new ProjectTreeSnapshotError(childPointer);
      const childPath = resolve(absolutePath, child.name);
      let metadata: BigIntStats;
      let childRealPath: string;
      try {
        metadata = await lstat(childPath, { bigint: true });
        if (metadata.isSymbolicLink()) throw new Error("linked entry");
        childRealPath = await realpath(childPath);
        const expectedChildRealPath = resolve(rootRealPath, ...childPointer.split("/"));
        if (!inside(rootRealPath, childRealPath) || !samePath(childRealPath, expectedChildRealPath)) throw new Error("redirected entry");
      } catch {
        throw new ProjectTreeSnapshotError(childPointer);
      }
      if (metadata.isDirectory()) {
        entries.push({ path: childPointer, type: "directory" });
        await walk(childPointer);
        continue;
      }
      if (!metadata.isFile()) throw new ProjectTreeSnapshotError(childPointer);
      const size = Number(metadata.size);
      if (!Number.isSafeInteger(size) || size > maxFileBytes) throw new ProjectTreeSnapshotError(childPointer);
      totalBytes += size;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) throw new ProjectTreeSnapshotError(childPointer);
      let content: Buffer;
      try {
        content = await readBoundedProjectBuffer({ projectRoot, pointer: childPointer, maxBytes: maxFileBytes });
      } catch {
        throw new ProjectTreeSnapshotError(childPointer);
      }
      if (content.length !== size) throw new ProjectTreeSnapshotError(childPointer);
      entries.push({ path: childPointer, type: "file", size, sha256: createHash("sha256").update(content).digest("hex") });
    }
  };
  await walk("");
  return { entries, totalBytes };
}

function changedPaths(before: ProjectTreeSnapshot, after: ProjectTreeSnapshot): string[] {
  const beforeEntries = new Map(before.entries.map((entry) => [entry.path, JSON.stringify(entry)]));
  const afterEntries = new Map(after.entries.map((entry) => [entry.path, JSON.stringify(entry)]));
  const paths = new Set([...beforeEntries.keys(), ...afterEntries.keys()]);
  return [...paths].filter((path) => beforeEntries.get(path) !== afterEntries.get(path)).sort((left, right) => left.localeCompare(right, "en"));
}

export async function verifyProjectTreeUnchanged<Result>(projectRoot: string, operation: () => Promise<Result>): Promise<Result> {
  const before = await snapshotProjectTree(projectRoot);
  let result: Result | undefined;
  let operationError: unknown;
  try {
    result = await operation();
  } catch (error) {
    operationError = error;
  }
  const after = await snapshotProjectTree(projectRoot);
  const changes = changedPaths(before, after);
  if (changes.length > 0) throw new ProjectTreeChangedError(changes.length, changes.slice(0, MAX_REPORTED_PATHS));
  if (operationError !== undefined) throw operationError;
  return result as Result;
}
