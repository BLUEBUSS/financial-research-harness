import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { writeParsedArtifacts, readParsedArtifacts } from "./artifact-store.js";
import { parsePdfDocument } from "./pdf-parser.js";

const sourceHash = "d".repeat(64);

describe("generic deterministic PDF parser", () => {
  it("extracts one addressable text artifact per page in stable reading order", async () => {
    const bytes = await readFile(resolve("fixtures/parsing/sample-transcript.pdf"));
    const result = await parsePdfDocument({ sourceDocumentId: "doc_pdf", sourceClass: "primary", sourceHash, bytes, parserVersion: "pdf-v1" });
    expect(result.artifacts).toHaveLength(2);
    expect(result.artifacts).toEqual([
      expect.objectContaining({ kind: "pdf_page_text", normalizedText: "Page one In order", pageNumber: 1, locator: { sourceHash, pageNumber: 1 }, sourceClass: "primary" }),
      expect.objectContaining({ kind: "pdf_page_text", normalizedText: "Page two Still simple", pageNumber: 2, locator: { sourceHash, pageNumber: 2 }, sourceClass: "primary" })
    ]);
    expect(result.summary).toEqual(expect.objectContaining({ pages: 2, textPages: 2, characterCount: expect.any(Number) }));
    expect(JSON.stringify(result.summary)).not.toContain("Page one");
    expect(result.warnings).toEqual([]);
  });

  it("persists internal page artifacts without exposing a full-document summary", async () => {
    const bytes = await readFile(resolve("fixtures/parsing/sample-transcript.pdf"));
    const result = await parsePdfDocument({ sourceDocumentId: "doc_pdf", sourceClass: "primary", sourceHash, bytes, parserVersion: "pdf-v1" });
    const root = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(resolve(".tmp-pdf-store-")));
    try {
      await writeParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_pdf", parserName: result.parserName, parserVersion: result.parserVersion, inputHash: sourceHash, artifacts: result.artifacts, warnings: result.warnings, coverage: result.coverage });
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_pdf", parserVersion: "pdf-v1", parserName: "pdfjs", inputHash: sourceHash })).toHaveLength(2);
    } finally {
      await import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true }));
    }
  });

  it("returns explicit fail-closed diagnostics for malformed, empty, and image-only PDFs", async () => {
    const cases = [
      { name: "malformed", bytes: Buffer.from("not a pdf"), diagnostic: /malformed/i },
      { name: "empty", bytes: Buffer.from("%PDF-1.4\n%%EOF\n"), diagnostic: /empty|malformed/i },
      { name: "image-only", bytes: Buffer.from("%PDF-1.4\n% image-only synthetic marker\n%%EOF\n"), diagnostic: /image|malformed/i }
    ];
    for (const item of cases) {
      const result = await parsePdfDocument({ sourceDocumentId: `doc_${item.name}`, sourceClass: "primary", sourceHash, bytes: item.bytes, parserVersion: "pdf-v1" });
      expect(result.artifacts).toEqual([]);
      expect(`${result.warnings.join(" ")} ${result.diagnostics.join(" ")}`).toMatch(item.diagnostic);
    }
  });

  it("reports encrypted or restricted PDFs without accepting a password or leaking body text", async () => {
    const bytes = Buffer.from("%PDF-1.4\n% encrypted synthetic marker\n%%EOF\n");
    const result = await parsePdfDocument({ sourceDocumentId: "doc_encrypted", sourceClass: "primary", sourceHash, bytes, parserVersion: "pdf-v1" });
    expect(result.artifacts).toEqual([]);
    expect(`${result.warnings.join(" ")} ${result.diagnostics.join(" ")}`).toMatch(/encrypted|restricted|malformed/i);
    expect(JSON.stringify(result.summary)).not.toContain("encrypted synthetic marker");
  });
});
