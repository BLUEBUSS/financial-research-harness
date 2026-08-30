import { load } from "cheerio";
import type { ParserInput, ParserResult } from "./parser-result.js";

function localName(element: unknown): string {
  const tagName = typeof element === "object" && element !== null && "tagName" in element && typeof element.tagName === "string"
    ? element.tagName.toLowerCase()
    : undefined;
  return tagName ? (tagName.split(":").pop() ?? tagName) : "";
}

function childText(document: ReturnType<typeof load>, element: Parameters<ReturnType<typeof load>>[0], name: string): string | undefined {
  const found = document(element).find("*").toArray().find((child) => localName(child) === name);
  const text = found ? document(found).text().trim() : undefined;
  return text || undefined;
}

function parsePeriod(document: ReturnType<typeof load>, context: Parameters<ReturnType<typeof load>>[0]): { kind: "instant"; instant: string } | { kind: "start_end"; start: string; end: string } | undefined {
  const period = document(context).find("*").toArray().find((element) => localName(element) === "period");
  if (!period) return undefined;
  const instant = childText(document, period, "instant");
  if (instant) return { kind: "instant", instant };
  const start = childText(document, period, "startdate");
  const end = childText(document, period, "enddate");
  return start && end ? { kind: "start_end", start, end } : undefined;
}

function parseNumber(raw: string, sign: string | undefined, scale: number): number | undefined {
  const normalized = raw.replace(/,/gu, "").trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(normalized)) return undefined;
  const value = Number(normalized);
  if (!Number.isFinite(value)) return undefined;
  const signed = sign === "-" ? -Math.abs(value) : sign === "+" ? Math.abs(value) : value;
  const scaled = signed * (10 ** scale);
  return Number.isFinite(scaled) ? scaled : undefined;
}

export function parseInlineXbrl(input: ParserInput & { html: string }): ParserResult {
  const document = load(input.html, { xmlMode: false });
  const contexts = new Map<string, { period: { kind: "instant"; instant: string } | { kind: "start_end"; start: string; end: string } }>();
  const units = new Map<string, string>();
  const warnings: string[] = [];
  const diagnostics: string[] = [];
  let malformedFacts = 0;
  let unsupportedFacts = 0;
  let duplicateFacts = 0;

  document("*").each((_index, element) => {
    const name = localName(element);
    if (name === "context") {
      const id = document(element).attr("id");
      const period = parsePeriod(document, element);
      if (id && period) contexts.set(id, { period });
      else if (id) warnings.push(`malformed context ${id}`);
    }
    if (name === "unit") {
      const id = document(element).attr("id");
      const measure = childText(document, element, "measure");
      if (id && measure) units.set(id, measure);
    }
  });

  const occurrences = new Map<string, number>();
  const artifacts: ParserResult["artifacts"] = [];
  document("*").each((_index, element) => {
    const name = localName(element);
    if (name === "nonnumeric") {
      unsupportedFacts += 1;
      const message = `unsupported Inline XBRL nonNumeric fact ${document(element).attr("name") ?? "unknown"}`;
      warnings.push(message);
      diagnostics.push(message);
      return;
    }
    if (name !== "nonfraction") return;
    const concept = document(element).attr("name");
    const contextId = document(element).attr("contextref");
    const context = contextId ? contexts.get(contextId) : undefined;
    const raw = document(element).text().trim();
    const scaleText = document(element).attr("scale");
    const scale = scaleText === undefined ? 0 : Number(scaleText);
    const value = parseNumber(raw, document(element).attr("sign"), Number.isInteger(scale) ? scale : Number.NaN);
    if (!concept || !contextId || !context || value === undefined || !Number.isInteger(scale)) {
      malformedFacts += 1;
      const message = `malformed Inline XBRL numeric fact ${concept ?? "unknown"}`;
      warnings.push(message);
      diagnostics.push(message);
      return;
    }
    const key = `${concept}|${contextId}|${JSON.stringify(context.period)}`;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    if (occurrence > 1) {
      duplicateFacts += 1;
      const message = `duplicate Inline XBRL fact ${concept} in ${contextId}`;
      warnings.push(message);
      diagnostics.push(message);
    }
    const sign = document(element).attr("sign") === "-" || value < 0 ? "negative" : "positive";
    artifacts.push({
      kind: "xbrl_fact",
      id: `artifact_xbrl_${artifacts.length + 1}`,
      sourceDocumentId: input.sourceDocumentId,
      sourceHash: input.sourceHash,
      sourceClass: input.sourceClass,
      concept,
      normalizedValue: value,
      sign,
      scale,
      decimals: document(element).attr("decimals") ?? undefined,
      contextId,
      unit: document(element).attr("unitref") ? units.get(document(element).attr("unitref")!) : undefined,
      period: context.period,
      locator: { sourceHash: input.sourceHash, concept, contextId, occurrence },
      parserName: "inline-xbrl",
      parserVersion: input.parserVersion,
      warnings: []
    });
  });

  return {
    sourceDocumentId: input.sourceDocumentId,
    sourceClass: input.sourceClass,
    sourceHash: input.sourceHash,
    parserName: "inline-xbrl",
    parserVersion: input.parserVersion,
    artifacts,
    coverage: { facts: artifacts.length, contexts: contexts.size, duplicateFacts, malformedFacts, unsupportedFacts },
    warnings,
    diagnostics
  };
}
