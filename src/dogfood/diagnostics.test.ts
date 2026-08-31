import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aggregateDiagnostics, readDiagnostics, writeDiagnostics } from "./diagnostics.js";

describe("bounded dogfood diagnostics", () => {
  it("keeps complete diagnostics on disk while returning bounded stable summaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "dogfood-diagnostics-"));
    const repeated = Array.from({ length: 300 }, (_, index) => `malformed Inline XBRL numeric fact ex:Revenue_${index % 5}`);
    try {
      const summary = await writeDiagnostics({ projectRoot: root, window: "baseline", warnings: repeated, diagnostics: [...repeated, "unsupported source format text for source_other", "candidate context scope mismatch for artifact_1"] });
      expect(summary.warningCount).toBe(300);
      expect(summary.diagnosticCount).toBe(302);
      expect(summary.counts.xbrl_malformed_fact).toBe(600);
      expect(summary.samples.xbrl_malformed_fact).toHaveLength(3);
      expect(JSON.stringify(summary).length).toBeLessThan(12_000);
      expect(summary.fullPath).toContain(".research");
      expect(summary.fullHash).toMatch(/^[0-9a-f]{64}$/);
      expect((await readFile(summary.fullPath, "utf8"))).toContain("malformed Inline XBRL");
      await expect(readDiagnostics(summary.fullPath)).resolves.toMatchObject({ diagnostics: expect.any(Array), warnings: expect.any(Array) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("classifies unknown messages as other without leaking a source body", () => {
    const summary = aggregateDiagnostics({ warnings: ["unknown parser condition"], diagnostics: ["source body sentinel must not be copied"] });
    expect(summary.counts.other).toBe(2);
    expect(summary.samples.other).toEqual(["unknown parser condition", "source body sentinel must not be copied"]);
  });

  it("uses a stable content-addressed path and rejects a tampered existing payload", async () => {
    const root = await mkdtemp(join(tmpdir(), "dogfood-diagnostics-idempotent-"));
    try {
      const input = { projectRoot: root, window: "update" as const, warnings: ["one warning"], diagnostics: ["one diagnostic"] };
      const first = await writeDiagnostics(input);
      const second = await writeDiagnostics(input);
      expect(second.fullPath).toBe(first.fullPath);
      expect(await readdir(join(root, ".research", "dogfood", "diagnostics"))).toHaveLength(1);
      await writeFile(first.fullPath, (await readFile(first.fullPath, "utf8")).replace("one diagnostic", "tampered diagnostic"));
      await expect(writeDiagnostics(input)).rejects.toThrow(/integrity|hash/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
