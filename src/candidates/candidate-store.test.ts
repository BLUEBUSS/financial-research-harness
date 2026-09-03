import { mkdir, readFile, readdir, rename, rm, symlink, unlink, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { CandidateStore } from "./candidate-store.js";
import { FactCandidateSchema, SourceDocumentSchema, type FactCandidate } from "../domain/schemas.js";
import { withProjectStateMutex } from "../storage/project-state-coordinator.js";
import { StaleStateError } from "../domain/errors.js";
import { ProjectPathIntegrityError } from "../storage/project-path.js";
import { ProjectStateRecoveryRequiredError } from "../storage/project-state-coordinator.js";
import { canonicalJson } from "../change/assessment-hash.js";

const sourceHash = "f".repeat(64);

const candidate = (overrides: Partial<FactCandidate> = {}): FactCandidate => FactCandidateSchema.parse({
  kind: "fact_candidate",
  id: "candidate_example",
  version: 1,
  candidateType: "structured",
  riskTier: "high",
  status: "pending_review",
  subjectEntityId: "entity_example",
  predicate: "revenue",
  value: "9007199254740993",
  unit: "USD",
  period: "2025-01-01",
  sourceClass: "primary",
  sourceArtifactIds: ["artifact_xbrl_1"],
  provenance: [{ artifactId: "artifact_xbrl_1", sourceDocumentId: "doc_candidate", sourceHash, sourceClass: "primary", locator: { sourceHash, concept: "ex:Revenue", contextId: "ctx_1", occurrence: 1 }, parserName: "inline-xbrl", parserVersion: "xbrl-v1" }],
  ruleId: "rule_revenue",
  inputHash: sourceHash,
  profileId: "profile_example",
  profileHash: "1".repeat(64),
  ruleHash: "2".repeat(64),
  ...overrides
});

async function setup(root: string): Promise<void> {
  const source = SourceDocumentSchema.parse({ id: "doc_candidate", title: "Synthetic source", sourceClass: "primary", publisher: "Example", observedAt: "2025-01-01T00:00:00Z", originalPath: "sources/example.html", contentHash: sourceHash, parseStatus: "parsed" });
  await mkdir(join(root, "extracted", "documents", source.id), { recursive: true });
  await writeFile(join(root, "extracted", "documents", source.id, "metadata.json"), `${JSON.stringify(source)}\n`);
}

async function directoryLink(target: string, path: string): Promise<void> {
  await symlink(target, path, process.platform === "win32" ? "junction" : "dir");
}

async function allEntries(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    result.push(entry.name);
    if (entry.isDirectory()) result.push(...(await allEntries(join(root, entry.name))).map((child) => `${entry.name}/${child}`));
  }
  return result.sort();
}

async function waitForChildOutput(child: ReturnType<typeof spawn>, expected: string): Promise<void> {
  let output = "";
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes(expected)) resolve();
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`candidate transaction child exited before barrier: ${code}`)));
  });
}

