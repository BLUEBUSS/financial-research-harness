import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInlineXbrl } from "./xbrl-parser.js";

const sourceHash = "c".repeat(64);

describe("generic deterministic Inline XBRL parser", () => {
  it("extracts numeric semantics, contexts, periods, units, and stable occurrences", async () => {
    const html = await readFile(resolve("fixtures/parsing/sample-inline-xbrl.html"), "utf8");
    const result = parseInlineXbrl({ sourceDocumentId: "doc_xbrl", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v1" });
    const facts = result.artifacts.filter((artifact) => artifact.kind === "xbrl_fact");
    expect(facts).toHaveLength(3);
    expect(facts[0]).toMatchObject({ concept: "ex:Revenue", normalizedValue: 1500, unit: "iso4217:USD", contextId: "ctx_duration", scale: 3, decimals: "-3", period: { kind: "start_end", start: "2025-01-01", end: "2025-03-31" }, locator: { occurrence: 1 } });
    expect(facts[1]).toMatchObject({ concept: "ex:Revenue", locator: { occurrence: 2 } });
    expect(facts[2]).toMatchObject({ concept: "ex:Liability", normalizedValue: -2, sign: "negative", contextId: "ctx_instant", period: { kind: "instant", instant: "2025-03-31" } });
    expect(result.warnings.join(" ")).toMatch(/duplicate|malformed|unsupported/i);
    expect(result.coverage).toMatchObject({ facts: 3, duplicateFacts: 1, malformedFacts: 1, unsupportedFacts: 1 });
  });

  it("returns the same locators across repeated parses and no research conclusions", async () => {
    const html = await readFile(resolve("fixtures/parsing/sample-inline-xbrl.html"), "utf8");
    const input = { sourceDocumentId: "doc_xbrl", sourceClass: "primary" as const, sourceHash, html, parserVersion: "xbrl-v1" };
    const first = parseInlineXbrl(input);
    expect(parseInlineXbrl(input)).toEqual(first);
    expect(first.artifacts.some((artifact) => "claim" in artifact || "materiality" in artifact || "direction" in artifact)).toBe(false);
  });
});
