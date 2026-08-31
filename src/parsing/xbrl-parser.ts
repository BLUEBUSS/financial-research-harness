import { load } from "cheerio";
import { ParsedArtifactSchema, XbrlDimensionSchema } from "../domain/schemas.js";
import type { ParserInput, ParserResult } from "./parser-result.js";

const MAX_SCALE = 10_000;
const MAX_DECIMAL_DIGITS = 10_000;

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

type ContextPeriod = { kind: "instant"; instant: string } | { kind: "start_end"; start: string; end: string };
type ContextInfo = { period: ContextPeriod; contextScope: "consolidated" | "dimensional" | "other"; dimensions: Array<{ kind: "explicit" | "typed"; dimension: string; member: string }> };

function parseContextSemantics(document: ReturnType<typeof load>, context: Parameters<ReturnType<typeof load>>[0]): { contextScope: ContextInfo["contextScope"]; dimensions: ContextInfo["dimensions"] } {
  const containers = document(context).find("*").toArray().filter((element) => localName(element) === "segment" || localName(element) === "scenario");
  if (containers.length === 0) return { contextScope: "consolidated", dimensions: [] };
  const dimensions: ContextInfo["dimensions"] = [];
  let unknown = false;
  for (const container of containers) {
    const children = document(container).children().toArray();
    if (children.length === 0) unknown = true;
    for (const child of children) {
      const name = localName(child);
      if (name === "explicitmember") {
        const dimension = document(child).attr("dimension");
        const member = document(child).text().trim();
        const parsed = dimension && member ? XbrlDimensionSchema.safeParse({ kind: "explicit", dimension, member }) : undefined;
        if (parsed?.success) dimensions.push(parsed.data);
        else unknown = true;
      } else if (name === "typedmember") {
        const dimension = document(child).attr("dimension");
        const member = document(child).text().replace(/\s+/gu, " ").trim();
        const parsed = dimension && member ? XbrlDimensionSchema.safeParse({ kind: "typed", dimension, member }) : undefined;
        if (parsed?.success) dimensions.push(parsed.data);
        else unknown = true;
      } else {
        unknown = true;
      }
    }
  }
  const sorted = dimensions.sort((left, right) => `${left.kind}|${left.dimension}|${left.member}`.localeCompare(`${right.kind}|${right.dimension}|${right.member}`));
  return { contextScope: unknown ? "other" : sorted.length > 0 ? "dimensional" : "other", dimensions: unknown ? [] : sorted };
}

