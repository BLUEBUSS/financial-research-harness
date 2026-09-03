import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "cheerio";
import { z } from "zod";
import { CandidateStore } from "../candidates/candidate-store.js";
import {
  CandidateReviewActionSchema,
  InitialBaselineClaimApprovalSchema,
  PortableFileIdentifierSchema,
  SourceDocumentSchema
} from "../domain/schemas.js";
import { approveInitialBaseline } from "../project/initial-baseline-approval.js";
import {
  assembleInitialBaselineApprovalSummary,
} from "../project/initial-baseline-approval-adapter.js";
import { readBoundedProjectText } from "../storage/bounded-file.js";
import {
  listCandidateSummaries,
  readBaselineCandidateView,
  readCandidateDetail,
  readProjectOverview,
  readRecentAuditEvents,
  readReviewConsoleProjectId,
  preflightInitialBaselineRecoveryForConsole,
  ReviewConsoleReadError
} from "./project-read-model.js";

const MAX_JSON_BODY_BYTES = 256 * 1024;
const DEFAULT_PORT = 43123;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_UI_INDEX_BYTES = 512 * 1024;
const MAX_UI_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_UI_TOTAL_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_UI_ASSET_COUNT = 256;
const UI_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const HTML_ASSET_REFERENCE = /^(?:\.\/|\/)assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,254})$/;
const CSS_ASSET_REFERENCE = /^\.\/([A-Za-z0-9][A-Za-z0-9._-]{0,254})$/;
const CANONICAL_SESSION_PLACEHOLDER = '<meta name="research-session" content="" />';
const SAFE_DATA_FAVICON = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2032%2032%22%3E%3Crect%20width%3D%2232%22%20height%3D%2232%22%20rx%3D%224%22%20fill%3D%22%23111210%22%2F%3E%3Cpath%20d%3D%22M8%2024V8h8c5%200%208%203%208%208s-3%208-8%208H8zm5-5h3c2%200%203-1%203-3s-1-3-3-3h-3v6z%22%20fill%3D%22%23d5a84c%22%2F%3E%3C%2Fsvg%3E";
const UI_ASSET_MIME = new Map<string, string>([
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"]
]);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const boundedReviewer = z.string().trim().min(1).max(128);
const boundedReason = z.string().trim().min(1).max(2_000);
const replacement = z.object({
  subjectEntityId: z.string().min(1).max(128).optional(),
  predicate: z.string().min(1).max(2_000).optional(),
  value: z.string().min(1).max(2_000).optional(),
  unit: z.string().min(1).max(2_000).optional(),
  period: z.string().min(1).max(2_000).optional(),
  excerpt: z.string().min(1).max(600).optional()
}).strict().refine((value) => Object.keys(value).length > 0, "replacement must not be empty");
const reviewCommon = {
  reviewer: boundedReviewer,
  reason: boundedReason,
  expectedVersion: z.number().int().positive(),
  expectedHash: sha256
};
const ReviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), ...reviewCommon }).strict(),
  z.object({ action: z.literal("reject"), ...reviewCommon }).strict(),
  z.object({ action: z.literal("defer"), ...reviewCommon }).strict(),
  z.object({ action: z.literal("modify"), ...reviewCommon, replacement }).strict()
]);
const PromoteRequestSchema = z.object({ expectedVersion: z.number().int().positive(), expectedHash: sha256 }).strict();
const InitialApprovalBodySchema = z.object({
  expectedCandidateHash: sha256,
  claimApprovals: z.array(InitialBaselineClaimApprovalSchema).min(1).max(100),
  reviewer: boundedReviewer,
  reason: boundedReason
}).strict().superRefine((value, context) => {
  if (new Set(value.claimApprovals.map((approval) => approval.claimId)).size !== value.claimApprovals.length) {
    context.addIssue({ code: "custom", path: ["claimApprovals"], message: "duplicate Claim approvals" });
  }
});

type ApiErrorCode =
  | "INVALID_INPUT"
  | "SESSION_REQUIRED"
  | "SESSION_INVALID"
  | "ORIGIN_FORBIDDEN"
  | "METHOD_NOT_ALLOWED"
  | "NOT_FOUND"
  | "STALE_STATE"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "DOMAIN_REJECTED"
  | "REQUEST_TIMEOUT"
  | "RECOVERY_REQUIRED"
  | "INTEGRITY_CHECK_FAILED"
  | "INTERNAL_ERROR";

