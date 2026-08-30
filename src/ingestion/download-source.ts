import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rm, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SourcePackSourceSchema, type SourcePack } from "./source-pack.js";
import { readSourceLock, upsertSourceLock, type SourceLockEntry } from "./source-lock.js";
import { SafeRelativePathSchema } from "../domain/schemas.js";

type SourcePackSource = SourcePack["sources"][number];

export interface DownloadSourceInput {
  projectRoot: string;
  source: SourcePackSource;
  fetcher?: typeof fetch;
  now?: string;
  env?: NodeJS.ProcessEnv;
}

export interface DownloadResult extends SourceLockEntry {
  idempotent: boolean;
  originalRestored?: boolean;
}

class SafeDownloadError extends Error {}

function canonicalHostname(sourceUrl: string): string {
  return new URL(sourceUrl).hostname.toLowerCase().replace(/\.+$/, "");
}

function isSecUrl(sourceUrl: string): boolean {
  const hostname = canonicalHostname(sourceUrl);
  return hostname === "sec.gov" || hostname.endsWith(".sec.gov");
}

function extensionFor(format: SourcePackSource["format"]): string {
  switch (format) {
    case "html": return "html";
    case "pdf": return "pdf";
    case "xbrl": return "xml";
    case "json": return "json";
    case "text": return "txt";
  }
}

function fallbackMediaType(format: SourcePackSource["format"]): string {
  switch (format) {
    case "html": return "text/html";
    case "pdf": return "application/pdf";
    case "xbrl": return "application/xml";
    case "json": return "application/json";
    case "text": return "text/plain";
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function originalPathFor(contentHash: string, format: SourcePackSource["format"]): string {
  return `sources/originals/sha256/${contentHash.slice(0, 2)}/${contentHash}.${extensionFor(format)}`;
}

function sanitizeFetchError(error: unknown): Error {
  return new Error("source download failed [request_failed]");
}

function withoutObservation(entry: SourceLockEntry): Omit<SourceLockEntry, "observedAt"> {
  const { observedAt: _observedAt, ...identity } = entry;
  return identity;
}

async function verifyOriginal(path: string, expectedHash: string, expectedSize: number): Promise<void> {
  const bytes = await readFile(path);
  if (bytes.byteLength !== expectedSize || sha256(bytes) !== expectedHash) {
    throw new Error(`original integrity check failed for content hash ${expectedHash}`);
  }
}

async function ensureOriginal(input: {
  projectRoot: string;
  originalPath: string;
  contentHash: string;
  byteSize: number;
  bytes: Uint8Array;
}): Promise<boolean> {
  SafeRelativePathSchema.parse(input.originalPath);
  const absolutePath = join(input.projectRoot, ...input.originalPath.split("/"));
  try {
    await verifyOriginal(absolutePath, input.contentHash, input.byteSize);
    return false;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }

  await mkdir(dirname(absolutePath), { recursive: true });
  let temporaryHandle: Awaited<ReturnType<typeof open>> | undefined;
  const temporaryPath = `${absolutePath}.${randomUUID()}.tmp`;
  try {
    temporaryHandle = await open(temporaryPath, "wx");
    await temporaryHandle.write(input.bytes);
    await temporaryHandle.close();
    temporaryHandle = undefined;
    await verifyOriginal(temporaryPath, input.contentHash, input.byteSize);
    try {
      await link(temporaryPath, absolutePath);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      await verifyOriginal(absolutePath, input.contentHash, input.byteSize);
      return false;
    }
    await unlink(temporaryPath);
  } finally {
    await temporaryHandle?.close();
    await rm(temporaryPath, { force: true });
  }
  return true;
}

async function fetchBytes(input: {
  source: SourcePackSource;
  fetcher: typeof fetch;
  headers: Record<string, string>;
}): Promise<{ bytes: Uint8Array; finalUrl: string; mediaType: string; etag?: string; lastModified?: string }> {
  try {
    const response = await input.fetcher(input.source.sourceUrl, { redirect: "follow", headers: input.headers });
    const finalUrl = response.url || input.source.sourceUrl;
    if (new URL(finalUrl).protocol !== "https:") throw new SafeDownloadError("source redirect must remain HTTPS");
    if (!response.ok) throw new SafeDownloadError(`source download failed with HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim() || fallbackMediaType(input.source.format);
    const etag = response.headers.get("etag") ?? undefined;
    const lastModified = response.headers.get("last-modified") ?? undefined;
    return { bytes, finalUrl, mediaType, ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) };
  } catch (error) {
    if (error instanceof SafeDownloadError) throw error;
    throw sanitizeFetchError(error);
  }
}

export async function downloadSource(input: DownloadSourceInput): Promise<DownloadResult> {
  const source = SourcePackSourceSchema.parse(input.source);
  const env = input.env ?? process.env;
  const sec = isSecUrl(source.sourceUrl);
  if (sec) {
    const envName = source.secRequestPolicy?.userAgentEnv;
    if (!envName || !env[envName]) {
      throw new Error(`SEC source requires ${envName ?? "FRH_SEC_USER_AGENT"} to be configured`);
    }
  }

  const headers: Record<string, string> = {};
  if (sec) headers["User-Agent"] = env[source.secRequestPolicy!.userAgentEnv]!;
  const payload = await fetchBytes({ source, fetcher: input.fetcher ?? fetch, headers });
  const contentHash = sha256(payload.bytes);
  const originalPath = originalPathFor(contentHash, source.format);
  const candidate: SourceLockEntry = {
    sourceId: source.id,
    requestedUrl: source.sourceUrl,
    finalUrl: payload.finalUrl,
    observedAt: input.now ?? new Date().toISOString(),
    mediaType: payload.mediaType,
    byteSize: payload.bytes.byteLength,
    contentHash,
    ...(payload.etag ? { etag: payload.etag } : {}),
    ...(payload.lastModified ? { lastModified: payload.lastModified } : {}),
    originalPath
  };

  const lockPath = join(input.projectRoot, "source-pack.lock.json");
  const previous = (await readSourceLock(lockPath)).sources.find((entry) => entry.sourceId === source.id);
  if (previous) {
    if (!isContentAddressedPath(previous.originalPath, previous.contentHash)) {
      throw new Error(`source ${source.id} has a non-content-addressed original path`);
    }
    if (!sameLockIdentity(previous, candidate)) {
      throw new Error(`source ${source.id} lock entry is immutable and cannot be replaced`);
    }
    const restored = await ensureOriginal({ projectRoot: input.projectRoot, originalPath: previous.originalPath, contentHash: previous.contentHash, byteSize: previous.byteSize, bytes: payload.bytes });
    return { ...previous, idempotent: true, ...(restored ? { originalRestored: true } : {}) };
  }

  await ensureOriginal({ projectRoot: input.projectRoot, originalPath, contentHash, byteSize: candidate.byteSize, bytes: payload.bytes });
  await upsertSourceLock(lockPath, candidate);
  return { ...candidate, idempotent: false };
}

function sameLockIdentity(previous: SourceLockEntry, candidate: SourceLockEntry): boolean {
  return isDeepStrictEqual(withoutObservation(previous), withoutObservation(candidate));
}

function isContentAddressedPath(path: string, contentHash: string): boolean {
  return new RegExp(`^sources/originals/sha256/${contentHash.slice(0, 2)}/${contentHash}\\.(html|pdf|xml|json|txt)$`).test(path);
}
