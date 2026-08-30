import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { downloadSource } from "./download-source.js";
import type { SourcePack } from "./source-pack.js";

const source = (overrides: Partial<SourcePack["sources"][number]> = {}): SourcePack["sources"][number] => ({
  id: "source_example",
  title: "Example filing",
  publisher: "Example Company",
  sourceClass: "primary",
  sourceUrl: "https://example.com/filing.html",
  format: "html",
  window: "baseline",
  ...overrides
});

function response(body: string, url: string, headers: Record<string, string> = {}): Response {
  const result = new Response(body, { status: 200, headers });
  Object.defineProperty(result, "url", { value: url });
  return result;
}

describe("immutable source downloader", () => {
  it("writes content-addressed originals and a source lock without exposing credentials", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-download-"));
    const body = "official source content";
    const fetcher = async () => response(body, "https://example.com/final.html", {
      "content-type": "text/html",
      etag: "etag-1",
      "last-modified": "Wed, 21 Feb 2024 16:36:57 GMT"
    });

    try {
      const result = await downloadSource({
        projectRoot: root,
        source: source(),
        fetcher,
        now: "2026-08-30T00:00:00Z",
        env: {}
      });
      const expectedHash = createHash("sha256").update(body).digest("hex");

      expect(result.contentHash).toBe(expectedHash);
      expect(result.requestedUrl).toBe("https://example.com/filing.html");
      expect(result.finalUrl).toBe("https://example.com/final.html");
      expect(result.originalPath).toMatch(/^sources\/originals\/source_example\.html$/);
      expect(await readFile(join(root, result.originalPath), "utf8")).toBe(body);
      expect(result.byteSize).toBe(Buffer.byteLength(body));
      expect(result.etag).toBe("etag-1");
      expect(result.lastModified).toBe("Wed, 21 Feb 2024 16:36:57 GMT");
      await expect(access(join(root, "source-pack.lock.json"))).resolves.toBeUndefined();
      const lockText = await readFile(join(root, "source-pack.lock.json"), "utf8");
      expect(lockText).toContain(expectedHash);
      expect(lockText).not.toContain("private-user-agent-value");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("is idempotent for matching bytes and rejects changed bytes under the same source id", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-download-"));
    let body = "version one";
    const fetcher = async () => response(body, "https://example.com/filing.html");

    try {
      const first = await downloadSource({ projectRoot: root, source: source(), fetcher, now: "2026-08-30T00:00:00Z", env: {} });
      const duplicate = await downloadSource({ projectRoot: root, source: source({ title: "Renamed source" }), fetcher, now: "2026-08-31T00:00:00Z", env: {} });
      expect(duplicate.contentHash).toBe(first.contentHash);
      expect(await readFile(join(root, first.originalPath), "utf8")).toBe("version one");

      body = "version two";
      await expect(downloadSource({ projectRoot: root, source: source(), fetcher, now: "2026-09-01T00:00:00Z", env: {} })).rejects.toThrow(/changed|version/i);
      expect(await readFile(join(root, first.originalPath), "utf8")).toBe("version one");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("requires the SEC user-agent environment variable without including its value in errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-download-sec-"));
    const secretValue = "private-user-agent-value";
    let calls = 0;
    try {
      await expect(downloadSource({
        projectRoot: root,
        source: source({ sourceUrl: "https://www.sec.gov/Archives/example.htm", secRequestPolicy: { userAgentEnv: "FRH_SEC_USER_AGENT" } }),
        fetcher: async () => { calls += 1; return response("body", "https://www.sec.gov/Archives/example.htm"); },
        env: { FRH_SEC_USER_AGENT: undefined }
      })).rejects.toThrow(/FRH_SEC_USER_AGENT|user-agent/i);
      expect(calls).toBe(0);

      const error = await downloadSource({
        projectRoot: root,
        source: source({ sourceUrl: "https://www.sec.gov/Archives/example.htm", secRequestPolicy: { userAgentEnv: "FRH_SEC_USER_AGENT" } }),
        fetcher: async () => { throw new Error(secretValue); },
        env: { FRH_SEC_USER_AGENT: secretValue }
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(secretValue);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
