import { createHash } from "node:crypto";
import { mkdir, readFile, mkdtemp, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ParsedArtifactSchema, type ParsedArtifact } from "../domain/schemas.js";
import { ParsedArtifactStoreReadError, readParsedArtifactById, readParsedArtifacts, writeParsedArtifacts } from "./artifact-store.js";

const sourceHash = "a".repeat(64);

const artifacts: ParsedArtifact[] = [
  {
    kind: "text_block",
    id: "artifact_text",
    sourceDocumentId: "doc_example",
    sourceHash,
    sourceClass: "primary",
    normalizedText: "Demand remains strong.",
    locator: { sourceHash, section: "Management Discussion", charStart: 10, charEnd: 32 },
    parserName: "generic-html",
    parserVersion: "html-v1",
    warnings: []
  },
  {
    kind: "table_cell",
    id: "artifact_table",
    sourceDocumentId: "doc_example",
    sourceHash,
    sourceClass: "primary",
    normalizedText: "$100",
    table: "Revenue",
    rowLabel: "2025",
    columnLabel: "Q1",
    locator: { sourceHash, table: "Revenue", row: "2025", column: "Q1" },
    parserName: "generic-html",
    parserVersion: "html-v1",
    warnings: []
  },
  {
    kind: "xbrl_fact",
    id: "artifact_xbrl",
    sourceDocumentId: "doc_example",
    sourceHash,
    sourceClass: "primary",
    concept: "us-gaap:Revenue",
    normalizedValue: "100",
    contextId: "ctx_1",
    contextScope: "consolidated",
    dimensions: [],
    unit: "USD",
    period: { kind: "instant", instant: "2025-01-26" },
    locator: { sourceHash, concept: "us-gaap:Revenue", contextId: "ctx_1", occurrence: 1, contextScope: "consolidated", dimensions: [] },
    parserName: "inline-xbrl",
    parserVersion: "xbrl-v1",
    warnings: []
  },
  {
    kind: "pdf_page_text",
    id: "artifact_pdf",
    sourceDocumentId: "doc_example",
    sourceHash,
    sourceClass: "primary",
    normalizedText: "Outlook",
    pageNumber: 1,
    locator: { sourceHash, pageNumber: 1 },
    parserName: "generic-pdf",
    parserVersion: "pdf-v1",
    warnings: ["layout-preserved"]
  }
];

describe("ParsedArtifact contract", () => {
  it("accepts text, table, XBRL, and PDF page artifacts", () => {
    for (const artifact of artifacts) expect(ParsedArtifactSchema.parse(artifact)).toEqual(artifact);
  });

  it("roundtrips XBRL context semantics and rejects a tampered scope", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-xbrl-scope-"));
    try {
      const written = await writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "inline-xbrl", parserVersion: "xbrl-v1", inputHash: sourceHash, artifacts: [artifacts[2]!], warnings: [], coverage: { facts: 1 } });
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "xbrl-v1", parserName: "inline-xbrl", inputHash: sourceHash })).toEqual([artifacts[2]]);
      const path = join(root, written.artifactsPath);
      const original = await readFile(path, "utf8");
      await writeFile(path, original.replace('"contextScope":"consolidated"', '"contextScope":"dimensional"'), "utf8");
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "xbrl-v1" })).rejects.toThrow(/content hash|integrity|locator/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an artifact without a source hash or addressable position", () => {
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[0], sourceHash: undefined })).toThrow(/hash/i);
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[3], locator: { sourceHash } })).toThrow(/page|locator/i);
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[3], pageNumber: 0, locator: { sourceHash, pageNumber: 0 } })).toThrow(/page/i);
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[1], locator: { sourceHash, table: "Other", row: "2025", column: "Q1" } })).toThrow(/table|locator/i);
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[2], locator: { sourceHash, concept: "us-gaap:Revenue", contextId: "ctx_1" } })).toThrow(/occurrence|locator/i);
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[2], normalizedValue: undefined })).toThrow(/value|undefined/i);
    expect(() => ParsedArtifactSchema.parse({ ...artifacts[2], normalizedValue: BigInt(1) })).toThrow(/value|JSON|serial/i);
  });
});

