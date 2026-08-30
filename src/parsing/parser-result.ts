import type { ParsedArtifact, SourceDocument } from "../domain/schemas.js";

export interface ParserInput {
  sourceDocumentId: string;
  sourceClass: SourceDocument["sourceClass"];
  sourceHash: string;
  parserVersion: string;
  html?: string;
}

export interface ParserResult {
  sourceDocumentId: string;
  sourceClass: SourceDocument["sourceClass"];
  sourceHash: string;
  parserName: string;
  parserVersion: string;
  artifacts: ParsedArtifact[];
  coverage: Record<string, unknown>;
  warnings: string[];
  diagnostics: string[];
}
