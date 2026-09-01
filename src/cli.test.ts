import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "./cli.js";
import { CandidateStore } from "./candidates/candidate-store.js";
import { ClaimSchema, FactCandidateSchema, InitialBaselineApprovalRequestSchema, SourceDocumentSchema } from "./domain/schemas.js";
import { initializeProject } from "./project/initialize.js";
import { buildBaselineCandidate } from "./project/baseline-candidate.js";
import { parseManifest } from "./project/manifest.js";
import { MarkdownObjectStore } from "./storage/object-store.js";
import { approveInitialBaseline } from "./project/initial-baseline-approval.js";

async function run(args: string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runCli(args, { stdout: (value) => output.push(value), stderr: (value) => errors.push(value) });
  return { code, output: output.join(""), error: errors.join("") };
}

const CLAIM_BODY_SENTINEL = "CLAIM_BODY_SENTINEL_MUST_NOT_LEAVE_THE_PROJECT";

async function createInitialApprovalFixture(prefix = "research-cli-initial-approval-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await initializeProject({
    root,
    id: "project_acme",
    name: "Acme Research",
    primaryEntity: { id: "entity_acme", type: "company", name: "Acme Corporation", aliases: [], identifiers: { registry: "acme" } },
    now: "2026-09-01T00:00:00Z"
  });
  const claimStore = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
  await claimStore.write({
    id: "claim_demand",
    title: "Demand",
    statement: "Demand remains durable.",
    status: "draft",
    evidenceStrength: "insufficient",
    evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [],
    version: 1,
    updatedAt: "2026-09-01T00:00:00Z"
  }, `# Demand\n\n${CLAIM_BODY_SENTINEL}\n`);
  await claimStore.write({
    id: "claim_supply",
    title: "Supply",
    statement: "Supply conversion remains constrained.",
    status: "draft",
    evidenceStrength: "insufficient",
    evidenceLinks: [], risks: [], catalysts: [], invalidationConditions: [], openQuestions: [],
    version: 2,
    updatedAt: "2026-09-01T00:00:00Z"
  }, "# Supply\n");
  const candidate = await buildBaselineCandidate({ projectRoot: root, candidateId: "candidate_acme", now: "2026-09-01T01:00:00Z" });
  const claimApprovals = Object.entries(candidate.claimVersions).map(([claimId, expectedVersion]) => ({
    claimId,
    expectedVersion,
    expectedClaimHash: candidate.contentBindings.claims[claimId],
    expectedEvidenceStrength: "insufficient"
  }));
  const claimsFile = join(root, "claim-approvals.json");
  await writeFile(claimsFile, `${JSON.stringify({ claimApprovals }, null, 2)}\n`, "utf8");
  return { root, claimStore, candidate, claimApprovals, claimsFile };
}

function initialApprovalArgs(fixture: Awaited<ReturnType<typeof createInitialApprovalFixture>>, reason: string) {
  return [
    "baseline", "approve-initial", fixture.root, fixture.candidate.id,
    "--reviewer", "project_owner", "--reason", reason,
    "--expected-candidate-hash", fixture.candidate.candidateHash,
    "--claims-file", fixture.claimsFile
  ];
}

function initialApprovalRequest(fixture: Awaited<ReturnType<typeof createInitialApprovalFixture>>, reason: string) {
  return InitialBaselineApprovalRequestSchema.parse({
    kind: "initial_baseline_approval_request",
    projectId: "project_acme",
    candidateId: fixture.candidate.id,
    expectedCandidateHash: fixture.candidate.candidateHash,
    claimApprovals: fixture.claimApprovals,
    reviewer: "project_owner",
    reason
  });
}

