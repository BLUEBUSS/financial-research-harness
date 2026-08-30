import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSourceLock, upsertSourceLock, type SourceLockEntry } from "./source-lock.js";

const entry = (sourceId: string, contentHash = "a".repeat(64)): SourceLockEntry => ({
  sourceId,
  requestedUrl: `https://example.com/${sourceId}.html`,
  finalUrl: `https://example.com/${sourceId}.html`,
  observedAt: "2026-08-30T00:00:00Z",
  mediaType: "text/html",
  byteSize: 1,
  contentHash,
  originalPath: `sources/originals/sha256/${contentHash.slice(0, 2)}/${contentHash}.html`
});

describe("source lock concurrency and immutability", () => {
  it("keeps concurrent entries for different source ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-lock-"));
    const path = join(root, "source-pack.lock.json");
    try {
      await Promise.all([upsertSourceLock(path, entry("source_a")), upsertSourceLock(path, entry("source_b", "b".repeat(64)))]);
      expect((await readSourceLock(path)).sources.map((source) => source.sourceId).sort()).toEqual(["source_a", "source_b"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("allows a concurrent canonical retry but rejects same-id replacement", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-lock-same-"));
    const path = join(root, "source-pack.lock.json");
    try {
      const original = entry("source_a");
      await Promise.all([upsertSourceLock(path, original), upsertSourceLock(path, original)]);
      await expect(upsertSourceLock(path, entry("source_a", "c".repeat(64)))).rejects.toThrow(/immutable|existing|changed/i);
      expect((await readSourceLock(path)).sources[0]?.contentHash).toBe(original.contentHash);
      expect(await readFile(path, "utf8")).toContain(original.contentHash);
      await expect(upsertSourceLock(path, { ...original, requestedUrl: "https://example.com/changed.html" })).rejects.toThrow(/immutable|existing|changed/i);
      await expect(upsertSourceLock(path, { ...original, requestedUrl: "http://example.com/insecure.html" })).rejects.toThrow(/HTTPS|URL/i);
      await expect(upsertSourceLock(path, { ...original, originalPath: "sources/originals/source_a.html" })).rejects.toThrow(/hash|original/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
