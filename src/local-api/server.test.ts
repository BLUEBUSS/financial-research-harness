import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalJson } from "../change/assessment-hash.js";
import { CandidateStore } from "../candidates/candidate-store.js";
import {
  ClaimSchema,
  EntitySchema,
  FactCandidateSchema,
  RelationshipSchema,
  SourceDocumentSchema,
  WatchpointSchema,
  type BaselineCandidate,
  type FactCandidate,
  type ParsedArtifact,
  type SourceDocument
} from "../domain/schemas.js";
import { writeParsedArtifacts } from "../parsing/artifact-store.js";
import { buildBaselineCandidate } from "../project/baseline-candidate.js";
import { approveInitialBaseline } from "../project/initial-baseline-approval.js";
import { initializeProject } from "../project/initialize.js";
import { parseManifest } from "../project/manifest.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { startLocalResearchApi, type LocalResearchApiHandle } from "./server.js";

const TEST_TOKEN = "a".repeat(64);
const SOURCE_SENTINEL = "FULL_SOURCE_BODY_SENTINEL_4c9f";
const ARTIFACT_SENTINEL = "FULL_ARTIFACT_BODY_SENTINEL_151a";
const ERROR_SENTINEL = "RAW_ERROR_SENTINEL_4fc2";
const sourceHash = "b".repeat(64);
const roots: string[] = [];
const handles: LocalResearchApiHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close().catch(() => undefined)));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

interface Fixture {
  root: string;
  projectId: string;
  candidate: FactCandidate;
  source: SourceDocument;
  store: CandidateStore;
  baselineCandidate?: BaselineCandidate;
}

async function createFixture(options: { baselineCandidate?: boolean } = {}): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "research-local-api-"));
  roots.push(root);
  const projectId = "project_acme";
  await initializeProject({
    root,
    id: projectId,
    name: "ACME Company Research",
    primaryEntity: { id: "entity_acme", type: "company", name: "ACME", aliases: [], identifiers: { ticker: "ACME" } },
    now: "2026-09-01T00:00:00Z"
  });
  await new MarkdownObjectStore({ root, directory: "research/company", schema: EntitySchema }).write(
    { id: "entity_acme", type: "company", name: "ACME", aliases: [], identifiers: { ticker: "ACME" } },
    "# Company\n"
  );
  await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
    ClaimSchema.parse({
      id: "claim_demand",
      title: "Demand remains durable",
      statement: "Demand may support growth.",
      status: "draft",
      evidenceStrength: "insufficient",
      evidenceLinks: [],
      risks: [],
      catalysts: [],
      invalidationConditions: ["Demand contracts."],
      openQuestions: ["How durable is demand?"],
      version: 1,
      updatedAt: "2026-09-01T00:00:00Z"
    }),
    "# Claim\n"
  );

  const source = SourceDocumentSchema.parse({
    id: "source_acme_10k",
    title: "ACME 10-K",
    sourceClass: "primary",
    publisher: "ACME",
    sourceUrl: "https://example.invalid/acme-10k",
    observedAt: "2026-09-01T00:10:00Z",
    effectivePeriod: "FY2026",
    originalPath: "sources/official/acme-10k.html",
    extractedPath: "extracted/documents/source_acme_10k/metadata.json",
    contentHash: sourceHash,
    parseStatus: "parsed"
  });
  await mkdir(join(root, "sources", "official"), { recursive: true });
  await mkdir(join(root, "extracted", "documents", source.id), { recursive: true });
  await writeFile(join(root, source.originalPath), SOURCE_SENTINEL, "utf8");
  await writeFile(join(root, source.extractedPath!), `${JSON.stringify(source)}\n`, "utf8");

  const locator = {
    sourceHash,
    concept: "us-gaap:Revenues",
    contextId: "context_consolidated",
    occurrence: 1,
    contextScope: "consolidated" as const,
    dimensions: []
  };
  const candidate = FactCandidateSchema.parse({
    kind: "fact_candidate",
    id: "candidate_revenue",
    version: 1,
    candidateType: "structured",
    riskTier: "high",
    status: "pending_review",
    subjectEntityId: "entity_acme",
    predicate: "revenue",
    value: "12345678901234567890.25",
    unit: "iso4217:USD",
    period: "FY2026",
    excerpt: "Bounded filing excerpt.",
    sourceClass: "primary",
    sourceArtifactIds: ["artifact_revenue"],
    provenance: [{
      artifactId: "artifact_revenue",
      sourceDocumentId: source.id,
      sourceHash,
      sourceClass: "primary",
      locator,
      parserName: "inline-xbrl",
      parserVersion: "xbrl-v2"
    }],
    ruleId: "rule_revenue",
    inputHash: "c".repeat(64),
    profileId: "profile_acme",
    profileHash: "d".repeat(64),
    ruleHash: "e".repeat(64)
  });
  const store = new CandidateStore({ root, projectId });
  await store.create(candidate);
  const artifacts: ParsedArtifact[] = [
    {
      kind: "xbrl_fact",
      id: "artifact_revenue",
      sourceDocumentId: source.id,
      sourceHash,
      sourceClass: "primary",
      concept: locator.concept,
      normalizedValue: candidate.value,
      contextId: locator.contextId,
      contextScope: locator.contextScope,
      dimensions: [],
      unit: candidate.unit,
      period: { kind: "instant", instant: "2026-01-31" },
      locator,
      parserName: "inline-xbrl",
      parserVersion: "xbrl-v2",
      warnings: []
    },
    {
      kind: "text_block",
      id: "artifact_private_body",
      sourceDocumentId: source.id,
      sourceHash,
      sourceClass: "primary",
      normalizedText: ARTIFACT_SENTINEL,
      locator: { sourceHash, section: "Private", charStart: 0, charEnd: ARTIFACT_SENTINEL.length },
      parserName: "inline-xbrl",
      parserVersion: "xbrl-v2",
      warnings: []
    }
  ];
  await writeParsedArtifacts({
    projectRoot: root,
    sourceDocumentId: source.id,
    parserName: "inline-xbrl",
    parserVersion: "xbrl-v2",
    inputHash: sourceHash,
    artifacts,
    warnings: [],
    coverage: { facts: 1, textBlocks: 1 }
  });

  let baselineCandidate: BaselineCandidate | undefined;
  if (options.baselineCandidate) {
    const reviewed = await store.review(candidate.id, {
      action: "accept",
      reviewer: "project_owner",
      reason: "Official filing verified.",
      expectedVersion: candidate.version,
      expectedHash: store.hash(candidate),
      reviewedAt: "2026-09-01T01:00:00Z"
    });
    await store.promote(candidate.id, {
      sourceDocument: source,
      expectedSubjectEntityId: "entity_acme",
      expectedVersion: reviewed.object.version,
      expectedHash: store.hash(reviewed.object)
    });
    await new MarkdownObjectStore({ root, directory: "research/relationships", schema: RelationshipSchema }).write({
      id: "relationship_customer",
      fromEntityId: "entity_acme",
      toEntityId: "entity_customer",
      type: "customer",
      status: "primary_verified",
      evidenceLinks: []
    }, "# Relationship\n");
    await new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema }).write({
      id: "watchpoint_demand",
      title: "Demand watchpoint",
      description: "Monitor demand.",
      relatedClaimIds: ["claim_demand"],
      kind: "monitor",
      match: { entityIds: ["entity_acme"] },
      status: "active"
    }, "# Watchpoint\n");
    baselineCandidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_project_acme", now: "2026-09-01T02:00:00Z" });
  }
  return { root, projectId, candidate, source, store, ...(baselineCandidate ? { baselineCandidate } : {}) };
}