describe("local research CLI", () => {
  it("starts the guarded Review Console API without logging its session token", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-ui-"));
    try {
      await initializeProject({
        root,
        id: "project_ui",
        name: "UI Research",
        primaryEntity: { id: "entity_ui", type: "company", name: "UI", aliases: [], identifiers: { ticker: "UI" } }
      });
      const output: string[] = [];
      const calls: unknown[] = [];
      const code = await runCli(["ui", root, "--port", "0"], {
        stdout: (value) => output.push(value),
        launchLocalApi: async (input) => {
          calls.push(input);
          return {
            url: "http://127.0.0.1:43123",
            address: { address: "127.0.0.1", family: "IPv4", port: 43123 },
            close: async () => undefined
          };
        }
      });
      expect(code).toBe(0);
      expect(calls).toEqual([{ projectRoot: resolve(root), port: 0 }]);
      expect(JSON.parse(output.join(""))).toEqual({ status: "listening", url: "http://127.0.0.1:43123" });
      expect(output.join("")).not.toMatch(/[0-9a-f]{64}/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects privileged Review Console ports before starting a listener", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-ui-port-"));
    try {
      await initializeProject({ root, id: "project_ui_port", name: "UI Port Research", primaryEntity: { id: "entity_ui_port", type: "company", name: "UI", aliases: [], identifiers: {} } });
      for (const port of ["1", "80", "1023"]) {
        const launches: unknown[] = [];
        const errors: string[] = [];
        const code = await runCli(["ui", root, "--port", port], {
          stdout: () => undefined,
          stderr: (value) => errors.push(value),
          launchLocalApi: async (input) => {
            launches.push(input);
            return { url: "http://127.0.0.1:43123", address: { address: "127.0.0.1", family: "IPv4", port: 43123 }, close: async () => undefined };
          }
        });
        expect(code, port).toBe(1);
        expect(launches, port).toEqual([]);
        expect(errors.join(""), port).toContain("port");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes a safe initial approval input error to process stderr with default IO", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const code = await runCli(["baseline", "approve-initial"]);

      expect(code).toBe(1);
      expect(stderr).toHaveBeenCalledTimes(1);
      expect(stderr).toHaveBeenCalledWith("INITIAL_BASELINE_APPROVAL_INPUT_INVALID\n");
    } finally {
      stderr.mockRestore();
    }
  });

  it("approves an initial baseline through one bounded idempotent command", async () => {
    const fixture = await createInitialApprovalFixture();
    const args = [
      "baseline", "approve-initial", fixture.root, fixture.candidate.id,
      "--reviewer", "project_owner",
      "--reason", "Activate the reviewed initial hypotheses.",
      "--expected-candidate-hash", fixture.candidate.candidateHash,
      "--claims-file", fixture.claimsFile
    ];
    try {
      const first = await run(args);
      const repeated = await run(args);

      expect(first.code).toBe(0);
      expect(repeated.code).toBe(0);
      const result = JSON.parse(first.output);
      expect(result).toEqual({
        approvalId: expect.stringMatching(/^initial_baseline_[0-9a-f]{64}$/),
        candidateId: fixture.candidate.id,
        candidateHash: fixture.candidate.candidateHash,
        acceptedBaselineId: fixture.candidate.id,
        claimVersions: { claim_demand: 2, claim_supply: 3 },
        counts: { claims: 2, facts: 0, relationships: 0, watchpoints: 0 },
        auditPointer: expect.stringMatching(/^\.research\/initial-baseline-approvals\/audits\/initial_baseline_[0-9a-f]{64}\.json$/),
        journalPointer: expect.stringMatching(/^\.research\/initial-baseline-approvals\/journals\/initial_baseline_[0-9a-f]{64}\.json$/)
      });
      expect(JSON.parse(repeated.output)).toEqual(result);
      expect(first.output + repeated.output).not.toContain(CLAIM_BODY_SENTINEL);
      expect((await fixture.claimStore.read("claim_demand")).object).toMatchObject({ status: "active", evidenceStrength: "insufficient", version: 2 });
      expect((await fixture.claimStore.read("claim_supply")).object).toMatchObject({ status: "active", evidenceStrength: "insufficient", version: 3 });
      expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(fixture.candidate.id);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects an oversized claims file before approval", async () => {
    const fixture = await createInitialApprovalFixture("research-cli-oversized-claims-");
    try {
      const valid = JSON.stringify({ claimApprovals: fixture.claimApprovals });
      await writeFile(fixture.claimsFile, `${valid}${" ".repeat(256 * 1024)}`, "utf8");
      const result = await run([
        "baseline", "approve-initial", fixture.root, fixture.candidate.id,
        "--reviewer", "project_owner", "--reason", "Review",
        "--expected-candidate-hash", fixture.candidate.candidateHash,
        "--claims-file", fixture.claimsFile
      ]);
      expect(result.code).toBe(1);
      expect(result.error).toBe("INITIAL_BASELINE_APPROVAL_INPUT_INVALID\n");
      expect((await fixture.claimStore.read("claim_demand")).object.status).toBe("draft");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("classifies a malformed manifest as recovery-required without leaking its content", async () => {
    const fixture = await createInitialApprovalFixture("research-cli-malformed-manifest-");
    const manifestSentinel = "CLI_MANIFEST_SECRET_MUST_NOT_LEAK";
    try {
      await writeFile(join(fixture.root, "research-project.yaml"), `not: [valid\n${manifestSentinel}`, "utf8");
      const result = await run([
        "baseline", "approve-initial", fixture.root, fixture.candidate.id,
        "--reviewer", "project_owner", "--reason", "Review",
        "--expected-candidate-hash", fixture.candidate.candidateHash,
        "--claims-file", fixture.claimsFile
      ]);
      expect(result.code).toBe(1);
      expect(result.error).toBe("INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED\n");
      expect(result.output + result.error).not.toContain(manifestSentinel);
      expect((await fixture.claimStore.read("claim_demand")).object.status).toBe("draft");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("returns recovery-required for missing committed audit and unexpected prepared state", async () => {
    const committed = await createInitialApprovalFixture("research-cli-missing-audit-");
    const committedArgs = initialApprovalArgs(committed, "Commit then replay");
    try {
      const first = await run(committedArgs);
      expect(first.code).toBe(0);
      const auditPointer = (JSON.parse(first.output) as { auditPointer: string }).auditPointer;
      await rm(join(committed.root, auditPointer));
      const replay = await run(committedArgs);
      expect(replay.code).toBe(1);
      expect(replay.error).toBe("INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED\n");
    } finally {
      await rm(committed.root, { recursive: true, force: true });
    }

    const prepared = await createInitialApprovalFixture("research-cli-prepared-partial-");
    const reason = "Recover prepared approval";
    const injection = new Error("CLI_TEST_INJECTION_MUST_NOT_LEAK");
    try {
      await expect(approveInitialBaseline({
        projectRoot: prepared.root,
        candidateId: prepared.candidate.id,
        request: initialApprovalRequest(prepared, reason),
        onStage: async (stage) => {
          if (stage === "first_claim_replaced") throw injection;
        }
      })).rejects.toBe(injection);
      const supply = await prepared.claimStore.read("claim_supply");
      const partialSentinel = "CLI_PARTIAL_STATE_SECRET_MUST_NOT_LEAK";
      await prepared.claimStore.write({ ...supply.object, statement: partialSentinel }, supply.body);
      const replay = await run(initialApprovalArgs(prepared, reason));
      expect(replay.code).toBe(1);
      expect(replay.error).toBe("INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED\n");
      expect(replay.output + replay.error).not.toContain(partialSentinel);
    } finally {
      await rm(prepared.root, { recursive: true, force: true });
    }
  });

  it("blocks a changed CLI request until the sole prepared approval is recovered", async () => {
    const fixture = await createInitialApprovalFixture("research-cli-unique-prepared-");
    const originalReason = "Original prepared approval";
    const changedReason = "CLI_CHANGED_REASON_SECRET_MUST_NOT_LEAK";
    try {
      await expect(approveInitialBaseline({
        projectRoot: fixture.root,
        candidateId: fixture.candidate.id,
        request: initialApprovalRequest(fixture, originalReason),
        onStage: async (stage) => {
          if (stage === "journal_prepared") throw new Error("leave CLI prepared journal");
        }
      })).rejects.toThrow("leave CLI prepared journal");
      const journalsRoot = join(fixture.root, ".research", "initial-baseline-approvals", "journals");

      const changed = await run(initialApprovalArgs(fixture, changedReason));
      expect(changed.code).toBe(1);
      expect(changed.error).toBe("INITIAL_BASELINE_APPROVAL_RECOVERY_REQUIRED\n");
      expect(changed.output + changed.error).not.toContain(changedReason);
      expect(await readdir(journalsRoot)).toHaveLength(1);
      expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBeUndefined();

      expect((await run(initialApprovalArgs(fixture, originalReason))).code).toBe(0);
      const postCommit = await run(initialApprovalArgs(fixture, changedReason));
      expect(postCommit.code).toBe(1);
      expect(postCommit.error).toBe("INITIAL_BASELINE_APPROVAL_REJECTED\n");
      expect(await readdir(journalsRoot)).toHaveLength(1);
      expect(parseManifest(await readFile(join(fixture.root, "research-project.yaml"), "utf8")).acceptedBaselineId).toBe(fixture.candidate.id);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("fails closed on invalid initial baseline approval files and stale or partial approvals", async () => {
    const cases = [
      {
        name: "invalid JSON",
        writeClaims: "{ invalid json",
        expectedHash: undefined
      },
      {
        name: "unknown field",
        writeClaims: JSON.stringify({ claimApprovals: [], leaked: CLAIM_BODY_SENTINEL }),
        expectedHash: undefined
      }
    ];
    for (const testCase of cases) {
      const fixture = await createInitialApprovalFixture(`research-cli-initial-${testCase.name.replaceAll(" ", "-")}-`);
      try {
        await writeFile(fixture.claimsFile, testCase.writeClaims, "utf8");
        const result = await run([
          "baseline", "approve-initial", fixture.root, fixture.candidate.id,
          "--reviewer", "project_owner", "--reason", "Review",
          "--expected-candidate-hash", testCase.expectedHash ?? fixture.candidate.candidateHash,
          "--claims-file", fixture.claimsFile
        ]);
        expect(result.code, testCase.name).toBe(1);
        expect(result.error, testCase.name).toBe("INITIAL_BASELINE_APPROVAL_INPUT_INVALID\n");
        expect(result.output + result.error).not.toContain(CLAIM_BODY_SENTINEL);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    }

    const optionFixture = await createInitialApprovalFixture("research-cli-initial-options-");
    try {
      for (const args of [
        ["baseline", "approve-initial", optionFixture.root, optionFixture.candidate.id, "--reviewer", "owner", "--reason", "Review", "--expected-candidate-hash", optionFixture.candidate.candidateHash],
        ["baseline", "approve-initial", optionFixture.root, optionFixture.candidate.id, "--reviewer", "owner", "--reason", "Review", "--expected-candidate-hash", optionFixture.candidate.candidateHash, "--claims-file", optionFixture.claimsFile, "--unknown", CLAIM_BODY_SENTINEL],
        ["baseline", "approve-initial", optionFixture.root, optionFixture.candidate.id, "--reviewer", "owner", "--reason", "Review", "--expected-candidate-hash", optionFixture.candidate.candidateHash, "--claims-file", `{\"claimApprovals\":\"${CLAIM_BODY_SENTINEL}\"}`]
      ]) {
        const result = await run(args);
        expect(result.code).toBe(1);
        expect(result.error).toBe("INITIAL_BASELINE_APPROVAL_INPUT_INVALID\n");
        expect(result.output + result.error).not.toContain(CLAIM_BODY_SENTINEL);
      }
    } finally {
      await rm(optionFixture.root, { recursive: true, force: true });
    }

    for (const testCase of [
      { name: "partial claims", mutate: (fixture: Awaited<ReturnType<typeof createInitialApprovalFixture>>) => writeFile(fixture.claimsFile, JSON.stringify({ claimApprovals: fixture.claimApprovals.slice(0, 1) }), "utf8") },
      { name: "stale candidate hash", mutate: async (_fixture: Awaited<ReturnType<typeof createInitialApprovalFixture>>) => undefined, candidateHash: "f".repeat(64) },
      { name: "unsafe candidate id", mutate: async (_fixture: Awaited<ReturnType<typeof createInitialApprovalFixture>>) => undefined, candidateId: "../candidate_acme", expectedError: "INITIAL_BASELINE_APPROVAL_INPUT_INVALID\n" }
    ]) {
      const fixture = await createInitialApprovalFixture(`research-cli-initial-${testCase.name.replaceAll(" ", "-")}-`);
      try {
        await testCase.mutate(fixture);
        const result = await run([
          "baseline", "approve-initial", fixture.root, testCase.candidateId ?? fixture.candidate.id,
          "--reviewer", "project_owner", "--reason", "Review",
          "--expected-candidate-hash", testCase.candidateHash ?? fixture.candidate.candidateHash,
          "--claims-file", fixture.claimsFile
        ]);
        expect(result.code, testCase.name).toBe(1);
        expect(result.error, testCase.name).toBe(testCase.expectedError ?? "INITIAL_BASELINE_APPROVAL_REJECTED\n");
        expect(result.output + result.error).not.toContain(CLAIM_BODY_SENTINEL);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    }
  });

  it("initializes a generic company project and reports status", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-"));
    try {
      const initialized = await run(["init", root, "--symbol", "ACME"]);
      const status = await run(["status", root]);

      expect(initialized.code).toBe(0);
      expect(JSON.parse(initialized.output)).toMatchObject({ profile: "company", symbol: "ACME" });
      expect(status.code).toBe(0);
      expect(JSON.parse(status.output)).toMatchObject({ profile: "company", status: "active" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("imports a source and rebuilds the index through thin commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-"));
    const inputPath = join(root, "source.txt");
    await writeFile(inputPath, "source content");
    try {
      await run(["init", root, "--symbol", "ACME"]);
      const imported = await run(["import", root, inputPath, "--class", "primary"]);
      const rebuilt = await run(["index", "rebuild", root]);

      expect(imported.code).toBe(0);
      expect(JSON.parse(imported.output).sourceClass).toBe("primary");
      expect(rebuilt.code).toBe(0);
      expect(JSON.parse(rebuilt.output).counts.documents).toBe(1);
      await expect(access(join(root, ".research", "index.sqlite"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("downloads a source pack window through the research CLI", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-source-pack-"));
    const packPath = join(root, "source-pack.yaml");
    const output: string[] = [];
    const fetcher = async (url: RequestInfo | URL) => new Response(`content for ${url}`, {
      status: 200,
      headers: { "content-type": "text/html" }
    });
    try {
      await writeFile(packPath, [
        "kind: financial-research-source-pack",
        "version: 1",
        "id: pack_example",
        "name: Example source pack",
        "profile: company",
        "sources:",
        "  - id: baseline_filing",
        "    title: Baseline filing",
        "    publisher: Example Company",
        "    sourceClass: primary",
        "    sourceUrl: https://example.com/baseline.html",
        "    format: html",
        "    window: baseline",
        "  - id: update_filing",
        "    title: Update filing",
        "    publisher: Example Company",
        "    sourceClass: primary",
        "    sourceUrl: https://example.com/update.html",
        "    format: html",
        "    window: update",
        ""
      ].join("\n"), "utf8");
      const code = await runCli(["source-pack", "download", root, packPath, "--window", "baseline"], {
        stdout: (value) => output.push(value),
        fetcher
      });
      expect(code).toBe(0);
      const results = JSON.parse(output.join("")) as Array<{ sourceId: string; originalPath: string }>;
      expect(results.map((entry) => entry.sourceId)).toEqual(["baseline_filing"]);
      expect(output.join("")).not.toContain("content for https://example.com/baseline.html");
      await expect(access(join(root, results[0]!.originalPath))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("bootstraps a user-selected dogfood path without downloading sources", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-dogfood-"));
    try {
      const result = await run(["dogfood", "init", root, "--case", "nvda"]);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.output)).toMatchObject({ projectId: "project_nvda" });
      const status = await run(["dogfood", "status", root]);
      expect(status.code).toBe(0);
      expect(JSON.parse(status.output)).toMatchObject({ projectId: "project_nvda", baselineStage: "not_started", updateStage: "not_started" });
      await expect(access(join(root, "source-pack.yaml"))).resolves.toBeUndefined();
      await expect(access(join(root, "source-pack.lock.json"))).rejects.toThrow();
      await expect(access(join(root, "sources", "originals"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports an idempotent dogfood reset when no checkpoint exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-reset-"));
    try {
      const initialized = await run(["init", root, "--symbol", "ACME"]);
      expect(initialized.code).toBe(0);
      const reset = await run(["dogfood", "reset", root, "--window", "baseline", "--reason", "prepare calibration", "--archive-pending-candidates"]);
      expect(reset.code).toBe(0);
      expect(JSON.parse(reset.output)).toMatchObject({ status: "nothing_to_reset", window: "baseline" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("lists, explicitly modifies, and promotes a candidate without printing full source text", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-candidate-"));
    const sourceHash = "1".repeat(64);
    const source = SourceDocumentSchema.parse({ id: "doc_cli", title: "CLI source", sourceClass: "primary", publisher: "Example", observedAt: "2025-01-01T00:00:00Z", originalPath: "sources/cli.html", contentHash: sourceHash, parseStatus: "parsed" });
    const created = FactCandidateSchema.parse({
      kind: "fact_candidate", id: "candidate_cli", version: 1, candidateType: "structured", riskTier: "high", status: "pending_review", subjectEntityId: "entity_cli", predicate: "revenue", value: "123", unit: "USD", period: "2025-01-01", excerpt: "bounded excerpt", sourceClass: "primary", sourceArtifactIds: ["artifact_cli"], provenance: [{ artifactId: "artifact_cli", sourceDocumentId: source.id, sourceHash, sourceClass: "primary", locator: { sourceHash, pageNumber: 1 }, parserName: "pdfjs", parserVersion: "pdf-v1" }], ruleId: "rule_cli", inputHash: sourceHash, profileId: "profile_cli", profileHash: "2".repeat(64), ruleHash: "3".repeat(64)
    });
    try {
      await initializeProject({ root, id: "project_cli", name: "CLI Project", primaryEntity: { id: "entity_cli", type: "company", name: "CLI", aliases: [], identifiers: { symbol: "CLI" } } });
      await mkdir(join(root, "extracted", "documents", source.id), { recursive: true });
      await writeFile(join(root, "extracted", "documents", source.id, "metadata.json"), `${JSON.stringify(source)}\n`);
      const store = new CandidateStore({ root, projectId: "project_cli" });
      await store.create(created);
      const listed = await run(["candidate", "list", root, "--status", "pending_review"]);
      expect(listed.code).toBe(0);
      expect(JSON.parse(listed.output)).toHaveLength(1);
      expect(listed.output).not.toContain("full source sentinel");
      const unknownAction = await run(["candidate", "review", root, created.id, "--action", "archive", "--reviewer", "user_cli", "--reason", "Invalid", "--expected-version", "1", "--expected-hash", store.hash(created)]);
      expect(unknownAction.code).toBe(1);
      const replacementPath = join(root, "replacement.json");
      await writeFile(replacementPath, JSON.stringify({ value: "124" }));
      const reviewed = await run(["candidate", "review", root, created.id, "--action", "modify", "--reviewer", "user_cli", "--reason", "Corrected value", "--expected-version", "1", "--expected-hash", store.hash(created), "--replacement-file", replacementPath]);
      expect(reviewed.code).toBe(0);
      const promoted = await run(["candidate", "promote", root, created.id]);
      expect(promoted.code).toBe(0);
      expect(JSON.parse(promoted.output)).toMatchObject({ value: "124", sourceDocumentId: source.id });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