class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    readonly safeMessage: string,
    readonly action?: "refresh" | "recover",
    readonly pointer?: string
  ) {
    super(safeMessage);
    this.name = "ApiProblem";
  }
}

export interface LocalResearchApiAddress {
  address: "127.0.0.1";
  family: string;
  port: number;
}

export interface LocalResearchApiHandle {
  url: string;
  address: LocalResearchApiAddress;
  close: () => Promise<void>;
}

export interface StartLocalResearchApiInput {
  projectRoot: string;
  port?: number;
  requestTimeoutMs?: number;
  allowTrustedNoOriginMutations?: boolean;
  /** Tests may inject a built UI directory. Production resolves apps/finance-ui/dist from this module. */
  uiDirectory?: string;
  /** Tests only. Production callers must let the server generate this in memory. */
  testOnlySessionToken?: string;
}

interface StaticUiBuild {
  indexTemplate: string;
  assets: ReadonlyMap<string, { body: Buffer; contentType: string }>;
}

function replaceCanonicalSessionPlaceholder(indexTemplate: string, sessionToken: string): string {
  const document = load(indexTemplate);
  const head = document("head");
  const sessionMeta = head.find('meta[name="research-session"]');
  const sessionMarkers = indexTemplate.match(/research-session/gi) ?? [];
  if (head.length !== 1
    || sessionMeta.length !== 1
    || sessionMeta.attr("content") !== ""
    || sessionMarkers.length !== 1
    || !indexTemplate.includes(CANONICAL_SESSION_PLACEHOLDER)) {
    throw new Error("invalid session placeholder");
  }
  return indexTemplate.replace(
    CANONICAL_SESSION_PLACEHOLDER,
    `<meta name="research-session" content="${sessionToken}" />`
  );
}

function referencedAsset(assets: ReadonlyMap<string, { body: Buffer; contentType: string }>, reference: string) {
  const match = HTML_ASSET_REFERENCE.exec(reference);
  if (!match) throw new Error("invalid build reference");
  const name = match[1]!;
  const asset = assets.get(name);
  if (!asset) throw new Error("missing build reference");
  return { name, asset };
}

function validateStylesheetResources(
  stylesheet: Buffer,
  assets: ReadonlyMap<string, { body: Buffer; contentType: string }>
): void {
  const css = new TextDecoder("utf-8", { fatal: true }).decode(stylesheet);
  const starts = [...css.matchAll(/url\s*\(/gi)].length;
  const references: string[] = [];
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s'"()][^)]*?))\s*\)/gi;
  for (const match of css.matchAll(pattern)) references.push((match[1] ?? match[2] ?? match[3] ?? "").trim());
  if (starts !== references.length) throw new Error("invalid stylesheet reference");
  for (const reference of references) {
    const match = CSS_ASSET_REFERENCE.exec(reference);
    if (!match) throw new Error("invalid stylesheet reference");
    const asset = assets.get(match[1]!);
    if (!asset || (!asset.contentType.startsWith("font/") && !asset.contentType.startsWith("image/"))) {
      throw new Error("missing stylesheet resource");
    }
  }
}

function validateBuildReferences(indexTemplate: string, assets: ReadonlyMap<string, { body: Buffer; contentType: string }>): void {
  const document = load(indexTemplate);
  const scripts = document("script").toArray();
  if (scripts.length === 0) throw new Error("missing module entry");
  for (const element of scripts) {
    const script = document(element);
    if (script.attr("type")?.toLowerCase() !== "module") throw new Error("invalid script type");
    const source = script.attr("src");
    if (!source) throw new Error("missing script source");
    const { name, asset } = referencedAsset(assets, source);
    if (extname(name).toLowerCase() !== ".js" || asset.contentType !== UI_ASSET_MIME.get(".js")) throw new Error("invalid script asset");
  }

  const links = document("link").toArray();
  let stylesheetCount = 0;
  for (const element of links) {
    const link = document(element);
    const relation = link.attr("rel")?.toLowerCase();
    const reference = link.attr("href");
    if (!relation || !reference) throw new Error("invalid link reference");
    if (relation === "icon") {
      if (link.attr("type") !== "image/svg+xml" || reference !== SAFE_DATA_FAVICON) throw new Error("invalid favicon reference");
      continue;
    }
    const { name, asset } = referencedAsset(assets, reference);
    if (relation === "stylesheet") {
      if (extname(name).toLowerCase() !== ".css" || asset.contentType !== UI_ASSET_MIME.get(".css")) throw new Error("invalid stylesheet asset");
      stylesheetCount += 1;
      validateStylesheetResources(asset.body, assets);
    } else if (relation === "modulepreload") {
      if (extname(name).toLowerCase() !== ".js" || asset.contentType !== UI_ASSET_MIME.get(".js")) throw new Error("invalid module preload");
    } else {
      throw new Error("unsupported link relation");
    }
  }
  if (stylesheetCount === 0) throw new Error("missing stylesheet entry");
}

async function assertUnlinkedPath(path: string, kind: "file" | "directory"): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink()) throw new Error("linked path");
  if (kind === "file" ? !metadata.isFile() : !metadata.isDirectory()) throw new Error("wrong path kind");
}

