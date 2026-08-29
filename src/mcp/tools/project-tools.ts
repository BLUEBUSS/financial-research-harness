import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { EntitySchema } from "../../domain/schemas.js";
import { initializeProject } from "../../project/initialize.js";
import { parseManifest } from "../../project/manifest.js";
import { absolutePathSchema, errorResult, successResult } from "../register-tools.js";

export function registerProjectTools(server: McpServer): void {
  server.registerTool(
    "research_project_init",
    {
      title: "Initialize research project",
      description: "Create a company-generic local research project without overwriting an existing manifest.",
      inputSchema: {
        root: absolutePathSchema.describe("Absolute project directory path"),
        id: z.string().min(1).describe("Stable project id"),
        name: z.string().min(1).describe("Project display name"),
        primaryEntity: z.record(z.string(), z.unknown()).describe("Primary company entity")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ root, id, name, primaryEntity }) => {
      try {
        const entity = EntitySchema.parse(primaryEntity);
        const result = await initializeProject({ root, id, name, primaryEntity: entity });
        const manifest = parseManifest(await readFile(result.manifestPath, "utf8"));
        return successResult({
          id: manifest.id,
          name: manifest.name,
          profile: manifest.profile,
          primaryEntityId: manifest.primaryEntityId,
          manifestPath: result.manifestPath,
          createdPathCount: result.createdPaths.length
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "research_project_status",
    {
      title: "Read research project status",
      description: "Read a concise manifest status summary and pointers; never returns a full project dump.",
      inputSchema: { root: absolutePathSchema.describe("Absolute project directory path") },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ root }) => {
      try {
        const manifest = parseManifest(await readFile(`${root}/research-project.yaml`, "utf8"));
        return successResult({
          id: manifest.id,
          name: manifest.name,
          profile: manifest.profile,
          status: manifest.status,
          primaryEntityId: manifest.primaryEntityId,
          acceptedBaselineId: manifest.acceptedBaselineId,
          statePaths: manifest.context.defaultStatePaths
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
