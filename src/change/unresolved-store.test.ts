import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UnresolvedStore } from "./unresolved-store.js";

describe("unresolved change store", () => {
  it("appends an unresolved delta with auditable pointers without overwriting it", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-unresolved-"));
    const record = {
      id: "unresolved_delta_1",
      deltaId: "delta_1",
      projectId: "project_acme",
      runId: "run_1",
      factIds: ["fact_1"],
      sourceDocumentIds: ["doc_1"],
      reasons: ["no EvidenceLink or Watchpoint matched"],
      status: "unresolved" as const,
      createdAt: "2026-08-30T00:00:00Z"
    };

    try {
      const store = new UnresolvedStore({ root });
      const path = await store.append(record, "# Unresolved\n\nNeeds bounded assessment.\n");
      expect(path).toBe(join(root, "changes", "unresolved", "unresolved_delta_1.md"));
      expect(await store.read(record.id)).toMatchObject({ object: record, body: expect.stringContaining("bounded assessment") });
      const before = await readFile(path, "utf8");
      await expect(store.append(record, "changed\n")).rejects.toThrow(/exists|append/i);
      expect(await readFile(path, "utf8")).toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects unsafe project, run, delta, fact, and source identifiers", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-unresolved-ids-"));
    const record = {
      id: "unresolved_delta_1",
      deltaId: "delta_1",
      projectId: "project_acme",
      runId: "run_1",
      factIds: ["fact_1"],
      sourceDocumentIds: ["doc_1"],
      reasons: ["unresolved"],
      status: "unresolved" as const,
      createdAt: "2026-08-30T00:00:00Z"
    };

    try {
      const store = new UnresolvedStore({ root });
      for (const invalid of [
        { projectId: "../project" },
        { runId: "../run" },
        { deltaId: "../delta" },
        { factIds: ["../fact"] },
        { sourceDocumentIds: ["../source"] }
      ]) {
        await expect(store.append({ ...record, ...invalid }, "# Unresolved\n")).rejects.toThrow(/identifier|safe|path/i);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
