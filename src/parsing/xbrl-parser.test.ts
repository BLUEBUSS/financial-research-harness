import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInlineXbrl } from "./xbrl-parser.js";

const sourceHash = "c".repeat(64);

describe("generic deterministic Inline XBRL parser", () => {
  it("extracts numeric semantics, contexts, periods, units, and stable occurrences", async () => {
    const html = await readFile(resolve("fixtures/parsing/sample-inline-xbrl.html"), "utf8");
    const result = parseInlineXbrl({ sourceDocumentId: "doc_xbrl", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    const facts = result.artifacts.filter((artifact) => artifact.kind === "xbrl_fact");
    expect(facts).toHaveLength(3);
    expect(facts[0]).toMatchObject({ concept: "ex:Revenue", normalizedValue: "1500", unit: "iso4217:USD", contextId: "ctx_duration", scale: 3, decimals: "-3", period: { kind: "start_end", start: "2025-01-01", end: "2025-03-31" }, locator: { occurrence: 1 } });
    expect(facts[1]).toMatchObject({ concept: "ex:Revenue", locator: { occurrence: 2 } });
    expect(facts[2]).toMatchObject({ concept: "ex:Liability", normalizedValue: "-2", sign: "negative", contextId: "ctx_instant", period: { kind: "instant", instant: "2025-03-31" } });
    expect(result.warnings.join(" ")).toMatch(/duplicate|malformed|unsupported/i);
    expect(result.coverage).toMatchObject({ facts: 3, duplicateFacts: 1, malformedFacts: 1, unsupportedFacts: 1 });
  });

  it("returns the same locators across repeated parses and no research conclusions", async () => {
    const html = await readFile(resolve("fixtures/parsing/sample-inline-xbrl.html"), "utf8");
    const input = { sourceDocumentId: "doc_xbrl", sourceClass: "primary" as const, sourceHash, html, parserVersion: "xbrl-v2" };
    const first = parseInlineXbrl(input);
    expect(parseInlineXbrl(input)).toEqual(first);
    expect(first.artifacts.some((artifact) => "claim" in artifact || "materiality" in artifact || "direction" in artifact)).toBe(false);
  });

  it("preserves arbitrary-precision decimal values and canonicalizes scale and negative zero", () => {
    const html = `<html><body>
      <xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:unit id="u"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit>
      <ix:nonFraction name="ex:Large" contextRef="c" unitRef="u">9007199254740993</ix:nonFraction>
      <ix:nonFraction name="ex:Scaled" contextRef="c" unitRef="u" scale="-2">123.45</ix:nonFraction>
      <ix:nonFraction name="ex:Zero" contextRef="c" unitRef="u" sign="-">0.00</ix:nonFraction>
    </body></html>`;
    const result = parseInlineXbrl({ sourceDocumentId: "doc_precision", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    expect(result.artifacts.map((artifact) => artifact.kind === "xbrl_fact" ? artifact.normalizedValue : undefined)).toEqual(["9007199254740993", "1.2345", "0"]);
  });

  it("rejects missing or unknown units, unsupported transformations, invalid sign/scale/decimals, and malformed values", () => {
    const html = `<html><body>
      <xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:unit id="u"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit>
      <ix:nonFraction name="ex:MissingUnit" contextRef="c">1</ix:nonFraction>
      <ix:nonFraction name="ex:UnknownUnit" contextRef="c" unitRef="missing">1</ix:nonFraction>
      <ix:nonFraction name="ex:Format" contextRef="c" unitRef="u" format="ixt:unknown">1,5</ix:nonFraction>
      <ix:nonFraction name="ex:Sign" contextRef="c" unitRef="u" sign="sideways">1</ix:nonFraction>
      <ix:nonFraction name="ex:Scale" contextRef="c" unitRef="u" scale="">1</ix:nonFraction>
      <ix:nonFraction name="ex:Decimals" contextRef="c" unitRef="u" decimals="abc">1</ix:nonFraction>
      <ix:nonFraction name="ex:Malformed" contextRef="c" unitRef="u">1,5</ix:nonFraction>
    </body></html>`;
    const result = parseInlineXbrl({ sourceDocumentId: "doc_invalid", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    expect(result.artifacts).toEqual([]);
    expect(result.coverage).toMatchObject({ facts: 0, malformedFacts: 7 });
    expect(result.diagnostics.join(" ")).toMatch(/unit|format|sign|scale|decimal|malformed/i);
  });

  it("canonicalizes a supported divide unit and rejects numeric overflow", () => {
    const html = `<html><body>
      <xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:unit id="rate"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unitNumerator><xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>
      <ix:nonFraction name="ex:Rate" contextRef="c" unitRef="rate" format="ixt:numdotdecimal">1.25</ix:nonFraction>
      <ix:nonFraction name="ex:TooLarge" contextRef="c" unitRef="rate" scale="100000">1</ix:nonFraction>
    </body></html>`;
    const result = parseInlineXbrl({ sourceDocumentId: "doc_units", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0]).toMatchObject({ unit: "iso4217:USD/xbrli:shares", normalizedValue: "1.25" });
    expect(result.diagnostics.join(" ")).toMatch(/overflow/i);
  });

  it("supports the common num-dot-decimal transformation but does not guess European decimals", () => {
    const html = `<html><body>
      <xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:unit id="u"><xbrli:measure>USD</xbrli:measure></xbrli:unit>
      <ix:nonFraction name="ex:Valid" contextRef="c" unitRef="u" format="ixt:numdotdecimal">1.50</ix:nonFraction>
      <ix:nonFraction name="ex:European" contextRef="c" unitRef="u" format="ixt:numdotdecimal">1,50</ix:nonFraction>
    </body></html>`;
    const result = parseInlineXbrl({ sourceDocumentId: "doc_format", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0]).toMatchObject({ concept: "ex:Valid", normalizedValue: "1.5" });
    expect(result.diagnostics.join(" ")).toMatch(/malformed|format/i);
  });

  it("classifies consolidated, explicit, typed, and unknown context semantics without context-id rules", () => {
    const html = `<html><body>
      <xbrli:context id="consolidated"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:context id="explicit"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period><xbrli:segment><xbrldi:explicitMember dimension="ex:RegionAxis">ex:USMember</xbrldi:explicitMember></xbrli:segment></xbrli:context>
      <xbrli:context id="typed"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period><xbrli:segment><xbrldi:typedMember dimension="ex:CustomerAxis"><ex:CustomerCode>alpha</ex:CustomerCode></xbrldi:typedMember></xbrli:segment></xbrli:context>
      <xbrli:context id="unknown"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period><xbrli:scenario><ex:OpaqueScenario>alpha</ex:OpaqueScenario></xbrli:scenario></xbrli:context>
      <xbrli:unit id="u"><xbrli:measure>USD</xbrli:measure></xbrli:unit>
      <ix:nonFraction name="ex:Consolidated" contextRef="consolidated" unitRef="u">1</ix:nonFraction>
      <ix:nonFraction name="ex:Explicit" contextRef="explicit" unitRef="u">2</ix:nonFraction>
      <ix:nonFraction name="ex:Typed" contextRef="typed" unitRef="u">3</ix:nonFraction>
      <ix:nonFraction name="ex:Unknown" contextRef="unknown" unitRef="u">4</ix:nonFraction>
    </body></html>`;
    const input = { sourceDocumentId: "doc_scope", sourceClass: "primary" as const, sourceHash, html, parserVersion: "xbrl-v2" };
    const result = parseInlineXbrl(input);
    expect(result.artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ concept: "ex:Consolidated", contextScope: "consolidated", dimensions: [], locator: expect.objectContaining({ contextScope: "consolidated", dimensions: [] }) }),
      expect.objectContaining({ concept: "ex:Explicit", contextScope: "dimensional", dimensions: [{ kind: "explicit", dimension: "ex:RegionAxis", member: "ex:USMember" }], locator: expect.objectContaining({ contextScope: "dimensional", dimensions: [{ kind: "explicit", dimension: "ex:RegionAxis", member: "ex:USMember" }] }) }),
      expect.objectContaining({ concept: "ex:Typed", contextScope: "dimensional", dimensions: [{ kind: "typed", dimension: "ex:CustomerAxis", member: "alpha" }] }),
      expect.objectContaining({ concept: "ex:Unknown", contextScope: "other", dimensions: [] })
    ]));
    expect(parseInlineXbrl(input)).toEqual(result);
  });

  it("accepts grouped and ungrouped num-dot-decimal values while rejecting bad grouping", () => {
    const html = `<html><body>
      <xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:unit id="u"><xbrli:measure>USD</xbrli:measure></xbrli:unit>
      <ix:nonFraction name="ex:Grouped" contextRef="c" unitRef="u" format="ixt:num-dot-decimal">1,234.50</ix:nonFraction>
      <ix:nonFraction name="ex:Plain" contextRef="c" unitRef="u" format="ixt:numdotdecimal">1234.50</ix:nonFraction>
      <ix:nonFraction name="ex:European" contextRef="c" unitRef="u" format="ixt:num-dot-decimal">1,50</ix:nonFraction>
      <ix:nonFraction name="ex:BadGrouping" contextRef="c" unitRef="u" format="ixt:num-dot-decimal">12,34.50</ix:nonFraction>
    </body></html>`;
    const result = parseInlineXbrl({ sourceDocumentId: "doc_grouped", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    expect(result.artifacts.map((artifact) => artifact.kind === "xbrl_fact" ? artifact.normalizedValue : undefined)).toEqual(["1234.5", "1234.5"]);
    expect(result.coverage).toMatchObject({ facts: 2, malformedFacts: 2 });
  });

  it("rejects divide units with multiple numerator or denominator measures", () => {
    const html = `<html><body>
      <xbrli:context id="c"><xbrli:period><xbrli:instant>2025-01-01</xbrli:instant></xbrli:period></xbrli:context>
      <xbrli:unit id="bad"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>USD</xbrli:measure><xbrli:measure>EUR</xbrli:measure></xbrli:unitNumerator><xbrli:unitDenominator><xbrli:measure>shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>
      <ix:nonFraction name="ex:BadUnit" contextRef="c" unitRef="bad">1</ix:nonFraction>
    </body></html>`;
    const result = parseInlineXbrl({ sourceDocumentId: "doc_bad_unit", sourceClass: "primary", sourceHash, html, parserVersion: "xbrl-v2" });
    expect(result.artifacts).toEqual([]);
    expect(result.diagnostics.join(" ")).toMatch(/unit|malformed|unsupported/i);
  });
});
