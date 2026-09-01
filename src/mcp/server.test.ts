import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createResearchServer } from "./server.js";
import { initializeProject } from "../project/initialize.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { ClaimSchema, InitialBaselineApprovalRequestSchema } from "../domain/schemas.js";
import { buildBaselineCandidate } from "../project/baseline-candidate.js";
import { parseManifest } from "../project/manifest.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { approveInitialBaseline } from "../project/initial-baseline-approval.js";

const expectedTools = [
  "research_project_init",
  "research_project_status",
  "research_source_import",
  "research_source_index",
  "research_baseline_build",
  "research_initial_baseline_approve",
  "research_baseline_promote",
  "research_context_get",
  "research_change_prepare",
  "research_change_commit",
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

const MCP_CLAIM_SENTINEL = "MCP_CLAIM_BODY_SENTINEL_MUST_NOT_LEAK";

async function createMcpInitialApprovalFixture() {
  const root = await mkdtemp(join(tmpdir(), "research-mcp-initial-approval-"));
  await initializeProject({
    root,
    id: "project_mcp_acme",
    name: "MCP Acme Research",
    primaryEntity: { id: "entity_mcp_acme", type: "company", name: "MCP Acme", aliases: [], identifiers: { registry: "mcp-acme" } },
    now: "2026-09-01T00:00:00Z"
  });
  const store = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  await store.write({
    id: "claim_demand", title: "Demand", statement: "Demand remains durable.", status: "draft", evidenceStrength: "insufficient",
    evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 1, updatedAt: "2026-09-01T00:00:00Z"
  }, `# Demand\n\n${MCP_CLAIM_SENTINEL}\n`);
  await store.write({
    id: "claim_supply", title: "Supply", statement: "Supply conversion remains constrained.", status: "draft", evidenceStrength: "insufficient",
    evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [], version: 1, updatedAt: "2026-09-01T00:00:00Z"
  }, "# Supply\n");
  const candidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_mcp_acme", now: "2026-09-01T01:00:00Z" });
  const claimApprovals = Object.entries(candidate.claimVersions).map(([claimId, expectedVersion]) => ({
    claimId,
    expectedVersion,
    expectedClaimHash: candidate.contentBindings.claims[claimId],
    expectedEvidenceStrength: "insufficient"
  }));
  return { root, store, candidate, claimApprovals };
}

function mcpInitialApprovalArguments(fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>, reason: string) {
  return {
    projectRoot: fixture.root,
    candidateId: fixture.candidate.id,
    expectedCandidateHash: fixture.candidate.candidateHash,
    claimApprovals: fixture.claimApprovals,
    reviewer: "project_owner",
    reason
  };
}

function mcpInitialApprovalRequest(fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>, reason: string) {
  const { projectRoot: _projectRoot, ...approvalFields } = mcpInitialApprovalArguments(fixture, reason);
  return InitialBaselineApprovalRequestSchema.parse({
    kind: "initial_baseline_approval_request",
    projectId: "project_mcp_acme",
    ...approvalFields
  });
}

describe("research-core MCP server", () => {
  it("lists the complete company-generic tool surface", async () => {
    const { client } = await connectedClient();
    const result = await client.listTools();

    expect(result.tools.map((tool) => tool.name).sort()).toEqual([...expectedTools].sort());
    expect(result.tools.every((tool) => tool.description)).toBe(true);
    const approval = result.tools.find((tool) => tool.name === "research_initial_baseline_approve");
    const inputSchema = approval?.inputSchema as {
      type?: string;
      required?: string[];
      additionalProperties?: boolean;
      properties?: Record<string, Record<string, unknown>>;
    };
    expect(inputSchema).toMatchObject({ type: "object", additionalProperties: true });
    expect([...(inputSchema.required ?? [])].sort()).toEqual([
      "candidateId", "claimApprovals", "expectedCandidateHash", "projectRoot", "reason", "reviewer"
    ]);
    expect(Object.keys(inputSchema.properties ?? {}).sort()).toEqual([
      "candidateId", "claimApprovals", "expectedCandidateHash", "projectRoot", "reason", "reviewer"
    ]);
    expect(inputSchema.properties).toMatchObject({
      projectRoot: { type: "string", maxLength: 4096 },
      candidateId: { type: "string", maxLength: 128 },
      expectedCandidateHash: { type: "string", minLength: 64, maxLength: 64 },
      reviewer: { type: "string", maxLength: 128 },
      reason: { type: "string", maxLength: 2000 },
      claimApprovals: { type: "array", minItems: 1, maxItems: 100 }
    });
    const approvalsSchema = inputSchema.properties?.claimApprovals as { items?: { required?: string[]; additionalProperties?: boolean; properties?: Record<string, Record<string, unknown>> } };
    expect(approvalsSchema.items).toMatchObject({ additionalProperties: true });
    expect([...(approvalsSchema.items?.required ?? [])].sort()).toEqual([
      "claimId", "expectedClaimHash", "expectedEvidenceStrength", "expectedVersion"
    ]);
    expect(approvalsSchema.items?.properties).toMatchObject({
      claimId: { type: "string", maxLength: 128 },
      expectedVersion: { type: "integer", minimum: 1 },
      expectedClaimHash: { type: "string", minLength: 64, maxLength: 64 },
      expectedEvidenceStrength: { type: "string", enum: ["insufficient", "weak", "moderate", "strong", "conflicted"] }
    });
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

  it("approves the complete initial baseline through a bounded idempotent MCP tool", async () => {
    const fixture = await createMcpInitialApprovalFixture();
    const { client } = await connectedClient();
    const request = {
      projectRoot: fixture.root,
      candidateId: fixture.candidate.id,
      expectedCandidateHash: fixture.candidate.candidateHash,
      claimApprovals: fixture.claimApprovals,
      reviewer: "project_owner",
      reason: "Activate the reviewed initial hypotheses."
    };
    try {
      const first = await client.callTool({ name: "research_initial_baseline_approve", arguments: request });
      const repeated = await client.callTool({ name: "research_initial_baseline_approve", arguments: request });

      expect(first.isError, JSON.stringify(first)).not.toBe(true);
      expect(first.structuredContent).toEqual({
        approvalId: expect.stringMatching(/^initial_baseline_[0-9a-f]{64}$/),
        candidateId: fixture.candidate.id,
        candidateHash: fixture.candidate.candidateHash,
        acceptedBaselineId: fixture.candidate.id,
        claimVersions: { claim_demand: 2, claim_supply: 2 },
        counts: { claims: 2, facts: 0, relationships: 0, watchpoints: 0 },
        auditPointer: expect.stringMatching(/^\.research\/initial-baseline-approvals\/audits\/initial_baseline_[0-9a-f]{64}\.json$/),
        journalPointer: expect.stringMatching(/^\.research\/initial-baseline-approvals\/journals\/initial_baseline_[0-9a-f]{64}\.json$/)
      });
      expect(repeated.structuredContent).toEqual(first.structuredContent);
      expect(JSON.stringify(first)).not.toContain(MCP_CLAIM_SENTINEL);
      expect((await fixture.store.read("claim_demand")).object).toMatchObject({ status: "active", evidenceStrength: "insufficient", version: 2 });
      expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(fixture.candidate.id);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("classifies a malformed manifest as recovery-required without leaking its content", async () => {
    const fixture = await createMcpInitialApprovalFixture();
    const { client } = await connectedClient();
    const manifestSentinel = "MALFORMED_MANIFEST_SECRET_MUST_NOT_LEAK";
    try {
      await writeFile(join(fixture.root, "research-project.yaml"), `not: [valid\n${manifestSentinel}`, "utf8");
      const result = await client.callTool({
        name: "research_initial_baseline_approve",
        arguments: {
          projectRoot: fixture.root,
          candidateId: fixture.candidate.id,
          expectedCandidateHash: fixture.candidate.candidateHash,
          claimApprovals: fixture.claimApprovals,
          reviewer: "project_owner",
          reason: "Review"
        }
      });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: "Error: INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED" }]);
      expect(JSON.stringify(result)).not.toContain(manifestSentinel);
      await expect(access(join(fixture.root, ".research", "initial-baseline-approvals", "audits"))).rejects.toThrow();
      expect((await fixture.store.read("claim_demand")).object.status).toBe("draft");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("returns recovery-required for tampered committed records and prepared partial replay", async () => {
    for (const target of ["audit", "baseline"] as const) {
      const fixture = await createMcpInitialApprovalFixture();
      const { client } = await connectedClient();
      const reason = `Commit before ${target} tamper`;
      try {
        const first = await client.callTool({ name: "research_initial_baseline_approve", arguments: mcpInitialApprovalArguments(fixture, reason) });
        expect(first.isError).not.toBe(true);
        let sentinel = "";
        if (target === "audit") {
          const auditPointer = (first.structuredContent as { auditPointer: string }).auditPointer;
          await writeFile(join(fixture.root, auditPointer), "{}\n", "utf8");
        } else {
          const baselinePath = join(fixture.root, ".research", "baselines", `${fixture.candidate.id}.json`);
          const baseline = JSON.parse(await readFile(baselinePath, "utf8"));
          sentinel = "MCP_BASELINE_TAMPER_SECRET_MUST_NOT_LEAK";
          baseline.acceptedAt = sentinel;
          await writeFile(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
        }
        const replay = await client.callTool({ name: "research_initial_baseline_approve", arguments: mcpInitialApprovalArguments(fixture, reason) });
        expect(replay.isError).toBe(true);
        expect(replay.content).toEqual([{ type: "text", text: "Error: INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED" }]);
        if (sentinel) expect(JSON.stringify(replay)).not.toContain(sentinel);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    }

    const prepared = await createMcpInitialApprovalFixture();
    const { client } = await connectedClient();
    const reason = "Recover MCP prepared approval";
    const injection = new Error("MCP_TEST_INJECTION_MUST_NOT_LEAK");
    try {
      await expect(approveInitialBaseline({
        projectRoot: prepared.root,
        candidateId: prepared.candidate.id,
        request: mcpInitialApprovalRequest(prepared, reason),
        onStage: async (stage) => {
          if (stage === "first_claim_replaced") throw injection;
        }
      })).rejects.toBe(injection);
      const supply = await prepared.store.read("claim_supply");
      const partialSentinel = "MCP_PARTIAL_STATE_SECRET_MUST_NOT_LEAK";
      await prepared.store.write({ ...supply.object, statement: partialSentinel }, supply.body);
      const replay = await client.callTool({ name: "research_initial_baseline_approve", arguments: mcpInitialApprovalArguments(prepared, reason) });
      expect(replay.isError).toBe(true);
      expect(replay.content).toEqual([{ type: "text", text: "Error: INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED" }]);
      expect(JSON.stringify(replay)).not.toContain(partialSentinel);
    } finally {
      await rm(prepared.root, { recursive: true, force: true });
    }
  }, 30_000);

  it("blocks changed MCP requests until the sole prepared approval is recovered", async () => {
    const fixture = await createMcpInitialApprovalFixture();
    const { client } = await connectedClient();
    const originalReason = "Original MCP prepared approval";
    const changedReviewer = "MCP_CHANGED_REVIEWER_SECRET_MUST_NOT_LEAK";
    try {
      await expect(approveInitialBaseline({
        projectRoot: fixture.root,
        candidateId: fixture.candidate.id,
        request: mcpInitialApprovalRequest(fixture, originalReason),
        onStage: async (stage) => {
          if (stage === "journal_prepared") throw new Error("leave MCP prepared journal");
        }
      })).rejects.toThrow("leave MCP prepared journal");
      const journalsRoot = join(fixture.root, ".research", "initial-baseline-approvals", "journals");

      for (const mutation of [
        { reviewer: changedReviewer },
        { candidateId: "candidate_other" }
      ]) {
        const changed = await client.callTool({
          name: "research_initial_baseline_approve",
          arguments: { ...mcpInitialApprovalArguments(fixture, originalReason), ...mutation }
        });
        expect(changed.isError).toBe(true);
        expect(changed.content).toEqual([{ type: "text", text: "Error: INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED" }]);
        expect(JSON.stringify(changed)).not.toContain(changedReviewer);
        expect(await readdir(journalsRoot)).toHaveLength(1);
        expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();
      }

      const recovered = await client.callTool({ name: "research_initial_baseline_approve", arguments: mcpInitialApprovalArguments(fixture, originalReason) });
      expect(recovered.isError).not.toBe(true);
      const postCommit = await client.callTool({
        name: "research_initial_baseline_approve",
        arguments: { ...mcpInitialApprovalArguments(fixture, originalReason), reason: "post-commit new request" }
      });
      expect(postCommit.isError).toBe(true);
      expect(postCommit.content).toEqual([{ type: "text", text: "Error: INITIAL_BASELINE_APPROVAL_REJECTED" }]);
      expect(await readdir(journalsRoot)).toHaveLength(1);
      expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(fixture.candidate.id);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects oversized approval fields without persistence or raw values", async () => {
    const cases = [
      { name: "project root", mutate: () => ({ projectRoot: `C:\\OVERSIZED_PROJECT_ROOT_SENTINEL_${"x".repeat(4097)}` }), sentinel: "OVERSIZED_PROJECT_ROOT_SENTINEL" },
      { name: "reviewer", mutate: () => ({ reviewer: `OVERSIZED_REVIEWER_SENTINEL_${"x".repeat(129)}` }), sentinel: "OVERSIZED_REVIEWER_SENTINEL" },
      { name: "reason", mutate: () => ({ reason: `OVERSIZED_REASON_SENTINEL_${"x".repeat(2001)}` }), sentinel: "OVERSIZED_REASON_SENTINEL" },
      { name: "claim approvals", mutate: (fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({
        claimApprovals: Array.from({ length: 101 }, (_, index) => ({ ...fixture.claimApprovals[0], claimId: `claim_${index}` }))
      }), sentinel: "OVERSIZED_ARRAY_SENTINEL" }
    ];
    for (const testCase of cases) {
      const fixture = await createMcpInitialApprovalFixture();
      const { client } = await connectedClient();
      try {
        const result = await client.callTool({
          name: "research_initial_baseline_approve",
          arguments: {
            projectRoot: fixture.root,
            candidateId: fixture.candidate.id,
            expectedCandidateHash: fixture.candidate.candidateHash,
            claimApprovals: fixture.claimApprovals,
            reviewer: "project_owner",
            reason: "Review",
            ...testCase.mutate(fixture)
          }
        });
        expect(result.isError, testCase.name).toBe(true);
        expect(result.content, testCase.name).toEqual([{ type: "text", text: "Error: INITIAL_BASELINE_APPROVAL_REJECTED" }]);
        expect(JSON.stringify(result), testCase.name).not.toContain(testCase.sentinel);
        await expect(access(join(fixture.root, ".research", "initial-baseline-approvals", "audits"))).rejects.toThrow();
        expect((await fixture.store.read("claim_demand")).object.status).toBe("draft");
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    }
  });

  it("rejects incomplete, stale, unsafe, and recovery-blocked MCP approvals without leaking project content", async () => {
    const invalidEnumSentinel = "INVALID_ENUM_SENTINEL_MUST_NOT_LEAK";
    const unknownKeySentinel = "UNKNOWN_KEY_SENTINEL_MUST_NOT_LEAK";
    const wrongTypeSentinel = "WRONG_TYPE_SENTINEL_MUST_NOT_LEAK";
    const cases = [
      { name: "missing required field", mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ reviewer: undefined }) },
      { name: "partial", mutate: (fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ claimApprovals: fixture.claimApprovals.slice(0, 1) }) },
      { name: "stale", mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ expectedCandidateHash: "f".repeat(64) }) },
      { name: "unsafe", mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ candidateId: "../candidate" }) },
      { name: "unknown field", mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ unexpected: MCP_CLAIM_SENTINEL }) },
      { name: "invalid evidence enum", mutate: (fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({
        claimApprovals: [{ ...fixture.claimApprovals[0], expectedEvidenceStrength: invalidEnumSentinel }, ...fixture.claimApprovals.slice(1)]
      }), sentinel: invalidEnumSentinel },
      { name: "sentinel unknown field name", mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ [unknownKeySentinel]: true }), sentinel: unknownKeySentinel },
      { name: "sentinel nested in wrong type", mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({ reviewer: [wrongTypeSentinel] }), sentinel: wrongTypeSentinel },
      { name: "existing baseline", prepare: async (fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => {
        await new BaselineStore({ root: fixture.root }).writeAccepted({
          id: "baseline_existing",
          projectId: "project_mcp_acme",
          acceptedAt: "2026-09-01T00:30:00Z",
          claimVersions: {}, factIds: [], relationshipIds: [], watchpointIds: []
        }, "# Existing baseline\n");
      }, mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({}) },
      { name: "recovery", prepare: async (fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => {
        await mkdir(join(fixture.root, ".research", "initial-baseline-approvals", "journals"), { recursive: true });
        await writeFile(join(fixture.root, ".research", "initial-baseline-approvals", "journals", "unexpected.txt"), MCP_CLAIM_SENTINEL, "utf8");
      }, mutate: (_fixture: Awaited<ReturnType<typeof createMcpInitialApprovalFixture>>) => ({}), errorCode: "INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED" }
    ];
    for (const testCase of cases) {
      const fixture = await createMcpInitialApprovalFixture();
      const { client } = await connectedClient();
      try {
        await testCase.prepare?.(fixture);
        const result = await client.callTool({
          name: "research_initial_baseline_approve",
          arguments: {
            projectRoot: fixture.root,
            candidateId: fixture.candidate.id,
            expectedCandidateHash: fixture.candidate.candidateHash,
            claimApprovals: fixture.claimApprovals,
            reviewer: "project_owner",
            reason: "Review",
            ...testCase.mutate(fixture)
          }
        });
        expect(result.isError, testCase.name).toBe(true);
        expect(result.content, testCase.name).toEqual([{ type: "text", text: `Error: ${testCase.errorCode ?? "INITIAL_BASELINE_APPROVAL_REJECTED"}` }]);
        expect(JSON.stringify(result), testCase.name).not.toContain(MCP_CLAIM_SENTINEL);
        if (testCase.sentinel) expect(JSON.stringify(result), testCase.name).not.toContain(testCase.sentinel);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    }
  });

  it("exposes bounded prepare/commit tools and keeps scan unresolved output", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-mcp-scanner-"));
    const { client } = await connectedClient();

    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: {
          id: "entity_acme",
          type: "company",
          name: "Acme Corporation",
          aliases: [],
          identifiers: { registry: "acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await new BaselineStore({ root }).writeAccepted({
        id: "baseline_empty",
        projectId: "project_acme",
        acceptedAt: "2026-08-30T00:00:00Z",
        claimVersions: {},
        factIds: [],
        relationshipIds: [],
        watchpointIds: []
      }, "# Accepted\n");

      const prepared = await client.callTool({
        name: "research_change_prepare",
        arguments: { projectRoot: root, runId: "run_mcp_prepare" }
      });
      expect(prepared.structuredContent).toMatchObject({ baselineId: "baseline_empty", deltas: [], unresolved: [] });
      expect(JSON.stringify(prepared.structuredContent)).not.toContain("sources/");

      const committed = await client.callTool({
        name: "research_change_commit",
        arguments: { projectRoot: root, runId: "run_mcp_commit" }
      });
      expect(committed.structuredContent).toMatchObject({ changes: [], unresolved: [] });

      const scanned = await client.callTool({
        name: "research_change_scan",
        arguments: { projectRoot: root, runId: "run_mcp_scan" }
      });
      expect(scanned.structuredContent).toHaveProperty("unresolved");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function joinTempPrefix(): string {
  return "research-mcp-";
}
