import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PermissionFlag } from "pdfjs-dist/legacy/build/pdf.mjs";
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

  it("detects a valid blank page through the real PDF.js text path", async () => {
    const bytes = await readFile(resolve("fixtures/parsing/sample-blank.pdf"));
    const result = await parsePdfDocument({ sourceDocumentId: "doc_blank", sourceClass: "primary", sourceHash, bytes, parserVersion: "pdf-v1" });
    expect(result.artifacts).toEqual([]);
    expect(result.diagnostics).toContain("image-only-or-empty-pdf");
    expect(result.summary.pages).toBe(1);
  });

  it("fails closed before page extraction when PDF permissions exclude text copy", async () => {
    let pageCalls = 0;
    const loader = () => ({
      promise: Promise.resolve({
        numPages: 1,
        getPermissions: async () => new Set([PermissionFlag.PRINT]),
        getPage: async () => { pageCalls += 1; throw new Error("must not read page"); }
      }),
      destroy: async () => undefined
    });
    const result = await parsePdfDocument({ sourceDocumentId: "doc_restricted", sourceClass: "primary", sourceHash, bytes: new Uint8Array(), parserVersion: "pdf-v1", loader });
    expect(result.artifacts).toEqual([]);
    expect(result.diagnostics).toContain("restricted-pdf");
    expect(pageCalls).toBe(0);
  });

  it("maps password and permission loader failures to explicit diagnostics", async () => {
    const passwordLoader = () => ({ promise: Promise.reject(Object.assign(new Error("private password"), { name: "PasswordException" })), destroy: async () => undefined });
    const permissionLoader = () => ({ promise: Promise.resolve({ numPages: 1, getPermissions: async () => { throw new Error("permission read failed"); }, getPage: async () => { throw new Error("must not read page"); } }), destroy: async () => undefined });
    await expect(parsePdfDocument({ sourceDocumentId: "doc_password", sourceClass: "primary", sourceHash, bytes: new Uint8Array(), parserVersion: "pdf-v1", loader: passwordLoader })).resolves.toMatchObject({ diagnostics: ["encrypted-or-restricted-pdf"], artifacts: [] });
    await expect(parsePdfDocument({ sourceDocumentId: "doc_permission_error", sourceClass: "primary", sourceHash, bytes: new Uint8Array(), parserVersion: "pdf-v1", loader: permissionLoader })).resolves.toMatchObject({ diagnostics: ["restricted-pdf"], artifacts: [] });
  });

  it("handles null, allowed, and denied Set permissions before page extraction", async () => {
    const page = { getTextContent: async () => ({ items: [{ str: "allowed" }] }) };
    const run = (permissions: Set<number> | null, calls: { pages: number }) => () => ({
      promise: Promise.resolve({ numPages: 1, getPermissions: async () => permissions, getPage: async () => { calls.pages += 1; return page; } }),
      destroy: async () => undefined
    });
    const nullCalls = { pages: 0 };
    const nullResult = await parsePdfDocument({ sourceDocumentId: "doc_null_permissions", sourceClass: "primary", sourceHash, bytes: new Uint8Array(), parserVersion: "pdf-v1", loader: run(null, nullCalls) });
    expect(nullResult.artifacts).toHaveLength(1);
    expect(nullCalls.pages).toBe(1);

    const allowedCalls = { pages: 0 };
    const allowedResult = await parsePdfDocument({ sourceDocumentId: "doc_allowed_permissions", sourceClass: "primary", sourceHash, bytes: new Uint8Array(), parserVersion: "pdf-v1", loader: run(new Set([PermissionFlag.COPY]), allowedCalls) });
    expect(allowedResult.artifacts).toHaveLength(1);
    expect(allowedCalls.pages).toBe(1);

    const deniedCalls = { pages: 0 };
    const deniedResult = await parsePdfDocument({ sourceDocumentId: "doc_denied_permissions", sourceClass: "primary", sourceHash, bytes: new Uint8Array(), parserVersion: "pdf-v1", loader: run(new Set([PermissionFlag.PRINT]), deniedCalls) });
    expect(deniedResult.diagnostics).toContain("restricted-pdf");
    expect(deniedCalls.pages).toBe(0);
  });
});
