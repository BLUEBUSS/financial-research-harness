import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SafeIdentifierSchema, SafeRelativePathSchema, SourceClassSchema } from "../domain/schemas.js";

const SourceFormatSchema = z.enum(["html", "pdf", "xbrl", "text", "json"]);
const SourceDocumentKindSchema = z.enum(["filing", "transcript", "report", "other"]);
const ResearchWindowSchema = z.enum(["baseline", "update"]);
const SecRequestPolicySchema = z.object({
  userAgentEnv: z.literal("FRH_SEC_USER_AGENT")
}).strict();

export const SourcePackSourceSchema = z.object({
  id: SafeIdentifierSchema.refine((value) => {
    if (/[. ]$/.test(value)) return false;
    const stem = value.split(".", 1)[0]!.toUpperCase();
    return !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem);
  }, "source id must be safe on Windows"),
  title: z.string().min(1),
  publisher: z.string().min(1),
  sourceClass: SourceClassSchema,
  sourceUrl: z.string().url().refine((value) => value.startsWith("https://"), "source URL must use HTTPS"),
  format: SourceFormatSchema,
  documentKind: SourceDocumentKindSchema.optional(),
  window: ResearchWindowSchema,
  expectedPeriod: z.string().min(1).optional(),
  extractionProfile: SafeRelativePathSchema.optional(),
  secRequestPolicy: SecRequestPolicySchema.optional()
}).strict();

export const SourcePackSchema = z.object({
  kind: z.literal("financial-research-source-pack"),
  version: z.literal(1),
  id: SafeIdentifierSchema,
  name: z.string().min(1),
  profile: z.literal("company"),
  sources: z.array(SourcePackSourceSchema).min(1)
}).strict().superRefine((pack, context) => {
  const ids = new Set<string>();
  let baselineCount = 0;
  for (const [index, source] of pack.sources.entries()) {
    const canonicalId = source.id.replace(/[. ]+$/, "").toLowerCase();
    if (ids.has(canonicalId)) {
      context.addIssue({ code: "custom", path: ["sources", index, "id"], message: "source ids must be unique" });
    }
    ids.add(canonicalId);
    if (source.window === "baseline") baselineCount += 1;
    const hostname = new URL(source.sourceUrl).hostname.toLowerCase().replace(/\.+$/, "");
    if ((hostname === "sec.gov" || hostname.endsWith(".sec.gov")) && !source.secRequestPolicy) {
      context.addIssue({
        code: "custom",
        path: ["sources", index, "secRequestPolicy"],
        message: "SEC sources require FRH_SEC_USER_AGENT request policy"
      });
    }
  }
  if (baselineCount === 0) {
    context.addIssue({ code: "custom", path: ["sources"], message: "source pack must contain at least one baseline source" });
  }
});

export type SourcePack = z.infer<typeof SourcePackSchema>;

export function parseSourcePack(input: string | unknown): SourcePack {
  return SourcePackSchema.parse(typeof input === "string" ? parseYaml(input) : input);
}

export async function readSourcePack(path: string): Promise<SourcePack> {
  return parseSourcePack(await readFile(path, "utf8"));
}
