import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SourcePackSourceSchema, type SourcePack } from "./source-pack.js";
import { readSourceLock, upsertSourceLock, type SourceLockEntry } from "./source-lock.js";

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
}

function isSecUrl(sourceUrl: string): boolean {
  const hostname = new URL(sourceUrl).hostname.toLowerCase();
  return hostname === "sec.gov" || hostname.endsWith(".sec.gov");
}

function extensionFor(format: SourcePackSource["format"]): string {
  switch (format) {
    case "html": return "html";
    case "pdf": return "pdf";
    case "xbrl": return "xml";
    case "transcript": return "txt";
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
    case "transcript":
    case "text": return "text/plain";
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sanitizeFetchError(error: unknown): Error {
  return new Error(`source download failed: ${error instanceof Error ? error.name : "request error"}`);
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
  let response: Response;
  try {
    response = await (input.fetcher ?? fetch)(source.sourceUrl, {
      redirect: "follow",
      headers
    });
  } catch (error) {
    throw sanitizeFetchError(error);
  }
  if (!response.ok) throw new Error(`source download failed with HTTP ${response.status}`);

  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentHash = sha256(bytes);
  const lockPath = join(input.projectRoot, "source-pack.lock.json");
  const previous = (await readSourceLock(lockPath)).sources.find((entry) => entry.sourceId === source.id);
  if (previous) {
    if (previous.contentHash !== contentHash) {
      throw new Error(`source ${source.id} resolved to changed bytes; use a new source id`);
    }
    return { ...previous, idempotent: true };
  }

  const originalPath = `sources/originals/${source.id}.${extensionFor(source.format)}`;
  const absolutePath = join(input.projectRoot, ...originalPath.split("/"));
  await mkdir(dirname(absolutePath), { recursive: true });
  const tempPath = `${absolutePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, bytes);
  await rename(tempPath, absolutePath);

  const entry: SourceLockEntry = {
    sourceId: source.id,
    requestedUrl: source.sourceUrl,
    finalUrl: response.url || source.sourceUrl,
    observedAt: input.now ?? new Date().toISOString(),
    mediaType: response.headers.get("content-type")?.split(";", 1)[0]?.trim() || fallbackMediaType(source.format),
    byteSize: bytes.byteLength,
    contentHash,
    ...(response.headers.get("etag") ? { etag: response.headers.get("etag")! } : {}),
    ...(response.headers.get("last-modified") ? { lastModified: response.headers.get("last-modified")! } : {}),
    originalPath
  };
  await upsertSourceLock(lockPath, entry);
  return { ...entry, idempotent: false };
}
