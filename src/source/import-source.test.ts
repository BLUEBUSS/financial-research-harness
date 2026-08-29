import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importSourceDocument } from "./import-source.js";

describe("source document import", () => {
  it("hashes bytes and stores an immutable primary original with metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-source-"));
    const inputPath = join(root, "quarterly-report.pdf");
    const bytes = Buffer.from("source bytes");
    await writeFile(inputPath, bytes);

    try {
      const document = await importSourceDocument({
        projectRoot: root,
        inputPath,
        sourceClass: "primary",
        publisher: "Example Company",
        sourceUrl: "https://example.com/report",
        publishedAt: "2026-08-29T00:00:00Z",
        upstreamSourceId: "upstream_report_1",
        now: "2026-08-30T00:00:00Z"
      });

      expect(document.id).toBe(`doc_${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`);
      expect(document.contentHash).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(document.originalPath).toMatch(/^sources\/official\//);
      expect(document.publisher).toBe("Example Company");
      expect(document.sourceUrl).toBe("https://example.com/report");
      expect(document.upstreamSourceId).toBe("upstream_report_1");
      expect(await readFile(join(root, document.originalPath))).toEqual(bytes);

      const metadataPath = join(root, "extracted", "documents", document.id, "metadata.json");
      const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
      expect(metadata.contentHash).toBe(document.contentHash);
      expect(metadata.originalPath).toBe(document.originalPath);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("deduplicates identical bytes and creates a new version for changed bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-source-"));
    const firstInput = join(root, "report.pdf");
    const secondInput = join(root, "renamed-report.pdf");
    await writeFile(firstInput, "first version");
    await writeFile(secondInput, "first version");

    try {
      const first = await importSourceDocument({
        projectRoot: root,
        inputPath: firstInput,
        sourceClass: "primary",
        publisher: "Example Company",
        now: "2026-08-30T00:00:00Z"
      });
      const duplicate = await importSourceDocument({
        projectRoot: root,
        inputPath: secondInput,
        sourceClass: "primary",
        publisher: "Example Company",
        now: "2026-08-31T00:00:00Z"
      });

      expect(duplicate.id).toBe(first.id);
      expect(duplicate.originalPath).toBe(first.originalPath);

      await writeFile(firstInput, "changed version");
      const changed = await importSourceDocument({
        projectRoot: root,
        inputPath: firstInput,
        sourceClass: "primary",
        publisher: "Example Company",
        now: "2026-09-01T00:00:00Z"
      });

      expect(changed.id).not.toBe(first.id);
      expect(await readFile(join(root, first.originalPath), "utf8")).toBe("first version");
      expect(await readFile(join(root, changed.originalPath), "utf8")).toBe("changed version");
      expect(await readdir(join(root, "extracted", "documents"))).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a source class that could escape the project source directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-source-"));
    const inputPath = join(root, "report.pdf");
    await writeFile(inputPath, "source bytes");

    try {
      await expect(
        importSourceDocument({
          projectRoot: root,
          inputPath,
          sourceClass: "../../outside" as "primary",
          publisher: "Example Company"
        })
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