function defaultUiDirectories(): string[] {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  return [
    resolve(moduleDirectory, "../../apps/finance-ui/dist"),
    resolve(moduleDirectory, "../../../apps/finance-ui/dist")
  ];
}

async function resolveDefaultUiDirectory(): Promise<string> {
  for (const candidate of defaultUiDirectories()) {
    try {
      const metadata = await lstat(candidate);
      if (metadata.isDirectory()) return candidate;
    } catch {
      // Continue to the source-layout or compiled-layout alternative.
    }
  }
  throw new Error("LOCAL_API_UI_BUILD_INVALID");
}

async function loadStaticUiBuild(directoryInput: string | undefined): Promise<StaticUiBuild> {
  try {
    const directory = resolve(directoryInput ?? await resolveDefaultUiDirectory());
    const indexPath = resolve(directory, "index.html");
    const assetsDirectory = resolve(directory, "assets");
    await assertUnlinkedPath(directory, "directory");
    await assertUnlinkedPath(indexPath, "file");
    await assertUnlinkedPath(assetsDirectory, "directory");
    const indexMetadata = await lstat(indexPath);
    if (indexMetadata.size > MAX_UI_INDEX_BYTES) throw new Error("index too large");
    const indexTemplate = await readFile(indexPath, "utf8");
    replaceCanonicalSessionPlaceholder(indexTemplate, "0".repeat(64));

    const entries = await readdir(assetsDirectory, { withFileTypes: true });
    if (entries.length === 0 || entries.length > MAX_UI_ASSET_COUNT) throw new Error("invalid asset count");
    const descriptors: Array<{ name: string; path: string; size: number; contentType: string }> = [];
    let totalAssetBytes = 0;
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !UI_ASSET_NAME.test(entry.name)) throw new Error("invalid asset entry");
      const contentType = UI_ASSET_MIME.get(extname(entry.name).toLowerCase());
      if (!contentType) throw new Error("unsupported asset type");
      const assetPath = resolve(assetsDirectory, entry.name);
      await assertUnlinkedPath(assetPath, "file");
      const metadata = await lstat(assetPath);
      if (metadata.size > MAX_UI_ASSET_BYTES) throw new Error("asset too large");
      totalAssetBytes += metadata.size;
      if (!Number.isSafeInteger(totalAssetBytes) || totalAssetBytes > MAX_UI_TOTAL_ASSET_BYTES) throw new Error("asset build too large");
      descriptors.push({ name: entry.name, path: assetPath, size: metadata.size, contentType });
    }
    const assets = new Map<string, { body: Buffer; contentType: string }>();
    for (const descriptor of descriptors) {
      const body = await readFile(descriptor.path);
      if (body.length !== descriptor.size) throw new Error("asset changed during load");
      assets.set(descriptor.name, { body, contentType: descriptor.contentType });
    }
    validateBuildReferences(indexTemplate, assets);
    return { indexTemplate, assets };
  } catch (error) {
    if (error instanceof Error && error.message === "LOCAL_API_UI_BUILD_INVALID") throw error;
    throw new Error("LOCAL_API_UI_BUILD_INVALID");
  }
}

function injectSessionToken(indexTemplate: string, sessionToken: string): string {
  return replaceCanonicalSessionPlaceholder(indexTemplate, sessionToken);
}

function headerValues(request: IncomingMessage, name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]?.toLowerCase() === name.toLowerCase()) values.push(request.rawHeaders[index + 1] ?? "");
  }
  return values;
}

