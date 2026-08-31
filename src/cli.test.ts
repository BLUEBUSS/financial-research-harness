import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import { CandidateStore } from "./candidates/candidate-store.js";
import { FactCandidateSchema, SourceDocumentSchema } from "./domain/schemas.js";
import { initializeProject } from "./project/initialize.js";

async function run(args: string[]) {
  const output: string[] = [];
  const code = await runCli(args, { stdout: (value) => output.push(value) });
  return { code, output: output.join("") };
}

describe("local research CLI", () => {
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