describe("parsed artifact store", () => {
  it("rejects a parser directory junction before creating its mutex database outside the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-junction-root-"));
    const outside = await mkdtemp(join(tmpdir(), "artifact-store-junction-outside-"));
    const sourceDirectory = `id_${createHash("sha256").update("doc_example", "utf8").digest("hex")}`;
    const parserDirectory = `id_${createHash("sha256").update("html-v1", "utf8").digest("hex")}`;
    const parserPointer = `extracted/${sourceDirectory}/${parserDirectory}`;
    try {
      await mkdir(join(root, "extracted", sourceDirectory), { recursive: true });
      await symlink(outside, join(root, "extracted", sourceDirectory, parserDirectory), process.platform === "win32" ? "junction" : "dir");

      const failure = await readParsedArtifactById({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserVersion: "html-v1",
        artifactId: "artifact_text"
      }).catch((error) => error);

      expect(failure).toBeInstanceOf(ParsedArtifactStoreReadError);
      expect(await readdir(outside)).toEqual([]);
      expect(failure).toMatchObject({ pointer: parserPointer });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("streams one exact bounded artifact without retaining or returning unrelated artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-exact-"));
    try {
      const written = await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: artifacts.slice(0, 2),
        warnings: [],
        coverage: {}
      });
      const exact = await readParsedArtifactById({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifactId: "artifact_table"
      });
      expect(exact).toMatchObject({ artifact: { id: "artifact_table", kind: "table_cell" }, artifactsPath: written.artifactsPath, manifestPath: written.manifestPath });
      expect(await readParsedArtifactById({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", artifactId: "artifact_missing" }).catch((error) => error)).toMatchObject({ pointer: written.artifactsPath });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an oversized exact-artifact JSONL before parsing", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-exact-oversized-"));
    try {
      const written = await writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[0]!], warnings: [], coverage: {} });
      await truncate(join(root, written.artifactsPath), 64 * 1024 * 1024 + 1);
      const failure = await readParsedArtifactById({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", artifactId: "artifact_text" }).catch((error) => error);
      expect(failure).toMatchObject({ pointer: written.artifactsPath });
      expect(failure.message).toMatch(/bounded|size|large/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an oversized exact-artifact manifest before JSON parsing", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-exact-manifest-oversized-"));
    try {
      const written = await writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[0]!], warnings: [], coverage: {} });
      await truncate(join(root, written.manifestPath), 4 * 1024 * 1024 + 1);
      const failure = await readParsedArtifactById({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", artifactId: "artifact_text" }).catch((error) => error);
      expect(failure).toMatchObject({ pointer: written.manifestPath });
      expect(failure.message).toMatch(/bounded|size|large/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects semantically equivalent non-canonical raw JSONL bytes even when the manifest raw hash is recomputed", async () => {
    const mutations = [
      (raw: string) => {
        const object = JSON.parse(raw.trim());
        return `${JSON.stringify(Object.fromEntries(Object.entries(object).reverse()))}\n`;
      },
      (raw: string) => raw.replace("{", "{ "),
      (raw: string) => raw.replaceAll("\n", "\r\n"),
      (raw: string) => raw.trimEnd()
    ];
    for (const mutate of mutations) {
      const root = await mkdtemp(join(tmpdir(), "artifact-store-exact-raw-bytes-"));
      try {
        const written = await writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[0]!], warnings: [], coverage: {} });
        const artifactsPath = join(root, written.artifactsPath);
        const manifestPath = join(root, written.manifestPath);
        const mutated = mutate(await readFile(artifactsPath, "utf8"));
        await writeFile(artifactsPath, mutated, "utf8");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.artifactsHash = createHash("sha256").update(mutated, "utf8").digest("hex");
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        const failure = await readParsedArtifactById({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", artifactId: "artifact_text" }).catch((error) => error);
        expect(failure).toMatchObject({ pointer: written.artifactsPath });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("assembles a near-limit line from many tiny chunks once and rejects an independent overline limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-exact-multichunk-line-"));
    try {
      const normalizedText = "x".repeat(256 * 1024);
      const largeArtifact: ParsedArtifact = {
        kind: "text_block",
        id: "artifact_large_line",
        sourceDocumentId: "doc_example",
        sourceHash,
        sourceClass: "primary",
        normalizedText,
        locator: { sourceHash, section: "Large bounded page", charStart: 0, charEnd: normalizedText.length },
        parserName: "generic-html",
        parserVersion: "html-v1",
        warnings: []
      };
      const written = await writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [largeArtifact], warnings: [], coverage: {} });
      await expect(readParsedArtifactById({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserVersion: "html-v1",
        artifactId: largeArtifact.id,
        maxLineBytes: 512 * 1024,
        streamHighWaterMark: 31
      })).resolves.toMatchObject({ artifact: { id: largeArtifact.id }, artifactsPath: written.artifactsPath });
      expect(await readParsedArtifactById({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserVersion: "html-v1",
        artifactId: largeArtifact.id,
        maxLineBytes: 1_024,
        streamHighWaterMark: 31
      }).catch((error) => error)).toMatchObject({ pointer: written.artifactsPath });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 10_000);

  it("appends artifacts and writes a manifest, while reruns remain idempotent", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-"));
    try {
      const first = await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: artifacts.slice(0, 2),
        warnings: ["one warning"],
        coverage: { sections: ["Management Discussion"], complete: false }
      });
      const second = await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: artifacts.slice(0, 2),
        warnings: [],
        coverage: { sections: ["Management Discussion"], complete: false }
      });
      const appended = await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: [{
          kind: "text_block",
          id: "artifact_text_2",
          sourceDocumentId: "doc_example",
          sourceHash,
          sourceClass: "primary",
          normalizedText: "Supply remains constrained.",
          locator: { sourceHash, section: "Management Discussion", charStart: 40, charEnd: 67 },
          parserName: "generic-html",
          parserVersion: "html-v1",
          warnings: []
        }],
        warnings: [],
        coverage: { sections: ["Management Discussion"], complete: true }
      });

      expect(first.artifactCount).toBe(2);
      expect(second.artifactCount).toBe(2);
      expect(appended.artifactCount).toBe(3);
      expect(first.artifactsPath).toMatch(/^extracted\/id_[0-9a-f]{64}\/id_[0-9a-f]{64}\/artifacts\.jsonl$/);
      const lines = (await readFile(join(root, first.artifactsPath), "utf8")).trim().split("\n");
      expect(lines).toHaveLength(3);
      expect(JSON.parse(await readFile(join(root, first.manifestPath), "utf8"))).toMatchObject({ artifactCount: 3, inputHash: sourceHash });
      expect((await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1" }))).toHaveLength(3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails closed when a parser rerun presents a different input hash", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-hash-"));
    try {
      await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: artifacts.slice(0, 1),
        warnings: [],
        coverage: {}
      });
      await expect(writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: "b".repeat(64),
        artifacts: artifacts.slice(0, 1),
        warnings: [],
        coverage: {}
      })).rejects.toThrow(/input hash/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not adopt orphan artifacts or inconsistent manifests", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-orphan-"));
    try {
      const written = await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: artifacts.slice(0, 1),
        warnings: [],
        coverage: {}
      });
      const manifestPath = join(root, written.manifestPath);
      const validManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
      await rm(manifestPath);
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1" })).rejects.toThrow(/manifest|orphan/i);
      await expect(writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: "b".repeat(64),
        artifacts: [],
        warnings: [],
        coverage: {}
      })).rejects.toThrow(/manifest|hash|orphan/i);

      await writeFile(manifestPath, `${JSON.stringify({
        ...validManifest,
        inputHash: "b".repeat(64)
      })}\n`);
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", inputHash: "b".repeat(64) })).rejects.toThrow(/identity|hash/i);

      await writeFile(manifestPath, `${JSON.stringify({
        ...validManifest,
        artifactCount: 9
      })}\n`);
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1" })).rejects.toThrow(/count/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects direct content tampering even when object identity is unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-tamper-"));
    try {
      const written = await writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: artifacts.slice(0, 1),
        warnings: [],
        coverage: {}
      });
      const artifactPath = join(root, written.artifactsPath);
      const original = await readFile(artifactPath, "utf8");
      await writeFile(artifactPath, original.replace("Demand remains strong.", "Tampered but same identity."), "utf8");
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1" })).rejects.toThrow(/content hash/i);
      expect(await readParsedArtifactById({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", artifactId: "artifact_text" }).catch((error) => error)).toMatchObject({ pointer: written.artifactsPath });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("maps case-folding and reserved artifact ids to distinct safe directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-paths-"));
    try {
      const results = await Promise.all(["doc", "DOC", "CON", "doc."].map((sourceDocumentId) => writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId,
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: [],
        warnings: [],
        coverage: {}
      })));
      expect(new Set(results.map((result) => result.artifactsPath)).size).toBe(4);
      expect(results.every((result) => !result.artifactsPath.includes("CON") && !result.artifactsPath.endsWith("."))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("serializes only JSON-safe values and locks concurrent appends", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-store-concurrent-"));
    try {
      await expect(writeParsedArtifacts({
        projectRoot: root,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifacts: [],
        warnings: [],
        coverage: { incomplete: undefined }
      })).rejects.toThrow(/JSON|serial|coverage/i);
      await Promise.all([
        writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[0]], warnings: [], coverage: {} }),
        writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[1]], warnings: [], coverage: {} })
      ]);
      await Promise.all([
        writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[0]], warnings: [], coverage: {} }),
        writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "generic-html", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [artifacts[0]], warnings: [], coverage: {} })
      ]);
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1" })).toHaveLength(2);
      await expect(writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserName: "other-parser", parserVersion: "html-v1", inputHash: sourceHash, artifacts: [], warnings: [], coverage: {} })).rejects.toThrow(/identity|parser/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
