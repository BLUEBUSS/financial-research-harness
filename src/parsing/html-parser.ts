import { load } from "cheerio";
import type { ParserInput, ParserResult } from "./parser-result.js";

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export function parseHtmlDocument(input: ParserInput & { html: string }): ParserResult {
  const document = load(input.html);
  document("script,style,nav,noscript,template").remove();
  const artifacts: ParserResult["artifacts"] = [];
  const sectionOffsets = new Map<string, number>();
  let currentSection = "document";
  let textBlockCount = 0;
  document("h1,h2,h3,h4,h5,h6,p,li,blockquote").each((_index, element) => {
    const tag = element.tagName.toLowerCase();
    const text = normalizeText(document(element).text());
    if (!text) return;
    if (/^h[1-6]$/u.test(tag)) {
      currentSection = text;
      if (!sectionOffsets.has(currentSection)) sectionOffsets.set(currentSection, 0);
      return;
    }
    if (element.parent && element.parent.type === "tag" && element.parent.name === "li" && tag === "p") return;
    const start = sectionOffsets.get(currentSection) ?? 0;
    const end = start + text.length;
    sectionOffsets.set(currentSection, end + 1);
    textBlockCount += 1;
    artifacts.push({
      kind: "text_block",
      id: `artifact_text_${textBlockCount}`,
      sourceDocumentId: input.sourceDocumentId,
      sourceHash: input.sourceHash,
      sourceClass: input.sourceClass,
      normalizedText: text,
      locator: { sourceHash: input.sourceHash, section: currentSection, charStart: start, charEnd: end },
      parserName: "generic-html",
      parserVersion: input.parserVersion,
      warnings: []
    });
  });

  let tableCellCount = 0;
  document("table").each((tableIndex, tableElement) => {
    const table = document(tableElement);
    const tableLabel = normalizeText(table.attr("data-label") ?? table.attr("aria-label") ?? `table_${tableIndex + 1}`);
    const rows = table.find("tr");
    const headers = rows.first().find("th,td").toArray().map((cell) => normalizeText(document(cell).text()));
    rows.each((rowIndex, rowElement) => {
      const cells = document(rowElement).find("th,td").toArray();
      const rowLabel = rowIndex === 0 ? "header" : normalizeText(document(cells[0]).text()) || `row_${rowIndex + 1}`;
      cells.forEach((cell, columnIndex) => {
        const normalizedText = normalizeText(document(cell).text());
        if (!normalizedText) return;
        const columnLabel = rowIndex === 0 ? normalizedText : headers[columnIndex] || `column_${columnIndex + 1}`;
        tableCellCount += 1;
        artifacts.push({
          kind: "table_cell",
          id: `artifact_table_${tableCellCount}`,
          sourceDocumentId: input.sourceDocumentId,
          sourceHash: input.sourceHash,
          sourceClass: input.sourceClass,
          normalizedText,
          table: tableLabel,
          rowLabel,
          columnLabel,
          locator: { sourceHash: input.sourceHash, table: tableLabel, row: rowLabel, column: columnLabel },
          parserName: "generic-html",
          parserVersion: input.parserVersion,
          warnings: []
        });
      });
    });
  });

  const warnings = artifacts.length === 0 ? ["empty-html-document"] : [];
  return {
    sourceDocumentId: input.sourceDocumentId,
    sourceClass: input.sourceClass,
    sourceHash: input.sourceHash,
    parserName: "generic-html",
    parserVersion: input.parserVersion,
    artifacts,
    coverage: { textBlocks: textBlockCount, tableCells: tableCellCount, sections: sectionOffsets.size },
    warnings,
    diagnostics: []
  };
}