function exactSingleHeader(request: IncomingMessage, name: string): string | undefined {
  const values = headerValues(request, name);
  if (values.length > 1) throw new ApiProblem(400, "INVALID_INPUT", "Request headers are invalid.");
  return values[0];
}

function securityHeaders(contentType: string, cacheControl = "no-store"): Record<string, string> {
  return {
    "Cache-Control": cacheControl,
    "Content-Type": contentType,
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY"
  };
}

function send(response: ServerResponse, status: number, contentType: string, body: string | Buffer, cacheControl = "no-store"): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, {
    ...securityHeaders(contentType, cacheControl),
    ...(status === 408 || status === 413 ? { Connection: "close" } : {})
  });
  response.end(body);
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  send(response, status, "application/json; charset=utf-8", `${JSON.stringify(value)}\n`);
}

function sendProblem(response: ServerResponse, problem: ApiProblem): void {
  sendJson(response, problem.status, {
    error: {
      code: problem.code,
      message: problem.safeMessage,
      ...(problem.action ? { action: problem.action } : {}),
      ...(problem.pointer ? { pointer: problem.pointer } : {})
    }
  });
}

function readProblem(error: ReviewConsoleReadError): ApiProblem {
  switch (error.code) {
    case "INVALID_INPUT": return new ApiProblem(400, "INVALID_INPUT", "Request input is invalid.");
    case "NOT_FOUND": return new ApiProblem(404, "NOT_FOUND", "Requested research object was not found.");
    case "RECOVERY_REQUIRED": return new ApiProblem(503, "RECOVERY_REQUIRED", "Stored research state requires recovery.", "recover", error.pointer);
    case "INVALID_PROJECT_STATE":
    case "INTEGRITY_CHECK_FAILED":
    case "POINTER_ESCAPE": return new ApiProblem(503, "INTEGRITY_CHECK_FAILED", "Stored research state failed integrity checks.", "recover", error.pointer);
    default: return new ApiProblem(503, "RECOVERY_REQUIRED", "Stored research state is unavailable for safe use.", "recover", error.pointer);
  }
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}

function domainProblem(error: unknown): ApiProblem {
  const code = errorCode(error);
  if (code === "STALE_STATE") return new ApiProblem(409, "STALE_STATE", "Research state changed; refresh before retrying.", "refresh");
  if (code === "PROJECT_STATE_RECOVERY_REQUIRED" || code === "PROJECT_STATE_PARSE_FAILED") {
    const rawPointer = typeof error === "object" && error !== null && "path" in error && typeof error.path === "string" ? error.path : undefined;
    const pointer = rawPointer && !/^(?:[A-Za-z]:[\\/]|[\\/])/.test(rawPointer) && !rawPointer.split(/[\\/]/).includes("..") ? rawPointer.replaceAll("\\", "/") : undefined;
    return new ApiProblem(503, "RECOVERY_REQUIRED", "Stored research state requires recovery.", "recover", pointer);
  }
  if (code === "PROJECT_PATH_INTEGRITY_FAILED") return new ApiProblem(503, "INTEGRITY_CHECK_FAILED", "Stored research state failed integrity checks.", "recover");
  return new ApiProblem(422, "DOMAIN_REJECTED", "The research domain rejected this mutation.");
}

function sessionMatches(presented: string, expectedDigest: Buffer): boolean {
  const presentedDigest = createHash("sha256").update(presented, "utf8").digest();
  return timingSafeEqual(presentedDigest, expectedDigest);
}

function assertHost(request: IncomingMessage, authority: string): void {
  const host = exactSingleHeader(request, "host");
  if (host !== authority) throw new ApiProblem(403, "ORIGIN_FORBIDDEN", "Request authority is not allowed.");
}

function assertGetOrigin(request: IncomingMessage, origin: string): void {
  const supplied = exactSingleHeader(request, "origin");
  if (supplied !== undefined && supplied !== origin) throw new ApiProblem(403, "ORIGIN_FORBIDDEN", "Request origin is not allowed.");
  const fetchSiteValues = headerValues(request, "sec-fetch-site");
  if (fetchSiteValues.length > 1 || (fetchSiteValues[0] !== undefined && fetchSiteValues[0] !== "none" && fetchSiteValues[0] !== "same-origin")) {
    throw new ApiProblem(403, "ORIGIN_FORBIDDEN", "Cross-site reads are not allowed.");
  }
}