function parseBoundedInteger(value: string | undefined, label: string): number {
  if (value === undefined) return 0;
  if (!/^[+-]?\d+$/u.test(value)) throw new Error(`invalid ${label}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || Math.abs(parsed) > MAX_SCALE) throw new Error(`decimal overflow in ${label}`);
  return parsed;
}

function normalizeFormat(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const local = value.toLowerCase().split(":").pop();
  if (local === "numdotdecimal" || local === "num-dot-decimal") return local;
  throw new Error("unsupported transformation format");
}

function validateDecimals(value: string | undefined): void {
  if (value !== undefined && value !== "INF" && !/^-?\d+$/u.test(value)) throw new Error("invalid decimals");
}

function normalizeRawNumber(raw: string, format: string | undefined): { digits: string; fractionDigits: number; negative: boolean } {
  const trimmed = raw.trim();
  const negative = trimmed.startsWith("-");
  const unsigned = trimmed.replace(/^[+-]/u, "");
  if (unsigned.includes(",")) {
    if (!/^\d{1,3}(,\d{3})*(?:\.\d+)?$/u.test(unsigned)) throw new Error("malformed decimal lexical value");
  } else if (!/^\d+(?:\.\d+)?$/u.test(unsigned)) {
    throw new Error("malformed decimal lexical value");
  }
  const withoutCommas = unsigned.replace(/,/gu, "");
  const [integer, fraction = ""] = withoutCommas.split(".");
  const digits = `${integer}${fraction}`.replace(/^0+(?=\d)/u, "");
  return { digits, fractionDigits: fraction.length, negative };
}

function applyDecimalScale(raw: string, format: string | undefined, sign: string | undefined, scale: number): { value: string; sign: "positive" | "negative" } {
  if (sign !== undefined && sign !== "-" && sign !== "+") throw new Error("invalid sign");
  const parsed = normalizeRawNumber(raw, format);
  const isZero = /^0+$/u.test(parsed.digits);
  const negative = !isZero && (sign === "-" || (sign === undefined && parsed.negative));
  const decimalPosition = parsed.digits.length - parsed.fractionDigits + scale;
  if (Math.abs(decimalPosition) > MAX_DECIMAL_DIGITS || parsed.digits.length + Math.abs(scale) > MAX_DECIMAL_DIGITS) throw new Error("decimal overflow");
  let integer: string;
  let fraction: string;
  if (decimalPosition <= 0) {
    integer = "0";
    fraction = `${"0".repeat(-decimalPosition)}${parsed.digits}`;
  } else if (decimalPosition >= parsed.digits.length) {
    integer = `${parsed.digits}${"0".repeat(decimalPosition - parsed.digits.length)}`;
    fraction = "";
  } else {
    integer = parsed.digits.slice(0, decimalPosition);
    fraction = parsed.digits.slice(decimalPosition);
  }
  integer = integer.replace(/^0+(?=\d)/u, "");
  fraction = fraction.replace(/0+$/u, "");
  const value = fraction ? `${integer}.${fraction}` : integer;
  return { value: negative ? `-${value}` : value, sign: negative ? "negative" : "positive" };
}

function parseUnit(document: ReturnType<typeof load>, element: Parameters<ReturnType<typeof load>>[0]): string | undefined {
  const descendants = document(element).find("*").toArray();
  const divide = descendants.find((child) => localName(child) === "divide");
  if (divide) {
    if (descendants.filter((child) => localName(child) === "divide").length !== 1) return undefined;
    const divideChildren = document(divide).children().toArray();
    if (divideChildren.length !== 2) return undefined;
    const numerator = divideChildren.find((child) => localName(child) === "unitnumerator");
    const denominator = divideChildren.find((child) => localName(child) === "unitdenominator");
    if (!numerator || !denominator) return undefined;
    const readSingleMeasure = (container: Parameters<ReturnType<typeof load>>[0]): string | undefined => {
      const children = document(container).children().toArray();
      if (children.length !== 1 || localName(children[0]) !== "measure" || document(children[0]).children().length !== 0) return undefined;
      return document(children[0]).text().trim() || undefined;
    };
    const numeratorMeasure = readSingleMeasure(numerator);
    const denominatorMeasure = readSingleMeasure(denominator);
    return numeratorMeasure && denominatorMeasure ? `${numeratorMeasure}/${denominatorMeasure}` : undefined;
  }
  const children = document(element).children().toArray();
  if (children.length !== 1 || localName(children[0]) !== "measure" || document(children[0]).children().length !== 0) return undefined;
  return document(children[0]).text().trim() || undefined;
}

export function parseInlineXbrl(input: ParserInput & { html: string }): ParserResult {
  const document = load(input.html, { xmlMode: false });
  const contexts = new Map<string, ContextInfo>();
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
      if (id && period) contexts.set(id, { period, ...parseContextSemantics(document, element) });
      else if (id) {
        const message = `malformed context ${id}`;
        warnings.push(message);
        diagnostics.push(message);
      }
    }
    if (name === "unit") {
      const id = document(element).attr("id");
      const measure = parseUnit(document, element);
      if (id && measure) units.set(id, measure);
      else if (id) {
        const message = `malformed unit ${id}`;
        warnings.push(message);
        diagnostics.push(message);
      }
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
    const unitRef = document(element).attr("unitref");
    const context = contextId ? contexts.get(contextId) : undefined;
    try {
      if (!concept || !contextId || !context || !unitRef || !units.has(unitRef)) throw new Error("missing or unknown unit/context");
      const format = normalizeFormat(document(element).attr("format"));
      const scale = parseBoundedInteger(document(element).attr("scale"), "scale");
      const decimals = document(element).attr("decimals");
      validateDecimals(decimals);
      const parsed = applyDecimalScale(document(element).text(), format, document(element).attr("sign"), scale);
      const key = `${concept}|${contextId}|${JSON.stringify(context.period)}`;
      const occurrence = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, occurrence);
      if (occurrence > 1) {
        duplicateFacts += 1;
        const message = `duplicate Inline XBRL fact ${concept} in ${contextId}`;
        warnings.push(message);
        diagnostics.push(message);
      }
      const candidate = {
        kind: "xbrl_fact" as const,
        id: `artifact_xbrl_${artifacts.length + 1}`,
        sourceDocumentId: input.sourceDocumentId,
        sourceHash: input.sourceHash,
        sourceClass: input.sourceClass,
        concept,
        normalizedValue: parsed.value,
        sign: parsed.sign,
        scale,
        ...(decimals !== undefined ? { decimals } : {}),
        contextId,
        contextScope: context.contextScope,
        dimensions: context.dimensions,
        unit: units.get(unitRef),
        period: context.period,
        locator: { sourceHash: input.sourceHash, concept, contextId, occurrence, contextScope: context.contextScope, dimensions: context.dimensions },
        parserName: "inline-xbrl",
        parserVersion: input.parserVersion,
        warnings: []
      };
      const checked = ParsedArtifactSchema.safeParse(candidate);
      if (!checked.success) throw new Error("parsed artifact schema validation failed");
      artifacts.push(checked.data);
    } catch (error) {
      malformedFacts += 1;
      const message = `malformed Inline XBRL numeric fact ${concept ?? "unknown"}: ${error instanceof Error ? error.message : "invalid value"}`;
      warnings.push(message);
      diagnostics.push(message);
    }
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