async function start(fixture: Fixture, options: { allowTrustedNoOriginMutations?: boolean } = {}): Promise<LocalResearchApiHandle> {
  const handle = await startLocalResearchApi({
    projectRoot: fixture.root,
    port: 0,
    testOnlySessionToken: TEST_TOKEN,
    requestTimeoutMs: 1_000,
    ...options
  });
  handles.push(handle);
  return handle;
}

interface ResponseResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: unknown;
}

async function call(handle: LocalResearchApiHandle, input: {
  method?: string;
  path: string;
  headers?: Record<string, string | string[]>;
  body?: string;
  chunks?: string[];
}): Promise<ResponseResult> {
  const address = handle.address;
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port: address.port,
      method: input.method ?? "GET",
      path: input.path,
      headers: {
        Host: `127.0.0.1:${address.port}`,
        ...(input.body !== undefined ? { "Content-Length": String(Buffer.byteLength(input.body)) } : {}),
        ...input.headers
      }
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: unknown;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
      });
    });
    request.on("error", reject);
    if (input.chunks) for (const chunk of input.chunks) request.write(chunk);
    else if (input.body !== undefined) request.write(input.body);
    request.end();
  });
}

function mutationHeaders(handle: LocalResearchApiHandle, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    Origin: handle.url,
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
    "X-Research-Session": TEST_TOKEN,
    ...overrides
  };
}

function expectSafe(result: ResponseResult): void {
  expect(result.text).not.toContain(SOURCE_SENTINEL);
  expect(result.text).not.toContain(ARTIFACT_SENTINEL);
  expect(result.text).not.toContain(ERROR_SENTINEL);
  expect(result.text).not.toMatch(/(?:^|[^A-Za-z])[A-Za-z]:[\\/]/);
}