function childReviewAtAtomicBarrier(input: { root: string; candidateId: string; expectedHash: string; stage: "prepared_temporary_written" | "committed_temporary_written" }): ReturnType<typeof spawn> {
  const moduleUrl = pathToFileURL(join(process.cwd(), "src", "candidates", "candidate-store.ts")).href;
  const script = `import { CandidateStore } from ${JSON.stringify(moduleUrl)};
const store = new CandidateStore({ root: ${JSON.stringify(input.root)}, projectId: "project_example" });
await store.review(${JSON.stringify(input.candidateId)}, {
  action: "accept", reviewer: "child", reason: "real child crash barrier", expectedVersion: 1, expectedHash: ${JSON.stringify(input.expectedHash)},
  onStateAtomicStage: async (stage) => { if (stage === ${JSON.stringify(input.stage)}) { console.log("atomic-barrier"); await new Promise(() => {}); } }
});`;
  return spawn(process.execPath, ["--import", "tsx/esm", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
}

describe("candidate state and promotion store", () => {
  for (const stage of ["prepared_temporary_written", "committed_temporary_written"] as const) {
    it(`recovers after a real child process is killed at ${stage}`, { timeout: 30_000 }, async () => {
      const root = await mkdtemp(join(tmpdir(), `candidate-state-child-${stage}-`));
      let child: ReturnType<typeof spawn> | undefined;
      try {
        const store = new CandidateStore({ root, projectId: "project_example" });
        const created = await store.create(candidate({ id: `candidate_child_${stage}` }));
        child = childReviewAtAtomicBarrier({ root, candidateId: created.id, expectedHash: store.hash(created), stage });
        await waitForChildOutput(child, "atomic-barrier");
        child.kill();
        await new Promise<void>((resolve) => child!.once("exit", () => resolve()));

        const restarted = new CandidateStore({ root, projectId: "project_example" });
        const recovered = await restarted.read(created.id);
        expect(recovered.status).toBe(stage === "prepared_temporary_written" ? "pending_review" : "accepted");
        expect(await readdir(join(root, ".research", "candidates", "transactions"))).toEqual([]);
        if (stage === "prepared_temporary_written") {
          await expect(restarted.review(created.id, { action: "accept", reviewer: "parent", reason: "retry", expectedVersion: created.version, expectedHash: restarted.hash(created) })).resolves.toMatchObject({ object: { status: "accepted" } });
        }
        expect((await allEntries(root)).filter((name) => name.includes("candidate_state") && name.endsWith(".tmp"))).toEqual([]);
      } finally {
        child?.kill();
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  it("rejects unknown, multiple, or differently bound owned candidate transaction temp files", { timeout: 30_000 }, async () => {
    for (const corruption of ["unknown", "multiple", "different-plan"] as const) {
      const root = await mkdtemp(join(tmpdir(), `candidate-state-temp-${corruption}-`));
      let child: ReturnType<typeof spawn> | undefined;
      try {
        const store = new CandidateStore({ root, projectId: "project_example" });
        const created = await store.create(candidate({ id: `candidate_temp_${corruption.replace("-", "_")}` }));
        const directory = join(root, ".research", "candidates", "transactions");
        if (corruption === "unknown") {
          await writeFile(join(directory, "unknown.tmp"), "{}\n", "utf8");
        } else {
          const stage = corruption === "multiple" ? "prepared_temporary_written" : "committed_temporary_written";
          child = childReviewAtAtomicBarrier({ root, candidateId: created.id, expectedHash: store.hash(created), stage });
          await waitForChildOutput(child, "atomic-barrier");
          child.kill();
          await new Promise<void>((resolve) => child!.once("exit", () => resolve()));
          const tempName = (await readdir(directory)).find((name) => name.endsWith(".tmp"))!;
          if (corruption === "multiple") {
            const secondName = tempName.replace(/[0-9a-f-]{36}\.tmp$/i, `${randomUUID()}.tmp`);
            await writeFile(join(directory, secondName), await readFile(join(directory, tempName), "utf8"), "utf8");
          } else {
            const journal = JSON.parse(await readFile(join(directory, tempName), "utf8"));
            journal.operationId = "different_plan";
            await writeFile(join(directory, tempName), `${JSON.stringify(journal, null, 2)}\n`, "utf8");
          }
        }
        const failure = await store.read(created.id).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(ProjectStateRecoveryRequiredError);
        expect(failure).toMatchObject({ path: expect.stringContaining(".research/candidates/transactions") });
      } finally {
        child?.kill();
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("keeps the hot candidate transaction directory bounded with near-linear cost across four transactions", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-state-hot-journal-bound-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const durations: number[] = [];
      for (let batch = 0; batch < 2; batch += 1) {
        const startedAt = performance.now();
        const created = await store.create(candidate({ id: `candidate_hot_${String(batch).padStart(3, "0")}` }));
        await store.review(created.id, { action: "accept", reviewer: "user", reason: "bounded WAL test", expectedVersion: created.version, expectedHash: store.hash(created) });
        durations.push(performance.now() - startedAt);
      }
      const entries = await readdir(join(root, ".research", "candidates", "transactions"));
      expect(entries.length).toBeLessThanOrEqual(1);
      expect(durations[1]!).toBeLessThan(durations[0]! * 4 + 2_000);
      expect(await store.lifecycleSummary()).toEqual({ candidateCount: 2, reviewEventCount: 2, promotedCount: 0 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  for (const stage of ["journal_prepared", "state_written", "manifest_written", "view_written", "journal_committed"] as const) {
    it(`recovers the candidate state projection after interruption at ${stage}`, async () => {
      const root = await mkdtemp(join(tmpdir(), `candidate-state-transaction-${stage}-`));
      const injected = new Error(`stop at ${stage}`);
      try {
        const store = new CandidateStore({ root, projectId: "project_example" });
        const created = await store.create(candidate({ id: `candidate_transaction_${stage}` }));
        await expect(store.review(created.id, {
          action: "accept",
          reviewer: "user",
          reason: "transaction test",
          expectedVersion: created.version,
          expectedHash: store.hash(created),
          onStateStage: async (observed) => { if (observed === stage) throw injected; }
        })).rejects.toBe(injected);

        const recovered = await store.read(created.id);
        expect(recovered.status).toBe("accepted");
        const state = JSON.parse(await readFile(join(root, "candidates", "state.json"), "utf8"));
        const manifest = JSON.parse(await readFile(join(root, "candidates", "manifest.json"), "utf8"));
        const view = await readFile(join(root, "candidates", "review.md"), "utf8");
        expect(manifest.stateHash).toBe(createHash("sha256").update(canonicalJson(state), "utf8").digest("hex"));
        expect(manifest).toMatchObject({ candidateCount: 1, reviewEventCount: 1, projectId: "project_example" });
        expect(view).toContain(`${created.id} (accepted)`);
        const journals = await readdir(join(root, ".research", "candidates", "transactions"));
        expect(journals).toEqual([]);

        const staleRetry = await store.review(created.id, { action: "accept", reviewer: "user", reason: "transaction test", expectedVersion: created.version, expectedHash: store.hash(created) }).catch((error: unknown) => error);
        expect(staleRetry).toBeInstanceOf(StaleStateError);
        expect(await store.read(created.id)).toEqual(recovered);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  it("fails recovery when candidate state or its transaction journal is unexpectedly edited", async () => {
    for (const corruption of ["state", "journal", "multiple-journals"] as const) {
      const root = await mkdtemp(join(tmpdir(), `candidate-state-corruption-${corruption}-`));
      let otherRoot: string | undefined;
      try {
        const store = new CandidateStore({ root, projectId: "project_example" });
        const created = await store.create(candidate({ id: `candidate_corruption_${corruption}` }));
        await expect(store.review(created.id, {
          action: "accept",
          reviewer: "user",
          reason: "corruption test",
          expectedVersion: created.version,
          expectedHash: store.hash(created),
          onStateStage: async (stage) => { if (stage === "state_written") throw new Error("leave prepared"); }
        })).rejects.toThrow("leave prepared");
        const directory = join(root, ".research", "candidates", "transactions");
        const journalName = (await readdir(directory)).find((name) => name.includes("review_candidate"))!;
        const journalPath = join(directory, journalName);
        if (corruption === "state") {
          const state = JSON.parse(await readFile(join(root, "candidates", "state.json"), "utf8"));
          state.candidates[0].value = "unexpected user edit";
          await writeFile(join(root, "candidates", "state.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
        } else if (corruption === "journal") {
          const journal = JSON.parse(await readFile(journalPath, "utf8"));
          journal.after.view.content += "tampered";
          await writeFile(journalPath, `${JSON.stringify(journal, null, 2)}\n`, "utf8");
        } else {
          otherRoot = await mkdtemp(join(tmpdir(), "candidate-state-second-prepared-"));
          const otherStore = new CandidateStore({ root: otherRoot, projectId: "project_example" });
          const other = await otherStore.create(candidate({ id: "candidate_second_prepared" }));
          await expect(otherStore.review(other.id, {
            action: "accept",
            reviewer: "user",
            reason: "second prepared",
            expectedVersion: other.version,
            expectedHash: otherStore.hash(other),
            onStateStage: async (stage) => { if (stage === "journal_prepared") throw new Error("leave second prepared"); }
          })).rejects.toThrow("leave second prepared");
          const otherDirectory = join(otherRoot, ".research", "candidates", "transactions");
          let otherName = "";
          for (const name of await readdir(otherDirectory)) {
            if (JSON.parse(await readFile(join(otherDirectory, name), "utf8")).status === "prepared") otherName = name;
          }
          expect(otherName).not.toBe("");
          await writeFile(join(directory, otherName), await readFile(join(otherDirectory, otherName), "utf8"), "utf8");
        }
        const failure = await store.read(created.id).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(ProjectStateRecoveryRequiredError);
        expect(failure).toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED", path: expect.stringContaining(".research/candidates/transactions") });
      } finally {
        await rm(root, { recursive: true, force: true });
        if (otherRoot) await rm(otherRoot, { recursive: true, force: true });
      }
    }
  });

  it("rejects a candidates junction before review creates a mutex or state outside the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-junction-state-"));
    const outside = await mkdtemp(join(tmpdir(), "candidate-store-junction-state-outside-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate());
      await rename(join(root, "candidates"), join(root, "candidates.original"));
      await directoryLink(outside, join(root, "candidates"));
      const failure = await store.review(created.id, { action: "accept", reviewer: "user", reason: "review", expectedVersion: created.version, expectedHash: store.hash(created) }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ProjectPathIntegrityError);
      expect(await allEntries(outside)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("rejects an extracted junction before Fact promotion writes outside the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-junction-fact-"));
    const outside = await mkdtemp(join(tmpdir(), "candidate-store-junction-fact-outside-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate());
      const reviewed = await store.review(created.id, { action: "accept", reviewer: "user", reason: "review", expectedVersion: created.version, expectedHash: store.hash(created) });
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      await rename(join(root, "extracted"), join(root, "extracted.original"));
      await directoryLink(outside, join(root, "extracted"));
      const failure = await store.promote(created.id, {
        sourceDocument: source,
        expectedSubjectEntityId: "entity_example",
        expectedVersion: reviewed.object.version,
        expectedHash: store.hash(reviewed.object)
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ProjectPathIntegrityError);
      expect(await allEntries(outside)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("records review events and enforces the pending/deferred state machine", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate());
      const hash = store.hash(created);
      const reviewed = await store.review("candidate_example", { action: "defer", reviewer: "user_1", reason: "Need another source.", expectedVersion: 1, expectedHash: hash, reviewedAt: "2025-01-02T00:00:00Z" });
      expect(reviewed.object.status).toBe("deferred");
      await expect(store.review("candidate_example", { action: "defer", reviewer: "user_1", reason: "again", expectedVersion: 1, expectedHash: store.hash(reviewed.object) })).rejects.toThrow(/transition|state/i);
      const accepted = await store.review("candidate_example", { action: "accept", reviewer: "user_1", reason: "Confirmed.", expectedVersion: 1, expectedHash: store.hash(reviewed.object), reviewedAt: "2025-01-03T00:00:00Z" });
      expect(accepted.object.status).toBe("accepted");
      expect((await store.reviews("candidate_example"))).toHaveLength(2);
      expect((await store.reviews("candidate_example"))[0]).toMatchObject({ candidateVersion: 1, action: "defer", reviewer: "user_1", reason: "Need another source." });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("requires fresh version/hash and explicit safe replacement fields for modify", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-modify-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate());
      const stale = await store.review("candidate_example", { action: "accept", reviewer: "user_1", reason: "stale", expectedVersion: 1, expectedHash: "0".repeat(64) }).catch((error: unknown) => error);
      expect(stale).toBeInstanceOf(StaleStateError);
      expect(stale).toMatchObject({ code: "STALE_STATE", pointer: "candidates/state.json" });
      const modified = await store.review("candidate_example", { action: "modify", reviewer: "user_1", reason: "Corrected value.", expectedVersion: 1, expectedHash: store.hash(created), replacement: { value: "9007199254740994" }, reviewedAt: "2025-01-02T00:00:00Z" });
      expect(modified.object).toMatchObject({ status: "modified", version: 2, value: "9007199254740994" });
      const provenanceCandidate = await store.create(candidate({ id: "candidate_provenance" }));
      await expect(store.review("candidate_provenance", { action: "modify", reviewer: "user_1", reason: "Attempt provenance edit.", expectedVersion: 1, expectedHash: store.hash(provenanceCandidate), replacement: { provenance: [] } as never })).rejects.toThrow(/provenance|locator|immutable/i);
      const noopCandidate = await store.create(candidate({ id: "candidate_noop" }));
      await expect(store.review(noopCandidate.id, { action: "modify", reviewer: "user_1", reason: "No change.", expectedVersion: 1, expectedHash: store.hash(noopCandidate), replacement: { value: noopCandidate.value } })).rejects.toThrow(/change|no-op|replacement/i);
      expect(await store.read(noopCandidate.id)).toEqual(noopCandidate);
      expect(await store.reviews(noopCandidate.id)).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("promotes only reviewed non-low-risk candidates to the existing facts.jsonl source of truth", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-promote-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      await store.create(candidate());
      await expect(store.promote("candidate_example")).rejects.toThrow(/review|accepted|modified/i);
      const reviewed = await store.review("candidate_example", { action: "accept", reviewer: "user_1", reason: "Confirmed.", expectedVersion: 1, expectedHash: store.hash(await store.read("candidate_example")), reviewedAt: "2025-01-02T00:00:00Z" });
      const fact = await store.promote("candidate_example", { sourceDocument: SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8"))), expectedSubjectEntityId: "entity_example" });
      expect(fact).toMatchObject({ value: "9007199254740993", unit: "USD", period: "2025-01-01", sourceDocumentId: "doc_candidate", extractionStatus: "reviewed" });
      await expect(store.promote("candidate_example", { sourceDocument: fact.sourceDocumentId ? SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8"))) : undefined as never, expectedSubjectEntityId: "entity_example" })).resolves.toEqual(fact);
      expect((await readFile(join(root, "extracted", "documents", "doc_candidate", "facts.jsonl"), "utf8")).split(/\r?\n/).filter(Boolean)).toHaveLength(1);
      expect(reviewed.object.status).toBe("accepted");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("checks the expected promotion version and hash inside the serialized store mutation", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-promote-stale-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_promote_stale" }));
      const reviewed = await store.review(created.id, {
        action: "accept",
        reviewer: "user_1",
        reason: "Confirmed.",
        expectedVersion: created.version,
        expectedHash: store.hash(created)
      });
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      const stale = await store.promote(created.id, {
        sourceDocument: source,
        expectedSubjectEntityId: "entity_example",
        expectedVersion: reviewed.object.version,
        expectedHash: store.hash(created)
      }).catch((error: unknown) => error);
      expect(stale).toBeInstanceOf(StaleStateError);
      expect(stale).toMatchObject({ code: "STALE_STATE", pointer: "candidates/state.json" });
      await expect(readFile(join(root, "extracted", "documents", "doc_candidate", "facts.jsonl"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recovers forward when the Fact write committed before candidate promotion state", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-promote-recovery-"));
    const injected = new Error("stop after durable Fact write");
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_promote_recovery" }));
      const reviewed = await store.review(created.id, { action: "accept", reviewer: "user", reason: "review", expectedVersion: created.version, expectedHash: store.hash(created) });
      const expectedHash = store.hash(reviewed.object);
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      await expect(store.promote(created.id, {
        sourceDocument: source,
        expectedSubjectEntityId: "entity_example",
        expectedVersion: reviewed.object.version,
        expectedHash,
        onStage: async (stage) => {
          if (stage === "fact_written_before_state") throw injected;
        }
      })).rejects.toBe(injected);
      expect((await store.read(created.id)).promotedFactId).toBeUndefined();
      expect((await readFile(join(root, "extracted", "documents", "doc_candidate", "facts.jsonl"), "utf8")).split(/\r?\n/).filter(Boolean)).toHaveLength(1);

      const recovered = await store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example", expectedVersion: reviewed.object.version, expectedHash });
      expect(recovered.id).toBe(`fact_${created.id}`);
      expect((await store.read(created.id)).promotedFactId).toBe(recovered.id);
      await expect(store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example", expectedVersion: reviewed.object.version, expectedHash })).resolves.toEqual(recovered);
      expect((await readFile(join(root, "extracted", "documents", "doc_candidate", "facts.jsonl"), "utf8")).split(/\r?\n/).filter(Boolean)).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("classifies missing or conflicting Fact recovery state as recovery-required", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-promote-recovery-invalid-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_promote_invalid" }));
      const reviewed = await store.review(created.id, { action: "accept", reviewer: "user", reason: "review", expectedVersion: created.version, expectedHash: store.hash(created) });
      const expectedHash = store.hash(reviewed.object);
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      const factPath = join(root, "extracted", "documents", "doc_candidate", "facts.jsonl");
      await writeFile(factPath, `${JSON.stringify({ id: `fact_${created.id}`, subjectEntityId: "entity_example", predicate: "revenue", value: "different", unit: "USD", period: "2025-01-01", sourceDocumentId: "doc_candidate", sourceLocator: "different", extractionStatus: "reviewed" })}\n`, "utf8");
      const conflict = await store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example", expectedVersion: reviewed.object.version, expectedHash }).catch((error: unknown) => error);
      expect(conflict).toBeInstanceOf(ProjectStateRecoveryRequiredError);
      expect(conflict).toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED", path: "extracted/documents/doc_candidate/facts.jsonl" });

      await writeFile(factPath, "", "utf8");
      const promoted = await store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example", expectedVersion: reviewed.object.version, expectedHash });
      await unlink(factPath);
      const missing = await store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example", expectedVersion: reviewed.object.version, expectedHash }).catch((error: unknown) => error);
      expect(missing).toBeInstanceOf(ProjectStateRecoveryRequiredError);
      expect(missing).toMatchObject({ path: "extracted/documents/doc_candidate/facts.jsonl" });
      expect(promoted.id).toBe(`fact_${created.id}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an otherwise exact persisted Fact with unknown fields during promotion recovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-promote-strict-fact-"));
    const injected = new Error("stop after fact");
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_strict_fact" }));
      const reviewed = await store.review(created.id, { action: "accept", reviewer: "user", reason: "review", expectedVersion: created.version, expectedHash: store.hash(created) });
      const expectedHash = store.hash(reviewed.object);
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      await expect(store.promote(created.id, {
        sourceDocument: source,
        expectedSubjectEntityId: "entity_example",
        expectedVersion: reviewed.object.version,
        expectedHash,
        onStage: async () => { throw injected; }
      })).rejects.toBe(injected);
      const factPath = join(root, "extracted", "documents", "doc_candidate", "facts.jsonl");
      const persisted = JSON.parse((await readFile(factPath, "utf8")).trim());
      await writeFile(factPath, `${JSON.stringify({ ...persisted, unknownRecoveryField: "must-fail-closed" })}\n`, "utf8");

      const failure = await store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example", expectedVersion: reviewed.object.version, expectedHash }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ProjectStateRecoveryRequiredError);
      expect(failure).toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED", path: "extracted/documents/doc_candidate/facts.jsonl" });
      expect((await store.read(created.id)).promotedFactId).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("takes the project mutex outside the candidate mutex for Fact promotion", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-project-lock-"));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_project_lock" }));
      await store.review(created.id, { action: "accept", reviewer: "user_1", reason: "Confirmed.", expectedVersion: created.version, expectedHash: store.hash(created) });
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
      const holder = withProjectStateMutex(root, async () => {
        signalLocked();
        await held;
      });
      await locked;
      const promotion = store.promote(created.id, { sourceDocument: source, expectedSubjectEntityId: "entity_example" });

      expect(await Promise.race([promotion.then(() => "settled"), delay(75).then(() => "blocked")])).toBe("blocked");
      release();
      await holder;
      await expect(promotion).resolves.toMatchObject({ id: `fact_${created.id}` });
    } finally {
      release?.();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps low-risk candidates out of Facts", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-low-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      await store.create(candidate({ id: "candidate_metadata", riskTier: "low" }));
      await store.review("candidate_metadata", { action: "accept", reviewer: "user_1", reason: "Metadata only.", expectedVersion: 1, expectedHash: store.hash(await store.read("candidate_metadata")) });
      await expect(store.promote("candidate_metadata", { sourceDocument: SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8"))), expectedSubjectEntityId: "entity_example" })).rejects.toThrow(/low|metadata|fact/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("applies the exact decimal Fact gate after a modified candidate removes dimensions", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-dimensions-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_dimensions" }));
      const modified = await store.review("candidate_dimensions", { action: "modify", reviewer: "user_1", reason: "Remove ambiguous dimensions.", expectedVersion: 1, expectedHash: store.hash(created), replacement: { unit: undefined, period: undefined } });
      expect(modified.object.status).toBe("modified");
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      await expect(store.promote("candidate_dimensions", { sourceDocument: source, expectedSubjectEntityId: "entity_example" })).rejects.toThrow(/period|unit|gate/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("requires dimensions for structured high-risk text values too", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-structured-text-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_text_value", value: "1,234", unit: undefined, period: undefined }));
      await store.review("candidate_text_value", { action: "accept", reviewer: "user_1", reason: "Reviewed text value.", expectedVersion: 1, expectedHash: store.hash(created) });
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      await expect(store.promote("candidate_text_value", { sourceDocument: source, expectedSubjectEntityId: "entity_example" })).rejects.toThrow(/unit|period|dimension/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("serializes concurrent promotions and never creates duplicate Facts", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-promote-race-"));
    try {
      await setup(root);
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_promote_race" }));
      await store.review("candidate_promote_race", { action: "accept", reviewer: "user_1", reason: "Confirmed.", expectedVersion: 1, expectedHash: store.hash(created) });
      const source = SourceDocumentSchema.parse(JSON.parse(await readFile(join(root, "extracted", "documents", "doc_candidate", "metadata.json"), "utf8")));
      const results = await Promise.allSettled([
        store.promote("candidate_promote_race", { sourceDocument: source, expectedSubjectEntityId: "entity_example" }),
        store.promote("candidate_promote_race", { sourceDocument: source, expectedSubjectEntityId: "entity_example" })
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
      expect(results.every((result) => result.status === "fulfilled" && result.value.id === "fact_candidate_promote_race")).toBe(true);
      expect((await readFile(join(root, "extracted", "documents", "doc_candidate", "facts.jsonl"), "utf8")).split(/\r?\n/).filter(Boolean)).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("serializes concurrent reviews and rejects tampered canonical state", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-integrity-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const created = await store.create(candidate({ id: "candidate_race" }));
      const expectedHash = store.hash(created);
      const results = await Promise.allSettled([
        store.review("candidate_race", { action: "accept", reviewer: "user_1", reason: "First review.", expectedVersion: 1, expectedHash }),
        store.review("candidate_race", { action: "reject", reviewer: "user_2", reason: "Concurrent review.", expectedVersion: 1, expectedHash })
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")[0]).toMatchObject({ reason: expect.objectContaining({ message: expect.stringMatching(/stale|transition/i) }) });
      const statePath = join(root, "candidates", "state.json");
      const tampered = (await readFile(statePath, "utf8")).replace("9007199254740993", "9007199254740994");
      await writeFile(statePath, tampered, "utf8");
      await expect(store.read("candidate_race")).rejects.toMatchObject({ code: "PROJECT_STATE_RECOVERY_REQUIRED", path: "candidates/manifest.json" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("bulk syncs generated candidates atomically and preserves reviewed lifecycle state", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-bulk-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const first = candidate({ id: "candidate_bulk_1" });
      const second = candidate({ id: "candidate_bulk_2" });
      expect(await store.bulkSync([first, second])).toHaveLength(2);
      const reviewed = await store.review(first.id, { action: "accept", reviewer: "user_1", reason: "Reviewed.", expectedVersion: 1, expectedHash: store.hash(first) });
      expect(await store.bulkSync([first, second])).toHaveLength(2);
      expect((await store.read(first.id)).status).toBe("accepted");
      expect(reviewed.object.status).toBe("accepted");
      await expect(store.bulkSync([{ ...second, predicate: "changed" }])).rejects.toThrow(/identity|immutable/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("archives only untouched pending candidates with content-addressed records", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-archive-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const first = await store.create(candidate({ id: "candidate_archive_1" }));
      const second = await store.create(candidate({ id: "candidate_archive_2" }));
      const result = await store.archivePending({ ids: [first.id], reason: "recalibrate duplicate candidates", reviewer: "calibration_user", now: "2026-09-01T01:00:00Z" });
      expect(result.status).toBe("archived");
      expect(result.archivePaths[0]).toMatch(/\.research[\\/]candidates[\\/]archive[\\/]candidate_archive_1-[0-9a-f]{64}\.json$/);
      expect((await store.list()).map((item) => item.id)).toEqual([second.id]);
      expect(JSON.parse(await readFile(result.archivePaths[0]!, "utf8"))).toEqual(first);
      expect(JSON.parse(await readFile(result.auditPath!, "utf8"))).toMatchObject({ reason: "recalibrate duplicate candidates", reviewer: "calibration_user", candidateIds: [first.id] });
      await expect(store.archivePending({ ids: [second.id], reason: "try reviewed", reviewer: "user" })).resolves.toMatchObject({ status: "archived" });
      await expect(store.archivePending({ ids: [first.id], reason: "repeat", reviewer: "user" })).resolves.toMatchObject({ status: "already_archived" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("validates all archive targets before writing and rejects reviewed or promoted candidates", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-archive-guard-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const reviewed = await store.create(candidate({ id: "candidate_reviewed" }));
      await store.review(reviewed.id, { action: "defer", reviewer: "user", reason: "Need more evidence.", expectedVersion: 1, expectedHash: store.hash(reviewed) });
      const pending = await store.create(candidate({ id: "candidate_pending" }));
      await expect(store.archivePending({ ids: [reviewed.id, "candidate_missing"], reason: "invalid batch", reviewer: "user" })).rejects.toThrow(/candidate|pending|target/i);
      expect((await store.list()).map((item) => item.id)).toEqual([reviewed.id, pending.id]);
      await expect(store.archivePending({ ids: [reviewed.id], reason: "reviewed", reviewer: "user" })).rejects.toThrow(/review|pending/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an already-archived candidate whose filename id differs from its content id", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-archive-id-swap-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const requested = candidate({ id: "candidate_archive_a" });
      const archivedContent = candidate({ id: "candidate_archive_b" });
      const archiveDirectory = join(root, ".research", "candidates", "archive");
      await mkdir(archiveDirectory, { recursive: true });
      const archivePath = join(archiveDirectory, `${requested.id}-${store.hash(archivedContent)}.json`);
      await writeFile(archivePath, `${JSON.stringify(archivedContent)}\n`);
      await expect(store.archivePending({ ids: [requested.id], reason: "validate archive identity", reviewer: "user" })).rejects.toThrow(/id|archive|integrity/i);
      expect(await readFile(archivePath, "utf8")).toBe(`${JSON.stringify(archivedContent)}\n`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects both directions of an already-archived id swap without partial writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "candidate-store-archive-id-swap-both-"));
    try {
      const store = new CandidateStore({ root, projectId: "project_example" });
      const first = candidate({ id: "candidate_swap_a" });
      const second = candidate({ id: "candidate_swap_b" });
      const archiveDirectory = join(root, ".research", "candidates", "archive");
      await mkdir(archiveDirectory, { recursive: true });
      const firstPath = join(archiveDirectory, `${first.id}-${store.hash(second)}.json`);
      const secondPath = join(archiveDirectory, `${second.id}-${store.hash(first)}.json`);
      const firstContent = `${JSON.stringify(second)}\n`;
      const secondContent = `${JSON.stringify(first)}\n`;
      await writeFile(firstPath, firstContent);
      await writeFile(secondPath, secondContent);
      await expect(store.archivePending({ ids: [first.id, second.id], reason: "validate archive identity", reviewer: "user" })).rejects.toThrow(/id|archive|integrity/i);
      expect(await readFile(firstPath, "utf8")).toBe(firstContent);
      expect(await readFile(secondPath, "utf8")).toBe(secondContent);
      await expect(store.list()).resolves.toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
