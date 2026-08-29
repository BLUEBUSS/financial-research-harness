import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SourceClassSchema } from "../../domain/schemas.js";
import { importSourceDocument } from "../../source/import-source.js";
import { rebuildIndex } from "../../index-db/rebuild.js";
import { absolutePathSchema, errorResult, successResult } from "../register-tools.js";

export function registerSourceTools(server: McpServer): void {
  server.registerTool(
    "research_source_import",
    {
      title: "Import source document",
      description: "Append an immutable local source document and return its document identity and metadata pointer.",
      inputSchema: {
        projectRoot: absolutePathSchema,
        inputPath: absolutePathSchema,
        sourceClass: SourceClassSchema,
        publisher: z.string().min(1),
        sourceUrl: z.string().url().optional(),
        publishedAt: z.string().min(1).optional(),
        upstreamSourceId: z.string().min(1).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async (input) => {
      try {
        const document = await importSourceDocument(input);
        return successResult({
          documentId: document.id,
          sourceClass: document.sourceClass,
          originalPath: document.originalPath,
          metadataPath: document.extractedPath,
          contentHash: document.contentHash
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_source_index",
    {
      title: "Rebuild research source index",
      description: "Rebuild the local SQLite index from project files without changing source or research state files.",
      inputSchema: { projectRoot: absolutePathSchema },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ projectRoot }) => {
      try {
        const result = await rebuildIndex(projectRoot);
        return successResult({ databasePath: result.databasePath, counts: result.counts });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
