import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createResearchServer } from "./server.js";

const expectedTools = [
  "research_project_init",
  "research_project_status",
  "research_source_import",
  "research_source_index",
  "research_baseline_build",
  "research_baseline_promote",
  "research_context_get",
  "research_change_scan",
  "research_change_list",
  "research_change_get",
  "research_claim_list",
  "research_proposal_create",
  "research_proposal_review",
  "research_correction_record"
];

async function connectedClient() {
  const server = createResearchServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "contract-test-client", version: "0.1.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("research-core MCP server", () => {
  it("lists the complete company-generic tool surface", async () => {
    const { client } = await connectedClient();
    const result = await client.listTools();

    expect(result.tools.map((tool) => tool.name).sort()).toEqual([...expectedTools].sort());
    expect(result.tools.every((tool) => tool.description)).toBe(true);
  });

  it("invokes project init and returns a bounded structured summary", async () => {
    const root = await mkdtemp(join(tmpdir(), joinTempPrefix()));
    const { client } = await connectedClient();

    try {
      const result = await client.callTool({
        name: "research_project_init",
        arguments: {
          root,
          id: "project_acme",
          name: "Acme Research",
          primaryEntity: {
            id: "entity_acme",
            type: "company",
            name: "Acme Corporation",
            aliases: [],
            identifiers: { registry: "acme" }
          }
        }
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        id: "project_acme",
        profile: "company"
      });
      expect(JSON.stringify(result.structuredContent)).not.toContain("sources/");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("promotes a baseline candidate and reports the persisted accepted pointer", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-mcp-promote-"));
    const { client } = await connectedClient();

    try {
      await client.callTool({
        name: "research_project_init",
        arguments: {
          root,
          id: "project_acme",
          name: "Acme Research",
          primaryEntity: {
            id: "entity_acme",
            type: "company",
            name: "Acme Corporation",
            aliases: [],
            identifiers: { registry: "acme" }
          }
        }
      });
      const built = await client.callTool({
        name: "research_baseline_build",
        arguments: { projectRoot: root, baselineId: "candidate_acme" }
      });
      expect(built.structuredContent).toMatchObject({ status: "candidate", id: "candidate_acme" });
      await client.callTool({
        name: "research_baseline_promote",
        arguments: { projectRoot: root, candidateId: "candidate_acme" }
      });
      const status = await client.callTool({
        name: "research_project_status",
        arguments: { root }
      });

      expect(status.structuredContent).toMatchObject({ acceptedBaselineId: "candidate_acme" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function joinTempPrefix(): string {
  return "research-mcp-";
}
