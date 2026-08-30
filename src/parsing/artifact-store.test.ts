import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ParsedArtifactSchema, type ParsedArtifact } from "../domain/schemas.js";
import { readParsedArtifacts, writeParsedArtifacts } from "./artifact-store.js";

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
    normalizedValue: 100,
    unit: "USD",
    period: { kind: "instant", instant: "2025-01-26" },
    locator: { sourceHash, concept: "us-gaap:Revenue", contextId: "ctx_1", occurrence: 1 },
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
      expect(first.artifactsPath).toBe("extracted/doc_example/html-v1/artifacts.jsonl");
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
        kind: "parsed-artifact-manifest",
        version: 1,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: "b".repeat(64),
        artifactCount: 1,
        warnings: [],
        coverage: {}
      })}\n`);
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1", inputHash: "b".repeat(64) })).rejects.toThrow(/identity|hash/i);

      await writeFile(manifestPath, `${JSON.stringify({
        kind: "parsed-artifact-manifest",
        version: 1,
        sourceDocumentId: "doc_example",
        parserName: "generic-html",
        parserVersion: "html-v1",
        inputHash: sourceHash,
        artifactCount: 9,
        warnings: [],
        coverage: {}
      })}\n`);
      await expect(readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_example", parserVersion: "html-v1" })).rejects.toThrow(/count/i);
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
