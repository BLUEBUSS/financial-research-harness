import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomicWriteText } from "../storage/atomic-write.js";

const FullDiagnosticsSchema = z.object({
  kind: z.literal("financial-research-dogfood-diagnostics"),
  version: z.literal(1),
  warnings: z.array(z.string()),
  diagnostics: z.array(z.string())
}).strict();

export const DiagnosticSummarySchema = z.object({
  warningCount: z.number().int().nonnegative(),
  diagnosticCount: z.number().int().nonnegative(),
  counts: z.record(z.string(), z.number().int().positive()),
  samples: z.record(z.string(), z.array(z.string().max(240)).max(3)),
  fullPath: z.string().min(1),
  fullHash: z.string().regex(/^[0-9a-f]{64}$/)
}).strict();

export type DiagnosticSummary = z.infer<typeof DiagnosticSummarySchema>;

function codeFor(message: string): string {
  if (/unsupported.*nonnumeric/i.test(message)) return "xbrl_unsupported_nonnumeric";
  if (/unsupported.*transformation|unsupported.*format/i.test(message)) return "xbrl_unsupported_transformation";
  if (/duplicate.*xbrl/i.test(message)) return "xbrl_duplicate_fact";
  if (/malformed.*xbrl|malformed.*numeric/i.test(message)) return "xbrl_malformed_fact";
  if (/context.*scope/i.test(message)) return "candidate_context_mismatch";
  if (/unit mismatch/i.test(message)) return "candidate_unit_mismatch";
  if (/source.*scope mismatch/i.test(message)) return "candidate_source_mismatch";
  if (/malformed-pdf|encrypted-or-restricted-pdf|restricted-pdf|empty-pdf|image-only-or-empty-pdf/i.test(message)) return "pdf_fatal";
  if (/unsupported source format/i.test(message)) return "source_unsupported_format";
  return "other";
}

function boundedSample(message: string): string {
  return message.length > 240 ? `${message.slice(0, 237)}...` : message;
}

export function aggregateDiagnostics(input: { warnings: string[]; diagnostics: string[] }): Omit<DiagnosticSummary, "fullPath" | "fullHash"> {
  const all = [...input.warnings, ...input.diagnostics];
  const counts: Record<string, number> = {};
  const samples: Record<string, string[]> = {};
  for (const message of all) {
    const code = codeFor(message);
    counts[code] = (counts[code] ?? 0) + 1;
    samples[code] ??= [];
    if (samples[code]!.length < 3 && !samples[code]!.includes(message)) samples[code]!.push(boundedSample(message));
  }
  return { warningCount: input.warnings.length, diagnosticCount: input.diagnostics.length, counts, samples };
}

export async function writeDiagnostics(input: { projectRoot: string; window: "baseline" | "update"; warnings: string[]; diagnostics: string[] }): Promise<DiagnosticSummary> {
  const payload = FullDiagnosticsSchema.parse({ kind: "financial-research-dogfood-diagnostics", version: 1, warnings: input.warnings, diagnostics: input.diagnostics });
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  const fullHash = createHash("sha256").update(content, "utf8").digest("hex");
  const fullPath = join(input.projectRoot, ".research", "dogfood", "diagnostics", `${input.window}-${fullHash}.json`);
  await mkdir(join(input.projectRoot, ".research", "dogfood", "diagnostics"), { recursive: true });
  try {
    await readDiagnostics(fullPath);
    return DiagnosticSummarySchema.parse({ ...aggregateDiagnostics(input), fullPath, fullHash });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await atomicWriteText(fullPath, content);
  return DiagnosticSummarySchema.parse({ ...aggregateDiagnostics(input), fullPath, fullHash });
}

export async function readDiagnostics(path: string, options?: { maxBytes?: number }): Promise<z.infer<typeof FullDiagnosticsSchema>> {
  if (options?.maxBytes !== undefined) {
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("diagnostics maxBytes must be a positive safe integer");
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > options.maxBytes) throw new Error("dogfood diagnostics exceeds bounded size");
  }
  const content = await readFile(path, "utf8");
  if (options?.maxBytes !== undefined && Buffer.byteLength(content, "utf8") > options.maxBytes) throw new Error("dogfood diagnostics exceeds bounded size");
  const parsed = FullDiagnosticsSchema.parse(JSON.parse(content));
  const expectedHash = path.match(/(?:baseline|update)-([0-9a-f]{64})\.json$/i)?.[1];
  const actualHash = createHash("sha256").update(content, "utf8").digest("hex");
  if (!expectedHash || expectedHash !== actualHash) throw new Error("dogfood diagnostics integrity check failed");
  return parsed;
}