function assertMutationBoundary(request: IncomingMessage, input: {
  origin: string;
  expectedSessionDigest: Buffer;
  allowTrustedNoOriginMutations: boolean;
}): void {
  const suppliedOrigin = exactSingleHeader(request, "origin");
  if (suppliedOrigin === undefined) {
    if (!input.allowTrustedNoOriginMutations) throw new ApiProblem(403, "ORIGIN_FORBIDDEN", "Mutation origin is required.");
  } else if (suppliedOrigin !== input.origin) {
    throw new ApiProblem(403, "ORIGIN_FORBIDDEN", "Mutation origin is not allowed.");
  }
  const fetchSiteValues = headerValues(request, "sec-fetch-site");
  if (fetchSiteValues.length > 1 || (fetchSiteValues[0] !== undefined && fetchSiteValues[0] !== "same-origin")) {
    throw new ApiProblem(403, "ORIGIN_FORBIDDEN", "Cross-site mutations are not allowed.");
  }
  const session = exactSingleHeader(request, "x-research-session");
  if (!session) throw new ApiProblem(401, "SESSION_REQUIRED", "Research session is required.");
  if (!sessionMatches(session, input.expectedSessionDigest)) throw new ApiProblem(403, "SESSION_INVALID", "Research session is invalid.");
}

function parseRawPath(request: IncomingMessage): { rawPath: string; url: URL; hasRawQuery: boolean } {
  const raw = request.url ?? "/";
  if (raw.length > 8_192 || /[\u0000-\u001f\u007f]/.test(raw)) throw new ApiProblem(400, "INVALID_INPUT", "Request target is invalid.");
  const url = new URL(raw, "http://127.0.0.1");
  return { rawPath: raw.split("?", 1)[0]!, url, hasRawQuery: raw.includes("?") };
}

function exactQuery(url: URL, allowed: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  const allowedSet = new Set(allowed);
  for (const [name, value] of url.searchParams) {
    if (!allowedSet.has(name) || Object.prototype.hasOwnProperty.call(result, name)) throw new ApiProblem(400, "INVALID_INPUT", "Query parameters are invalid.");
    result[name] = value;
  }
  return result;
}

function candidateIdFromSegment(rawSegment: string): string {
  if (!rawSegment || rawSegment.includes("%")) throw new ApiProblem(400, "INVALID_INPUT", "Candidate identifier is invalid.");
  try {
    return PortableFileIdentifierSchema.max(128).parse(decodeURIComponent(rawSegment));
  } catch {
    throw new ApiProblem(400, "INVALID_INPUT", "Candidate identifier is invalid.");
  }
}

async function readJsonBody(request: IncomingMessage, timeoutMs: number): Promise<unknown> {
  const contentType = exactSingleHeader(request, "content-type");
  if (!contentType || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
    throw new ApiProblem(415, "UNSUPPORTED_MEDIA_TYPE", "Mutation requests require application/json.");
  }
  const contentLength = exactSingleHeader(request, "content-length");
  if (contentLength !== undefined) {
    if (!/^\d+$/.test(contentLength)) throw new ApiProblem(400, "INVALID_INPUT", "Content length is invalid.");
    if (Number(contentLength) > MAX_JSON_BODY_BYTES) throw new ApiProblem(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the allowed size.");
  }
  return new Promise((resolveBody, rejectBody) => {
    let settled = false;
    let total = 0;
    const chunks: Buffer[] = [];
    const finish = (operation: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      operation();
    };
    const timer = setTimeout(() => finish(() => rejectBody(new ApiProblem(408, "REQUEST_TIMEOUT", "Request body timed out."))), timeoutMs);
    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const bytes = Buffer.from(chunk);
      total += bytes.length;
      if (total > MAX_JSON_BODY_BYTES) {
        request.resume();
        finish(() => rejectBody(new ApiProblem(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the allowed size.")));
        return;
      }
      chunks.push(bytes);
    });
    request.on("end", () => finish(() => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        rejectBody(new ApiProblem(400, "INVALID_INPUT", "JSON body is invalid."));
      }
    }));
    request.on("aborted", () => finish(() => rejectBody(new ApiProblem(400, "INVALID_INPUT", "Request was aborted."))));
    request.on("error", () => finish(() => rejectBody(new ApiProblem(400, "INVALID_INPUT", "Request stream failed."))));
  });
}

