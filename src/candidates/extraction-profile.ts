import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SafeIdentifierSchema } from "../domain/schemas.js";

const RiskTierSchema = z.enum(["low", "medium", "high"]);
const PeriodPolicySchema = z.enum(["required", "optional", "exact"]);
const nonEmpty = z.string().min(1);

const RuleCommon = {
  id: SafeIdentifierSchema,
  entityIds: z.array(SafeIdentifierSchema).min(1).max(1).optional(),
  sourceDocumentIds: z.array(SafeIdentifierSchema).min(1).optional(),
  entityAliases: z.array(nonEmpty).min(1).optional(),
  predicate: nonEmpty,
  riskTier: RiskTierSchema
};

const XbrlRuleSchema = z.object({
  ...RuleCommon,
  artifactKind: z.literal("xbrl_fact"),
  concepts: z.array(nonEmpty).min(1),
  labels: z.array(nonEmpty).min(1).optional(),
  expectedUnits: z.array(nonEmpty).min(1).optional(),
  allowedContextScopes: z.enum(["consolidated", "dimensional", "other"]).array().min(1),
  periodPolicy: PeriodPolicySchema,
  expectedPeriods: z.array(nonEmpty).min(1).optional()
}).strict().superRefine((rule, context) => {
  if (rule.periodPolicy === "exact" && !rule.expectedPeriods) context.addIssue({ code: "custom", path: ["expectedPeriods"], message: "exact period policy requires expected periods" });
  if ((rule.riskTier === "medium" || rule.riskTier === "high") && (!rule.entityIds || !rule.sourceDocumentIds)) context.addIssue({ code: "custom", path: ["entityIds"], message: "structured medium/high rules require one entity and source scope" });
});

const PeriodSourceSchema = z.object({
  kind: z.enum(["row", "column", "literal"]),
  value: nonEmpty.optional()
}).strict().superRefine((source, context) => {
  if (source.kind === "literal" && !source.value) context.addIssue({ code: "custom", path: ["value"], message: "literal period source requires a value" });
});

const TableRuleSchema = z.object({
  ...RuleCommon,
  artifactKind: z.literal("table_cell"),
  tables: z.array(nonEmpty).min(1).optional(),
  rows: z.array(nonEmpty).min(1).optional(),
  columns: z.array(nonEmpty).min(1).optional(),
  expectedUnits: z.array(nonEmpty).min(1).optional(),
  periodPolicy: PeriodPolicySchema.default("optional"),
  periodSource: PeriodSourceSchema.optional(),
  expectedPeriods: z.array(nonEmpty).min(1).optional()
}).strict().superRefine((rule, context) => {
  if (!rule.tables && !rule.rows && !rule.columns) context.addIssue({ code: "custom", path: [], message: "table rule requires a literal table, row, or column match" });
  if ((rule.periodPolicy === "required" || rule.periodPolicy === "exact") && !rule.periodSource) context.addIssue({ code: "custom", path: ["periodSource"], message: "table required/exact period policy requires a period source" });
  if (rule.periodPolicy === "exact" && !rule.expectedPeriods) context.addIssue({ code: "custom", path: ["expectedPeriods"], message: "exact period policy requires expected periods" });
  if ((rule.riskTier === "medium" || rule.riskTier === "high") && (!rule.entityIds || !rule.sourceDocumentIds)) context.addIssue({ code: "custom", path: ["entityIds"], message: "structured medium/high rules require one entity and source scope" });
});

const NarrativeRuleSchema = z.object({
  ...RuleCommon,
  artifactKind: z.enum(["text_block", "pdf_page_text"]),
  sections: z.array(nonEmpty).min(1),
  keywords: z.array(nonEmpty).min(1),
  maxExcerptChars: z.number().int().positive().max(600).optional()
}).strict();

export const ExtractionRuleSchema = z.discriminatedUnion("artifactKind", [XbrlRuleSchema, TableRuleSchema, NarrativeRuleSchema]);

export const ExtractionProfileSchema = z.object({
  kind: z.literal("financial-research-extraction-profile"),
  version: z.literal(1),
  id: SafeIdentifierSchema,
  name: nonEmpty,
  maxExcerptChars: z.number().int().positive().max(600).default(600),
  rules: z.array(ExtractionRuleSchema).min(1)
}).strict().superRefine((profile, context) => {
  const ids = new Set<string>();
  profile.rules.forEach((rule, index) => {
    if (ids.has(rule.id)) context.addIssue({ code: "custom", path: ["rules", index, "id"], message: "rule ids must be unique" });
    ids.add(rule.id);
    if ((rule.riskTier === "medium" || rule.riskTier === "high") && (!rule.entityIds || rule.entityIds.length !== 1)) {
      context.addIssue({ code: "custom", path: ["rules", index, "entityIds"], message: "medium/high rules require exactly one subject entity" });
    }
  });
});

export type ExtractionRule = z.infer<typeof ExtractionRuleSchema>;
export type ExtractionProfile = z.infer<typeof ExtractionProfileSchema>;

export function parseExtractionProfile(input: string | unknown): ExtractionProfile {
  return ExtractionProfileSchema.parse(typeof input === "string" ? parseYaml(input) : input);
}

export async function readExtractionProfile(path: string): Promise<ExtractionProfile> {
  return parseExtractionProfile(await readFile(path, "utf8"));
}