describe("loopback local Research API", { timeout: 30_000 }, () => {
  it("binds only to IPv4 loopback and serves a no-store same-origin bootstrap without script token leakage", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    expect(handle.address.address).toBe("127.0.0.1");
    expect(handle.url).toBe(`http://127.0.0.1:${handle.address.port}`);

    const shell = await call(handle, { path: "/" });
    expect(shell.status).toBe(200);
    expect(shell.headers["cache-control"]).toBe("no-store");
    expect(shell.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(shell.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(shell.headers["x-content-type-options"]).toBe("nosniff");
    expect(shell.headers["referrer-policy"]).toBe("no-referrer");
    expect(shell.text).toMatch(new RegExp(`<meta\\s+name="research-session"\\s+content="${TEST_TOKEN}"\\s*/?>`));
    expect(shell.text).not.toContain("bootstrap.js");
    expect((await call(handle, { path: "/bootstrap.js" })).status).toBe(404);

    const project = await call(handle, { path: "/api/project", headers: { Origin: handle.url } });
    expect(project.status).toBe(200);
    expect(project.headers["access-control-allow-origin"]).toBeUndefined();
    expect(project.json).toMatchObject({ project: { id: fixture.projectId }, candidateLifecycle: { total: 1, pending: 1 } });
    expectSafe(project);
  });

  it("rejects a manifest with unknown persisted fields before opening a listener", async () => {
    const fixture = await createFixture();
    const manifestPath = join(fixture.root, "research-project.yaml");
    await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}unexpected_api_field: ${ERROR_SENTINEL}\n`, "utf8");
    await expect(startLocalResearchApi({ projectRoot: fixture.root, port: 0, testOnlySessionToken: TEST_TOKEN }))
      .rejects.toThrow("LOCAL_API_PROJECT_INVALID");
  });

  it("rejects non-loopback Host/Origin, cross-site fetches, OPTIONS, and unsafe route/query encodings", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    const cases = [
      await call(handle, { path: "/api/project", headers: { Host: `localhost:${handle.address.port}` } }),
      await call(handle, { path: "/api/project", headers: { Origin: "http://evil.example" } }),
      await call(handle, { method: "OPTIONS", path: "/api/project", headers: { Origin: handle.url } }),
      await call(handle, { path: "/api/candidates?limit=1&limit=2" }),
      await call(handle, { path: "/api/candidates?unknown=1" }),
      await call(handle, { path: "/api/candidates/%2e%2e%2fsecret" }),
      await call(handle, { path: "/api/candidates/candidate_revenue?extra=1" })
    ];
    expect(cases.map((result) => result.status)).toEqual([403, 403, 405, 400, 400, 400, 400]);
    for (const result of cases) {
      expect(result.json).toMatchObject({ error: { code: expect.any(String), message: expect.any(String) } });
      expect(result.headers["access-control-allow-origin"]).toBeUndefined();
      expectSafe(result);
    }

    const crossSite = await call(handle, {
      method: "POST",
      path: "/api/candidates/candidate_revenue/review",
      headers: mutationHeaders(handle, { "Sec-Fetch-Site": "cross-site" }),
      body: JSON.stringify({ action: "accept", reviewer: "owner", reason: "Reviewed", expectedVersion: 1, expectedHash: fixture.store.hash(fixture.candidate) })
    });
    expect(crossSite.status).toBe(403);
  });

  it("rejects cross-site, same-site, comma-joined, and duplicate Sec-Fetch-Site values on every GET surface", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    for (const value of ["cross-site", "same-site", "same-origin, cross-site"]) {
      const result = await call(handle, { path: "/api/project", headers: { "Sec-Fetch-Site": value } });
      expect(result.status, value).toBe(403);
      expect(result.headers["access-control-allow-origin"]).toBeUndefined();
    }
    const duplicate = await call(handle, { path: "/", headers: { "Sec-Fetch-Site": ["same-origin", "none"] } });
    expect(duplicate.status).toBe(403);
    await expect(call(handle, { path: "/api/project", headers: { "Sec-Fetch-Site": "none" } })).resolves.toMatchObject({ status: 200 });
    await expect(call(handle, { path: "/api/project", headers: { "Sec-Fetch-Site": "same-origin" } })).resolves.toMatchObject({ status: 200 });
    await expect(call(handle, { path: "/api/project" })).resolves.toMatchObject({ status: 200 });
  });

  it("rejects a raw empty query marker on no-query routes", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    const results = await Promise.all([
      call(handle, { path: "/api/project?" }),
      call(handle, { path: `/api/candidates/${fixture.candidate.id}?` }),
      call(handle, { path: "/api/baseline-candidate?" })
    ]);
    expect(results.map((result) => result.status)).toEqual([400, 400, 400]);
  });

  it("rejects privileged production ports while retaining port zero for tests", async () => {
    const fixture = await createFixture();
    for (const port of [1, 80, 1023]) {
      const outcome = await startLocalResearchApi({ projectRoot: fixture.root, port, testOnlySessionToken: TEST_TOKEN }).catch((error: unknown) => error);
      if (typeof outcome === "object" && outcome !== null && "close" in outcome) await (outcome as LocalResearchApiHandle).close();
      expect(outcome, String(port)).toBeInstanceOf(Error);
      expect((outcome as Error).message).toBe("LOCAL_API_PORT_INVALID");
    }
    const ephemeral = await startLocalResearchApi({ projectRoot: fixture.root, port: 0, testOnlySessionToken: TEST_TOKEN });
    handles.push(ephemeral);
    expect(ephemeral.address.port).toBeGreaterThan(1023);
  });

  it("requires an in-memory session, exact Origin, JSON media type, strict bodies, and a 256 KiB ceiling", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    const body = JSON.stringify({ action: "accept", reviewer: "owner", reason: "Reviewed", expectedVersion: 1, expectedHash: fixture.store.hash(fixture.candidate) });
    const missingSession = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle, { "X-Research-Session": "" }), body });
    const wrongSession = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle, { "X-Research-Session": "f".repeat(64) }), body });
    const missingOrigin = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: { "Content-Type": "application/json", "X-Research-Session": TEST_TOKEN }, body });
    const wrongMedia = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle, { "Content-Type": "text/plain" }), body });
    const malformed = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle), body: "{" });
    const unknownField = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle), body: JSON.stringify({ ...JSON.parse(body), sourceBody: SOURCE_SENTINEL }) });
    const huge = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle), body: "x".repeat(256 * 1024 + 1) });
    const chunked = await call(handle, { method: "POST", path: "/api/candidates/candidate_revenue/review", headers: mutationHeaders(handle), chunks: ["x".repeat(150 * 1024), "x".repeat(150 * 1024)] });

    expect(missingSession.status).toBe(401);
    expect(wrongSession.status).toBe(403);
    expect(missingOrigin.status).toBe(403);
    expect(wrongMedia.status).toBe(415);
    expect(malformed.status).toBe(400);
    expect(unknownField.status).toBe(400);
    expect(huge.status).toBe(413);
    expect(chunked.status).toBe(413);
    for (const result of [missingSession, wrongSession, missingOrigin, wrongMedia, malformed, unknownField, huge, chunked]) expectSafe(result);
    expect((await fixture.store.read(fixture.candidate.id)).status).toBe("pending_review");
  });

  it("allows an Origin-less mutation only through the explicit trusted-process option", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture, { allowTrustedNoOriginMutations: true });
    const result = await call(handle, {
      method: "POST",
      path: `/api/candidates/${fixture.candidate.id}/review`,
      headers: { "Content-Type": "application/json", "X-Research-Session": TEST_TOKEN },
      body: JSON.stringify({ action: "defer", reviewer: "trusted_cli", reason: "Need another source.", expectedVersion: 1, expectedHash: fixture.store.hash(fixture.candidate) })
    });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ id: fixture.candidate.id, status: "deferred" });
  });

  it("returns a fixed timeout error for an incomplete JSON stream and remains available", async () => {
    const fixture = await createFixture();
    const handle = await startLocalResearchApi({
      projectRoot: fixture.root,
      port: 0,
      testOnlySessionToken: TEST_TOKEN,
      requestTimeoutMs: 100
    });
    handles.push(handle);
    const timeoutResult = await new Promise<ResponseResult>((resolveResponse, rejectResponse) => {
      const pending = httpRequest({
        host: "127.0.0.1",
        port: handle.address.port,
        method: "POST",
        path: `/api/candidates/${fixture.candidate.id}/review`,
        headers: { Host: `127.0.0.1:${handle.address.port}`, ...mutationHeaders(handle), "Transfer-Encoding": "chunked" }
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          pending.destroy();
          const text = Buffer.concat(chunks).toString("utf8");
          resolveResponse({ status: response.statusCode ?? 0, headers: response.headers, text, json: JSON.parse(text) });
        });
      });
      pending.on("error", (error) => {
        if (!(error as NodeJS.ErrnoException).code?.includes("RESET")) rejectResponse(error);
      });
      pending.write("{");
    });
    expect(timeoutResult.status).toBe(408);
    expect(timeoutResult.json).toMatchObject({ error: { code: "REQUEST_TIMEOUT", message: "Request body timed out." } });
    expect((await call(handle, { path: "/api/project" })).status).toBe(200);
  });

  it("reviews with real persistence, bounded receipts, audit reads, stale rejection, and concurrent serialization", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    const body = JSON.stringify({ action: "accept", reviewer: "owner", reason: "Official source verified.", expectedVersion: 1, expectedHash: fixture.store.hash(fixture.candidate) });
    const [left, right] = await Promise.all([
      call(handle, { method: "POST", path: `/api/candidates/${fixture.candidate.id}/review`, headers: mutationHeaders(handle), body }),
      call(handle, { method: "POST", path: `/api/candidates/${fixture.candidate.id}/review`, headers: mutationHeaders(handle), body })
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const success = left.status === 200 ? left : right;
    expect(success.json).toMatchObject({ id: fixture.candidate.id, status: "accepted", version: 1, currentHash: expect.stringMatching(/^[0-9a-f]{64}$/), auditId: "review_candidate_revenue_1" });
    expect(Object.keys(success.json as object).sort()).toEqual(["auditId", "currentHash", "id", "status", "version"]);
    expectSafe(success);

    const audits = await call(handle, { path: "/api/audit/recent?limit=1" });
    expect(audits.status).toBe(200);
    expect(audits.json).toMatchObject([{ kind: "candidate_review", id: "review_candidate_revenue_1", reviewer: "owner" }]);
    const stale = left.status === 409 ? left : right;
    expect(stale.json).toMatchObject({ error: { code: "STALE_STATE", action: "refresh" } });
    expect((await fixture.store.reviews(fixture.candidate.id))).toHaveLength(1);
  });

  it("returns bounded 422 for a no-op modify without changing candidate state", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    const result = await call(handle, {
      method: "POST",
      path: `/api/candidates/${fixture.candidate.id}/review`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({
        action: "modify",
        reviewer: "owner",
        reason: "No semantic change.",
        expectedVersion: fixture.candidate.version,
        expectedHash: fixture.store.hash(fixture.candidate),
        replacement: { value: fixture.candidate.value }
      })
    });
    expect(result.status).toBe(422);
    expect(result.json).toMatchObject({ error: { code: "DOMAIN_REJECTED" } });
    expect(await fixture.store.read(fixture.candidate.id)).toEqual(fixture.candidate);
    expect(await fixture.store.reviews(fixture.candidate.id)).toHaveLength(0);
  });

  it("promotes only the reviewed expected candidate through strict source metadata and returns a bounded Fact pointer", async () => {
    const fixture = await createFixture();
    const reviewed = await fixture.store.review(fixture.candidate.id, {
      action: "accept",
      reviewer: "owner",
      reason: "Reviewed.",
      expectedVersion: 1,
      expectedHash: fixture.store.hash(fixture.candidate)
    });
    const handle = await start(fixture);
    const result = await call(handle, {
      method: "POST",
      path: `/api/candidates/${fixture.candidate.id}/promote`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({ expectedVersion: reviewed.object.version, expectedHash: fixture.store.hash(reviewed.object) })
    });
    expect(result.status).toBe(200);
    expect(result.json).toEqual({
      id: `fact_${fixture.candidate.id}`,
      subjectEntityId: "entity_acme",
      predicate: "revenue",
      value: "12345678901234567890.25",
      unit: "iso4217:USD",
      period: "FY2026",
      sourceDocumentId: fixture.source.id,
      pointer: `extracted/documents/${fixture.source.id}/facts.jsonl`
    });
    expectSafe(result);
    expect((await fixture.store.read(fixture.candidate.id)).promotedFactId).toBe(`fact_${fixture.candidate.id}`);
    expect(await readFile(join(fixture.root, "extracted", "documents", fixture.source.id, "facts.jsonl"), "utf8")).toContain(`fact_${fixture.candidate.id}`);

    const replay = await call(handle, {
      method: "POST",
      path: `/api/candidates/${fixture.candidate.id}/promote`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({ expectedVersion: reviewed.object.version, expectedHash: fixture.store.hash(reviewed.object) })
    });
    expect(replay.status).toBe(200);
    expect(replay.json).toEqual(result.json);
    expect((await readFile(join(fixture.root, "extracted", "documents", fixture.source.id, "facts.jsonl"), "utf8")).split(/\r?\n/).filter(Boolean)).toHaveLength(1);
  });

  it("maps inconsistent Fact promotion recovery state to a bounded 503", async () => {
    const fixture = await createFixture();
    const reviewed = await fixture.store.review(fixture.candidate.id, { action: "accept", reviewer: "owner", reason: "Reviewed.", expectedVersion: 1, expectedHash: fixture.store.hash(fixture.candidate) });
    const factPath = join(fixture.root, "extracted", "documents", fixture.source.id, "facts.jsonl");
    await writeFile(factPath, `${JSON.stringify({ id: `fact_${fixture.candidate.id}`, subjectEntityId: "entity_acme", predicate: "revenue", value: "conflicting", unit: "iso4217:USD", period: "FY2026", sourceDocumentId: fixture.source.id, sourceLocator: "conflicting", extractionStatus: "reviewed" })}\n`, "utf8");
    const handle = await start(fixture);
    const result = await call(handle, {
      method: "POST",
      path: `/api/candidates/${fixture.candidate.id}/promote`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({ expectedVersion: reviewed.object.version, expectedHash: fixture.store.hash(reviewed.object) })
    });
    expect(result.status).toBe(503);
    expect(result.json).toMatchObject({ error: { code: "RECOVERY_REQUIRED", action: "recover", pointer: `extracted/documents/${fixture.source.id}/facts.jsonl` } });
    expectSafe(result);
  });

  it("fails closed with fixed safe errors when source or candidate state is tampered", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    await writeFile(join(fixture.root, fixture.source.extractedPath!), `${JSON.stringify({ ...fixture.source, rawError: ERROR_SENTINEL })}\n`, "utf8");
    const detail = await call(handle, { path: `/api/candidates/${fixture.candidate.id}` });
    expect(detail.status).toBe(503);
    expect(detail.json).toMatchObject({ error: { code: "INTEGRITY_CHECK_FAILED", message: "Stored research state failed integrity checks." } });
    expectSafe(detail);

    await writeFile(join(fixture.root, "candidates", "state.json"), `${JSON.stringify({ kind: "candidate-state", version: 1, candidates: [], reviewEvents: [], sentinel: ERROR_SENTINEL })}\n`, "utf8");
    const candidates = await call(handle, { path: "/api/candidates" });
    expect(candidates.status).toBe(503);
    expectSafe(candidates);

    const artifactFixture = await createFixture();
    const artifactHandle = await start(artifactFixture);
    const sourceSegment = `id_${createHash("sha256").update(artifactFixture.source.id, "utf8").digest("hex")}`;
    const parserSegment = `id_${createHash("sha256").update("xbrl-v2", "utf8").digest("hex")}`;
    const artifactsPath = join(artifactFixture.root, "extracted", sourceSegment, parserSegment, "artifacts.jsonl");
    await writeFile(artifactsPath, `${await readFile(artifactsPath, "utf8")}{"rawError":"${ERROR_SENTINEL}"}\n`, "utf8");
    const artifactDetail = await call(artifactHandle, { path: `/api/candidates/${artifactFixture.candidate.id}` });
    expect(artifactDetail.status).toBe(503);
    expect(artifactDetail.json).toMatchObject({ error: { code: "INTEGRITY_CHECK_FAILED" } });
    expectSafe(artifactDetail);
  });

  it("maps a damaged candidate transaction journal to recovery-required", async () => {
    const fixture = await createFixture();
    await expect(fixture.store.review(fixture.candidate.id, {
      action: "accept",
      reviewer: "owner",
      reason: "leave committed journal",
      expectedVersion: fixture.candidate.version,
      expectedHash: fixture.store.hash(fixture.candidate),
      onStateStage: async (stage) => { if (stage === "journal_committed") throw new Error("leave committed candidate journal"); }
    })).rejects.toThrow("leave committed candidate journal");
    const directory = join(fixture.root, ".research", "candidates", "transactions");
    const journalName = (await readdir(directory))[0]!;
    const journalPath = join(directory, journalName);
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    journal.receipt.receiptHash = "0".repeat(64);
    await writeFile(journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");
    const handle = await start(fixture);
    const result = await call(handle, { path: "/api/candidates" });
    expect(result.status).toBe(503);
    expect(result.json).toMatchObject({ error: { code: "RECOVERY_REQUIRED", action: "recover", pointer: expect.stringContaining(".research/candidates/transactions") } });
    expectSafe(result);
  });

  it("rejects a candidate review projection that diverges from the canonical state", async () => {
    const fixture = await createFixture();
    await writeFile(join(fixture.root, "candidates", "review.md"), `# Tampered projection\n${ERROR_SENTINEL}\n`, "utf8");
    const handle = await start(fixture);
    const result = await call(handle, { path: "/api/candidates" });
    expect(result.status).toBe(503);
    expect(result.json).toMatchObject({ error: { code: "INTEGRITY_CHECK_FAILED", action: "recover", pointer: "candidates/review.md" } });
    expectSafe(result);
  });

  it("recovers a valid prepared candidate transaction before returning stale on an exact review retry", async () => {
    const fixture = await createFixture();
    const expectedHash = fixture.store.hash(fixture.candidate);
    await expect(fixture.store.review(fixture.candidate.id, {
      action: "accept",
      reviewer: "owner",
      reason: "Prepared review.",
      expectedVersion: fixture.candidate.version,
      expectedHash,
      onStateStage: async (stage) => { if (stage === "state_written") throw new Error("leave candidate review prepared"); }
    })).rejects.toThrow("leave candidate review prepared");
    const handle = await start(fixture);
    const retry = await call(handle, {
      method: "POST",
      path: `/api/candidates/${fixture.candidate.id}/review`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({ action: "accept", reviewer: "owner", reason: "Prepared review.", expectedVersion: fixture.candidate.version, expectedHash })
    });
    expect(retry.status).toBe(409);
    expect(retry.json).toMatchObject({ error: { code: "STALE_STATE", action: "refresh" } });
    const overview = await call(handle, { path: "/api/project" });
    expect(overview.status).toBe(200);
    expect(overview.json).toMatchObject({ candidateLifecycle: { accepted: 1, pending: 0 } });
  });

  it("approves the exact initial Baseline request and exposes only bounded activation pointers", async () => {
    const fixture = await createFixture({ baselineCandidate: true });
    const baseline = fixture.baselineCandidate!;
    const handle = await start(fixture);
    const result = await call(handle, {
      method: "POST",
      path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({
        expectedCandidateHash: baseline.candidateHash,
        claimApprovals: Object.entries(baseline.claimVersions).map(([claimId, expectedVersion]) => ({
          claimId,
          expectedVersion,
          expectedClaimHash: baseline.contentBindings.claims[claimId],
          expectedEvidenceStrength: "insufficient"
        })),
        reviewer: "project_owner",
        reason: "Activate reviewed hypothesis without upgrading evidence strength."
      })
    });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({
      candidateId: baseline.id,
      acceptedBaselineId: baseline.id,
      candidateHash: baseline.candidateHash,
      claimVersions: { claim_demand: 2 },
      counts: { claims: 1, facts: 1, relationships: 1, watchpoints: 1 },
      auditId: expect.stringMatching(/^initial_baseline_[0-9a-f]{64}$/),
      auditPointer: expect.stringMatching(/^\.research\/initial-baseline-approvals\/audits\//),
      journalPointer: expect.stringMatching(/^\.research\/initial-baseline-approvals\/journals\//)
    });
    expectSafe(result);
    expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(baseline.id);
    const view = await call(handle, { path: "/api/baseline-candidate" });
    expect(view.json).toMatchObject({
      state: "accepted",
      accepted: { id: baseline.id },
      claimBindings: [{
        currentStatus: "active",
        evidenceStrength: "insufficient",
        currentHash: expect.stringMatching(/^[0-9a-f]{64}$/)
      }]
    });

    const replay = await call(handle, {
      method: "POST",
      path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({
        expectedCandidateHash: baseline.candidateHash,
        claimApprovals: Object.entries(baseline.claimVersions).map(([claimId, expectedVersion]) => ({
          claimId,
          expectedVersion,
          expectedClaimHash: baseline.contentBindings.claims[claimId],
          expectedEvidenceStrength: "insufficient"
        })),
        reviewer: "project_owner",
        reason: "Activate reviewed hypothesis without upgrading evidence strength."
      })
    });
    expect(replay.status).toBe(200);
    expect(replay.json).toEqual(result.json);
  });

  it("returns the current Claim hash and rejects a stale approval hash before mutation", async () => {
    const fixture = await createFixture({ baselineCandidate: true });
    const baseline = fixture.baselineCandidate!;
    const handle = await start(fixture);
    const view = await call(handle, { path: "/api/baseline-candidate" });
    expect(view.status).toBe(200);
    expect(view.json).toMatchObject({
      state: "candidate",
      candidate: { id: baseline.id, candidateHash: baseline.candidateHash },
      claimBindings: [{
        claimId: "claim_demand",
        currentVersion: 1,
        currentHash: baseline.contentBindings.claims.claim_demand,
        currentStatus: "draft",
        evidenceStrength: "insufficient"
      }]
    });

    const result = await call(handle, {
      method: "POST",
      path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({
        expectedCandidateHash: baseline.candidateHash,
        claimApprovals: [{
          claimId: "claim_demand",
          expectedVersion: 1,
          expectedClaimHash: "f".repeat(64),
          expectedEvidenceStrength: "insufficient"
        }],
        reviewer: "project_owner",
        reason: "Reject stale Claim hashes before mutation."
      })
    });
    expect(result.status).toBe(409);
    expect(result.json).toMatchObject({ error: { code: "STALE_STATE", action: "refresh" } });
    expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
  });

  it("rejects a stale pending Baseline before attempting approval with current Claim fields", async () => {
    const fixture = await createFixture({ baselineCandidate: true });
    const baseline = fixture.baselineCandidate!;
    const claimStore = new MarkdownObjectStore({ root: fixture.root, directory: "research/claims", schema: ClaimSchema });
    const claim = await claimStore.read("claim_demand");
    await claimStore.write(claim.object, `${claim.body}\nChanged after candidate build.\n`);
    const handle = await start(fixture);
    const view = await call(handle, { path: "/api/baseline-candidate" });
    expect(view.json).toMatchObject({ state: "candidate", approvable: false, claimBindings: [{ candidateCurrent: false }] });
    const binding = (view.json as { claimBindings: Array<{ currentVersion: number; currentHash: string; evidenceStrength: string }> }).claimBindings[0]!;

    const result = await call(handle, {
      method: "POST",
      path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({
        expectedCandidateHash: baseline.candidateHash,
        claimApprovals: [{
          claimId: "claim_demand",
          expectedVersion: binding.currentVersion,
          expectedClaimHash: binding.currentHash,
          expectedEvidenceStrength: binding.evidenceStrength
        }],
        reviewer: "project_owner",
        reason: "A stale candidate must be rebuilt."
      })
    });
    expect(result.status).toBe(409);
    expect(result.json).toMatchObject({ error: { code: "STALE_STATE", action: "refresh" } });
    expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
  });

  it("recovers the same prepared initial Baseline approval through the guarded route", async () => {
    const fixture = await createFixture({ baselineCandidate: true });
    const baseline = fixture.baselineCandidate!;
    const body = {
      expectedCandidateHash: baseline.candidateHash,
      claimApprovals: Object.entries(baseline.claimVersions).map(([claimId, expectedVersion]) => ({
        claimId,
        expectedVersion,
        expectedClaimHash: baseline.contentBindings.claims[claimId]!,
        expectedEvidenceStrength: "insufficient" as const
      })),
      reviewer: "project_owner",
      reason: "Recover the exact prepared approval."
    };
    await expect(approveInitialBaseline({
      projectRoot: fixture.root,
      candidateId: baseline.id,
      request: { kind: "initial_baseline_approval_request", projectId: fixture.projectId, candidateId: baseline.id, ...body },
      onStage: async (stage) => {
        if (stage === "journal_prepared") throw new Error("leave prepared approval");
      }
    })).rejects.toThrow("leave prepared approval");

    const handle = await start(fixture);
    const recovered = await call(handle, {
      method: "POST",
      path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
      headers: mutationHeaders(handle),
      body: JSON.stringify(body)
    });
    expect(recovered.status, recovered.text).toBe(200);
    expect(recovered.json).toMatchObject({ acceptedBaselineId: baseline.id, auditId: expect.stringMatching(/^initial_baseline_/) });
    expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(baseline.id);
  });

  it("authorizes exact prepared Baseline recovery when the planned audit already exists", async () => {
    const fixture = await createFixture({ baselineCandidate: true });
    const baseline = fixture.baselineCandidate!;
    const body = {
      expectedCandidateHash: baseline.candidateHash,
      claimApprovals: Object.entries(baseline.claimVersions).map(([claimId, expectedVersion]) => ({ claimId, expectedVersion, expectedClaimHash: baseline.contentBindings.claims[claimId]!, expectedEvidenceStrength: "insufficient" as const })),
      reviewer: "project_owner",
      reason: "Recover exact persisted audit."
    };
    await expect(approveInitialBaseline({
      projectRoot: fixture.root,
      candidateId: baseline.id,
      request: { kind: "initial_baseline_approval_request", projectId: fixture.projectId, candidateId: baseline.id, ...body },
      onStage: async (stage) => { if (stage === "before_manifest_commit") throw new Error("leave exact audit prepared"); }
    })).rejects.toThrow("leave exact audit prepared");
    const handle = await start(fixture);
    const result = await call(handle, { method: "POST", path: `/api/baseline-candidate/${baseline.id}/approve-initial`, headers: mutationHeaders(handle), body: JSON.stringify(body) });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ acceptedBaselineId: baseline.id });
  });

  for (const corruption of ["orphan-audit", "legacy-archive-tamper"] as const) {
    it(`does not authorize prepared Baseline recovery when comprehensive preflight finds ${corruption}`, async () => {
      const fixture = await createFixture({ baselineCandidate: true });
      const baseline = fixture.baselineCandidate!;
      const body = {
        expectedCandidateHash: baseline.candidateHash,
        claimApprovals: Object.entries(baseline.claimVersions).map(([claimId, expectedVersion]) => ({
          claimId,
          expectedVersion,
          expectedClaimHash: baseline.contentBindings.claims[claimId]!,
          expectedEvidenceStrength: "insufficient" as const
        })),
        reviewer: "project_owner",
        reason: "Recover only after complete console preflight."
      };
      await expect(approveInitialBaseline({
        projectRoot: fixture.root,
        candidateId: baseline.id,
        request: { kind: "initial_baseline_approval_request", projectId: fixture.projectId, candidateId: baseline.id, ...body },
        onStage: async (stage) => { if (stage === "journal_prepared") throw new Error("leave prepared for console"); }
      })).rejects.toThrow("leave prepared for console");
      if (corruption === "orphan-audit") {
        await mkdir(join(fixture.root, ".research", "initial-baseline-approvals", "audits"), { recursive: true });
        await writeFile(join(fixture.root, ".research", "initial-baseline-approvals", "audits", "orphan.json"), `${JSON.stringify({ kind: "orphan", sentinel: ERROR_SENTINEL })}\n`, "utf8");
      } else {
        await mkdir(join(fixture.root, ".research", "baseline-candidates", "archive"), { recursive: true });
        await writeFile(join(fixture.root, ".research", "baseline-candidates", "archive", "tampered.json"), `${ERROR_SENTINEL}\n`, "utf8");
      }
      const journalDirectory = join(fixture.root, ".research", "initial-baseline-approvals", "journals");
      const journalName = (await readdir(journalDirectory))[0]!;
      const handle = await start(fixture);
      const result = await call(handle, {
        method: "POST",
        path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
        headers: mutationHeaders(handle),
        body: JSON.stringify(body)
      });
      expect(result.status).toBe(503);
      expect(result.json).toMatchObject({ error: { code: expect.stringMatching(/RECOVERY_REQUIRED|INTEGRITY_CHECK_FAILED/), action: "recover" } });
      expectSafe(result);
      expect(JSON.parse(await readFile(join(journalDirectory, journalName), "utf8"))).toMatchObject({ status: "prepared" });
      expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
      expect(await readFile(join(fixture.root, "research", "claims", "claim_demand.md"), "utf8")).toContain("status: draft");
    });
  }

  it("does not treat an arbitrary Baseline read-integrity failure as an approval recovery request", async () => {
    const fixture = await createFixture({ baselineCandidate: true });
    const baseline = fixture.baselineCandidate!;
    const candidatePath = join(fixture.root, baseline.candidatePath);
    const tampered = JSON.parse(await readFile(candidatePath, "utf8"));
    tampered.builtAt = ERROR_SENTINEL;
    await writeFile(candidatePath, `${JSON.stringify(tampered, null, 2)}\n`, "utf8");
    const handle = await start(fixture);
    const result = await call(handle, {
      method: "POST",
      path: `/api/baseline-candidate/${baseline.id}/approve-initial`,
      headers: mutationHeaders(handle),
      body: JSON.stringify({
        expectedCandidateHash: baseline.candidateHash,
        claimApprovals: Object.entries(baseline.claimVersions).map(([claimId, expectedVersion]) => ({ claimId, expectedVersion, expectedClaimHash: baseline.contentBindings.claims[claimId], expectedEvidenceStrength: "insufficient" })),
        reviewer: "project_owner",
        reason: "Must not bypass read integrity."
      })
    });
    expect(result.status).toBe(503);
    expect(result.json).toMatchObject({ error: { code: "INTEGRITY_CHECK_FAILED" } });
    expectSafe(result);
    await expect(readdir(join(fixture.root, ".research", "initial-baseline-approvals", "journals"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("survives an aborted client and closes idempotently without exposing the token", async () => {
    const fixture = await createFixture();
    const handle = await start(fixture);
    const pending = httpRequest({ host: "127.0.0.1", port: handle.address.port, path: "/api/project", headers: { Host: `127.0.0.1:${handle.address.port}` } });
    pending.on("error", () => undefined);
    pending.destroy();
    const project = await call(handle, { path: "/api/project" });
    expect(project.status).toBe(200);
    expect(project.text).not.toContain(TEST_TOKEN);
    await expect(handle.close()).resolves.toBeUndefined();
    await expect(handle.close()).resolves.toBeUndefined();
  });
});