function assertNoQuery(url: URL, hasRawQuery: boolean): void {
  if (hasRawQuery || [...url.searchParams].length > 0) throw new ApiProblem(400, "INVALID_INPUT", "Query parameters are invalid.");
}

async function diagnoseCandidate(projectRoot: string, id: string): Promise<ReturnType<typeof readCandidateDetail>> {
  try {
    return await readCandidateDetail(projectRoot, id);
  } catch (error) {
    if (error instanceof ReviewConsoleReadError) throw readProblem(error);
    throw new ApiProblem(503, "INTEGRITY_CHECK_FAILED", "Stored research state failed integrity checks.", "recover");
  }
}

export async function startLocalResearchApi(input: StartLocalResearchApiInput): Promise<LocalResearchApiHandle> {
  const requestedRoot = resolve(input.projectRoot);
  const projectRoot = await realpath(requestedRoot);
  let projectId: string;
  try {
    projectId = await readReviewConsoleProjectId(projectRoot);
  } catch {
    throw new Error("LOCAL_API_PROJECT_INVALID");
  }
  const staticUi = await loadStaticUiBuild(input.uiDirectory);
  const portInput = z.number().int().min(0).max(65_535).parse(input.port ?? DEFAULT_PORT);
  if (portInput !== 0 && portInput < 1024) throw new Error("LOCAL_API_PORT_INVALID");
  const port = portInput;
  const requestTimeoutMs = z.number().int().min(100).max(120_000).parse(input.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const sessionToken = input.testOnlySessionToken === undefined ? randomBytes(32).toString("hex") : sha256.parse(input.testOnlySessionToken);
  const expectedSessionDigest = createHash("sha256").update(sessionToken, "utf8").digest();
  const allowTrustedNoOriginMutations = input.allowTrustedNoOriginMutations === true;
  let authority = "";
  let origin = "";

  const server = createServer(async (request, response) => {
    try {
      assertHost(request, authority);
      const { rawPath, url, hasRawQuery } = parseRawPath(request);
      const method = request.method ?? "GET";
      if (method === "OPTIONS") throw new ApiProblem(405, "METHOD_NOT_ALLOWED", "Method is not allowed.");
      if (method === "GET") assertGetOrigin(request, origin);
      else if (method === "POST") assertMutationBoundary(request, { origin, expectedSessionDigest, allowTrustedNoOriginMutations });
      else throw new ApiProblem(405, "METHOD_NOT_ALLOWED", "Method is not allowed.");

      if (method === "GET" && rawPath === "/") {
        assertNoQuery(url, hasRawQuery);
        send(response, 200, "text/html; charset=utf-8", injectSessionToken(staticUi.indexTemplate, sessionToken));
        return;
      }
      const assetMatch = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,254})$/.exec(rawPath);
      if (method === "GET" && assetMatch) {
        assertNoQuery(url, hasRawQuery);
        const asset = staticUi.assets.get(assetMatch[1]!);
        if (!asset) throw new ApiProblem(404, "NOT_FOUND", "Static asset was not found.");
        send(response, 200, asset.contentType, asset.body, "public, max-age=31536000, immutable");
        return;
      }
      if (method === "GET" && rawPath === "/api/project") {
        assertNoQuery(url, hasRawQuery);
        sendJson(response, 200, await readProjectOverview(projectRoot));
        return;
      }
      if (method === "GET" && rawPath === "/api/candidates") {
        const query = exactQuery(url, ["status", "promoted", "limit", "cursor"]);
        const filter = {
          ...(query.status !== undefined ? { status: query.status } : {}),
          ...(query.promoted !== undefined ? query.promoted === "true" ? { promoted: true } : query.promoted === "false" ? { promoted: false } : { promoted: query.promoted } : {}),
          ...(query.limit !== undefined && /^\d+$/.test(query.limit) ? { limit: Number(query.limit) } : query.limit !== undefined ? { limit: query.limit } : {}),
          ...(query.cursor !== undefined ? { cursor: query.cursor } : {})
        };
        sendJson(response, 200, await listCandidateSummaries(projectRoot, filter));
        return;
      }
      if (method === "GET" && rawPath === "/api/baseline-candidate") {
        assertNoQuery(url, hasRawQuery);
        sendJson(response, 200, await readBaselineCandidateView(projectRoot));
        return;
      }
      if (method === "GET" && rawPath === "/api/audit/recent") {
        const query = exactQuery(url, ["limit"]);
        const limit = query.limit === undefined ? 20 : /^\d+$/.test(query.limit) ? Number(query.limit) : Number.NaN;
        sendJson(response, 200, await readRecentAuditEvents(projectRoot, limit));
        return;
      }
      const candidateDetailMatch = /^\/api\/candidates\/([^/]+)$/.exec(rawPath);
      if (method === "GET" && candidateDetailMatch) {
        assertNoQuery(url, hasRawQuery);
        sendJson(response, 200, await readCandidateDetail(projectRoot, candidateIdFromSegment(candidateDetailMatch[1]!)));
        return;
      }
      const reviewMatch = /^\/api\/candidates\/([^/]+)\/review$/.exec(rawPath);
      if (method === "POST" && reviewMatch) {
        assertNoQuery(url, hasRawQuery);
        const id = candidateIdFromSegment(reviewMatch[1]!);
        const body = ReviewRequestSchema.parse(await readJsonBody(request, requestTimeoutMs));
        const store = new CandidateStore({ root: projectRoot, projectId });
        try {
          await store.lifecycleSummary();
        } catch (error) {
          throw domainProblem(error);
        }
        const before = await diagnoseCandidate(projectRoot, id);
        if (before.version !== body.expectedVersion || before.currentHash !== body.expectedHash) {
          throw new ApiProblem(409, "STALE_STATE", "Candidate state changed; refresh before retrying.", "refresh");
        }
        try {
          const reviewed = await store.review(id, {
            action: CandidateReviewActionSchema.parse(body.action),
            reviewer: body.reviewer,
            reason: body.reason,
            expectedVersion: body.expectedVersion,
            expectedHash: body.expectedHash,
            ...(body.action === "modify" ? { replacement: body.replacement } : {})
          });
          sendJson(response, 200, {
            id: reviewed.object.id,
            status: reviewed.object.status,
            version: reviewed.object.version,
            currentHash: store.hash(reviewed.object),
            auditId: reviewed.event.id
          });
          return;
        } catch (error) {
          const current = await diagnoseCandidate(projectRoot, id);
          if (current.version !== body.expectedVersion || current.currentHash !== body.expectedHash) {
            throw new ApiProblem(409, "STALE_STATE", "Candidate state changed; refresh before retrying.", "refresh");
          }
          throw domainProblem(error);
        }
      }
      const promoteMatch = /^\/api\/candidates\/([^/]+)\/promote$/.exec(rawPath);
      if (method === "POST" && promoteMatch) {
        assertNoQuery(url, hasRawQuery);
        const id = candidateIdFromSegment(promoteMatch[1]!);
        const body = PromoteRequestSchema.parse(await readJsonBody(request, requestTimeoutMs));
        const store = new CandidateStore({ root: projectRoot, projectId });
        try {
          await store.lifecycleSummary();
        } catch (error) {
          throw domainProblem(error);
        }
        const detail = await diagnoseCandidate(projectRoot, id);
        if (!detail.promotedFactId && (detail.version !== body.expectedVersion || detail.currentHash !== body.expectedHash)) {
          throw new ApiProblem(409, "STALE_STATE", "Candidate state changed; refresh before retrying.", "refresh");
        }
        let sourceDocument;
        try {
          sourceDocument = SourceDocumentSchema.strict().parse(JSON.parse(await readBoundedProjectText({ projectRoot, pointer: detail.source.pointer, maxBytes: 16 * 1024 * 1024 })));
        } catch (error) {
          if (error instanceof ReviewConsoleReadError) throw readProblem(error);
          throw new ApiProblem(503, "INTEGRITY_CHECK_FAILED", "Stored research state failed integrity checks.", "recover", detail.source.pointer);
        }
        try {
          const fact = await store.promote(id, {
            sourceDocument,
            expectedSubjectEntityId: detail.subjectEntityId ?? "",
            expectedVersion: body.expectedVersion,
            expectedHash: body.expectedHash
          });
          sendJson(response, 200, {
            id: fact.id,
            subjectEntityId: fact.subjectEntityId,
            predicate: fact.predicate,
            value: fact.value,
            ...(fact.unit ? { unit: fact.unit } : {}),
            ...(fact.period ? { period: fact.period } : {}),
            sourceDocumentId: fact.sourceDocumentId,
            pointer: `extracted/documents/${PortableFileIdentifierSchema.parse(fact.sourceDocumentId)}/facts.jsonl`
          });
          return;
        } catch (error) {
          const current = await diagnoseCandidate(projectRoot, id);
          if (!current.promotedFactId && (current.version !== body.expectedVersion || current.currentHash !== body.expectedHash)) {
            throw new ApiProblem(409, "STALE_STATE", "Candidate state changed; refresh before retrying.", "refresh");
          }
          throw domainProblem(error);
        }
      }
      const approvalMatch = /^\/api\/baseline-candidate\/([^/]+)\/approve-initial$/.exec(rawPath);
      if (method === "POST" && approvalMatch) {
        assertNoQuery(url, hasRawQuery);
        const candidateId = candidateIdFromSegment(approvalMatch[1]!);
        const body = InitialApprovalBodySchema.parse(await readJsonBody(request, requestTimeoutMs));
        const domainRequest = {
          kind: "initial_baseline_approval_request" as const,
          projectId,
          candidateId,
          expectedCandidateHash: body.expectedCandidateHash,
          claimApprovals: body.claimApprovals,
          reviewer: body.reviewer,
          reason: body.reason
        };
        let current: Awaited<ReturnType<typeof readBaselineCandidateView>> | undefined;
        try {
          current = await readBaselineCandidateView(projectRoot);
        } catch (error) {
          if (!(error instanceof ReviewConsoleReadError) || error.code !== "RECOVERY_REQUIRED") throw error;
          await preflightInitialBaselineRecoveryForConsole({ projectRoot, candidateId, request: domainRequest });
        }
        if (current) {
          if (current.state === "none" || current.candidate.id !== candidateId) throw new ApiProblem(404, "NOT_FOUND", "Baseline candidate was not found.");
          if (current.candidate.candidateHash !== body.expectedCandidateHash) throw new ApiProblem(409, "STALE_STATE", "Baseline candidate changed; refresh before retrying.", "refresh");
          if (current.state === "candidate") {
            const bindingById = new Map(current.claimBindings.map((binding) => [binding.claimId, binding]));
            if (body.claimApprovals.some((approval) => bindingById.get(approval.claimId)?.currentVersion !== approval.expectedVersion
              || bindingById.get(approval.claimId)?.currentHash !== approval.expectedClaimHash
              || bindingById.get(approval.claimId)?.evidenceStrength !== approval.expectedEvidenceStrength)) {
              throw new ApiProblem(409, "STALE_STATE", "Claim state changed; refresh before retrying.", "refresh");
            }
          }
        }
        try {
          const result = await approveInitialBaseline({
            projectRoot,
            candidateId,
            request: domainRequest
          });
          const summary = assembleInitialBaselineApprovalSummary(projectRoot, result);
          const { approvalId, ...boundedSummary } = summary;
          sendJson(response, 200, { ...boundedSummary, auditId: approvalId });
          return;
        } catch (error) {
          throw domainProblem(error);
        }
      }
      throw new ApiProblem(404, "NOT_FOUND", "API route was not found.");
    } catch (error) {
      if (error instanceof ApiProblem) sendProblem(response, error);
      else if (error instanceof ReviewConsoleReadError) sendProblem(response, readProblem(error));
      else if (error instanceof z.ZodError || error instanceof SyntaxError) sendProblem(response, new ApiProblem(400, "INVALID_INPUT", "Request input is invalid."));
      else sendProblem(response, new ApiProblem(500, "INTERNAL_ERROR", "The local research API could not complete the request."));
    }
  });
  server.maxHeadersCount = 64;
  server.requestTimeout = requestTimeoutMs;
  server.headersTimeout = Math.max(requestTimeoutMs, 1_000);

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error) => rejectListen(error);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolveListen();
    });
  });
  const bound = server.address() as AddressInfo;
  authority = `127.0.0.1:${bound.port}`;
  origin = `http://${authority}`;
  let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
    if (!server.listening) return Promise.resolve();
    closing = new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose());
      server.closeIdleConnections?.();
    });
    return closing;
  };
  return {
    url: origin,
    address: { address: "127.0.0.1", family: bound.family, port: bound.port },
    close
  };
}
