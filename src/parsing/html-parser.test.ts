import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { writeParsedArtifacts, readParsedArtifacts } from "./artifact-store.js";
import { parseHtmlDocument } from "./html-parser.js";

const sourceHash = "c".repeat(64);

describe("generic deterministic HTML parser", () => {
  it("removes non-content nodes, associates sections, normalizes whitespace, and extracts table coordinates", async () => {
    const html = await readFile(resolve("fixtures/parsing/sample-inline-xbrl.html"), "utf8");
    const result = parseHtmlDocument({ sourceDocumentId: "doc_html", sourceClass: "primary", sourceHash, html, parserVersion: "html-v1" });
    const text = result.artifacts.filter((artifact) => artifact.kind === "text_block");
    const cells = result.artifacts.filter((artifact) => artifact.kind === "table_cell");

    expect(text.some((artifact) => artifact.normalizedText.includes("Navigation"))).toBe(false);
    expect(text).toEqual(expect.arrayContaining([
      expect.objectContaining({ normalizedText: "Demand remains steady across regions.", locator: expect.objectContaining({ section: "Operating update" }) }),
      expect.objectContaining({ normalizedText: "Whitespace is normalized without changing 1,500.", locator: expect.objectContaining({ section: "Selected metrics" }) })
    ]));
    expect(cells).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: "Selected metrics", rowLabel: "2025-Q1", columnLabel: "Revenue", normalizedText: "1,500" })
    ]));
    expect(result.coverage).toMatchObject({ textBlocks: expect.any(Number), tableCells: 6 });
    expect(result.warnings).toEqual([]);
    expect(result.artifacts.some((artifact) => "claim" in artifact || "investmentJudgment" in artifact)).toBe(false);
  });

  it("produces stable artifacts and can persist them through the bounded artifact store", async () => {
    const html = await readFile(resolve("fixtures/parsing/sample-inline-xbrl.html"), "utf8");
    const first = parseHtmlDocument({ sourceDocumentId: "doc_html", sourceClass: "primary", sourceHash, html, parserVersion: "html-v1" });
    const second = parseHtmlDocument({ sourceDocumentId: "doc_html", sourceClass: "primary", sourceHash, html, parserVersion: "html-v1" });
    expect(second).toEqual(first);

    const root = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(resolve(".tmp-html-store-")));
    try {
      await writeParsedArtifacts({ ...first, projectRoot: root, inputHash: sourceHash, parserName: "generic-html", artifacts: first.artifacts });
      expect(await readParsedArtifacts({ projectRoot: root, sourceDocumentId: "doc_html", parserVersion: "html-v1", parserName: "generic-html", inputHash: sourceHash })).toEqual(first.artifacts.slice().sort((left, right) => left.id.localeCompare(right.id)));
    } finally {
      await import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true }));
    }
  });
});
