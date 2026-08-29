import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { FactSchema } from "../../../src/domain/schemas.js";

const root = join(process.cwd(), "fixtures", "nvda", "historical");

describe("historical reference fixture integrity", () => {
  it("has source metadata, expected facts, and expected change references", async () => {
    const sourcesText = await readFile(join(root, "sources.yaml"), "utf8");
    const sources = parseYaml(sourcesText) as { sources: Array<Record<string, unknown>> };
    const facts = (await readFile(join(root, "expected-facts.jsonl"), "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const changes = JSON.parse(await readFile(join(root, "expected-changes.json"), "utf8")) as Array<Record<string, unknown>>;

    expect(sources.sources.length).toBeGreaterThan(0);
    expect(sources.sources.every((source) => typeof source.sourceUrl === "string" && String(source.sourceUrl).startsWith("https://"))).toBe(true);
    expect(sources.sources.every((source) => ["primary", "verified_external", "external_signal", "user_material"].includes(String(source.sourceClass)))).toBe(true);
    expect(sources.sources.some((source) => source.upstreamSourceId === "tsmc_annual_report_2024")).toBe(true);
    expect(facts.length).toBeGreaterThan(0);
    const sourceIds = new Set(sources.sources.map((source) => String(source.id)));
    for (const fact of facts) {
      expect(() => FactSchema.parse(fact)).not.toThrow();
      expect(sourceIds.has(fact.sourceDocumentId)).toBe(true);
    }
    expect(facts.every((fact) => fact.sourceDocumentId && fact.sourceLocator && fact.asOf)).toBe(true);
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((change) => Array.isArray(change.evidenceLinkIds))).toBe(true);
  });
});
