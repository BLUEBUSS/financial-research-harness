import { getDocument, PermissionFlag } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ParserInput, ParserResult } from "./parser-result.js";

interface PdfPageLike {
  getTextContent: () => Promise<{ items: Array<{ str?: string }> }>;
  cleanup?: () => void;
}

interface PdfDocumentLike {
  numPages: number;
  getPermissions?: () => Promise<number[] | null>;
  getPage: (pageNumber: number) => Promise<PdfPageLike>;
}

interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentLike>;
  destroy: () => Promise<void>;
}

export type PdfLoader = (input: { data: Uint8Array; useSystemFonts: boolean; verbosity: number }) => PdfLoadingTaskLike;
export interface PdfParseInput extends ParserInput {
  bytes: Uint8Array;
  loader?: PdfLoader;
}

export interface PdfParseSummary {
  pages: number;
  textPages: number;
  characterCount: number;
  warnings: string[];
  diagnostics: string[];
}

export interface PdfParseResult extends ParserResult {
  summary: PdfParseSummary;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function emptyResult(input: ParserInput, warnings: string[], diagnostics: string[], pages = 0): PdfParseResult {
  return {
    sourceDocumentId: input.sourceDocumentId,
    sourceClass: input.sourceClass,
    sourceHash: input.sourceHash,
    parserName: "pdfjs",
    parserVersion: input.parserVersion,
    artifacts: [],
    coverage: { pages, textPages: 0, characterCount: 0 },
    warnings,
    diagnostics,
    summary: { pages, textPages: 0, characterCount: 0, warnings, diagnostics }
  };
}

function failureFor(error: unknown): { warning: string; diagnostic: string } {
  const name = error instanceof Error ? error.name : "";
  if (name === "PasswordException") return { warning: "encrypted-or-restricted-pdf", diagnostic: "encrypted-or-restricted-pdf" };
  return { warning: "malformed-pdf", diagnostic: "malformed-pdf" };
}

export async function parsePdfDocument(input: PdfParseInput): Promise<PdfParseResult> {
  let document: PdfDocumentLike;
  let loadingTask: PdfLoadingTaskLike | undefined;
  try {
    const loader = input.loader ?? getDocument as unknown as PdfLoader;
    loadingTask = loader({ data: new Uint8Array(input.bytes), useSystemFonts: false, verbosity: 0 });
    document = await loadingTask.promise;
  } catch (error) {
    const failure = failureFor(error);
    return emptyResult(input, [failure.warning], [failure.diagnostic]);
  }

  try {
    const permissions = await document.getPermissions?.();
    if (permissions && !permissions.includes(PermissionFlag.COPY)) {
      await loadingTask?.destroy();
      loadingTask = undefined;
      return emptyResult(input, ["restricted-pdf"], ["restricted-pdf"], document.numPages);
    }
  } catch {
    await loadingTask?.destroy();
    loadingTask = undefined;
    return emptyResult(input, ["restricted-pdf"], ["restricted-pdf"], document.numPages);
  }

  const artifacts: ParserResult["artifacts"] = [];
  const warnings: string[] = [];
  const diagnostics: string[] = [];
  let textPages = 0;
  let characterCount = 0;
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const normalizedText = normalizeText(textContent.items.map((item) => "str" in item ? item.str : "").join(" "));
      if (!normalizedText) continue;
      textPages += 1;
      characterCount += normalizedText.length;
      artifacts.push({
        kind: "pdf_page_text",
        id: `artifact_pdf_page_${pageNumber}`,
        sourceDocumentId: input.sourceDocumentId,
        sourceHash: input.sourceHash,
        sourceClass: input.sourceClass,
        normalizedText,
        pageNumber,
        locator: { sourceHash: input.sourceHash, pageNumber },
        parserName: "pdfjs",
        parserVersion: input.parserVersion,
        warnings: []
      });
      page.cleanup?.();
    }
  } catch (error) {
    const failure = failureFor(error);
    warnings.push(failure.warning);
    diagnostics.push(failure.diagnostic);
    return emptyResult(input, warnings, diagnostics, document.numPages);
  } finally {
    await loadingTask?.destroy();
  }

  if (document.numPages === 0) {
    warnings.push("empty-pdf");
    diagnostics.push("empty-pdf");
  } else if (textPages === 0) {
    warnings.push("image-only-or-empty-pdf");
    diagnostics.push("image-only-or-empty-pdf");
  } else if (textPages < document.numPages) {
    warnings.push("low-text-coverage");
    diagnostics.push("low-text-coverage");
  }
  const coverage = { pages: document.numPages, textPages, characterCount };
  return {
    sourceDocumentId: input.sourceDocumentId,
    sourceClass: input.sourceClass,
    sourceHash: input.sourceHash,
    parserName: "pdfjs",
    parserVersion: input.parserVersion,
    artifacts: warnings.includes("image-only-or-empty-pdf") || warnings.includes("empty-pdf") ? [] : artifacts,
    coverage,
    warnings,
    diagnostics,
    summary: { ...coverage, warnings, diagnostics }
  };
}
