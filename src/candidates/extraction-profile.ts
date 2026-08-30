import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SafeIdentifierSchema } from "../domain/schemas.js";

const RiskTierSchema = z.enum(["low", "medium", "high"]);
const PeriodPolicySchema = z.enum(["required", "optional", "exact"]);
const nonEmpty = z.string().min(1);

const RuleCommon = {
  id: SafeIdentifierSchema,
  entityIds: z.array(SafeIdentifierSchema).min(1).optional(),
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
  periodPolicy: PeriodPolicySchema,
  expectedPeriods: z.array(nonEmpty).min(1).optional()
}).strict().superRefine((rule, context) => {
  if (rule.periodPolicy === "exact" && !rule.expectedPeriods) context.addIssue({ code: "custom", path: ["expectedPeriods"], message: "exact period policy requires expected periods" });
});

const TableRuleSchema = z.object({
  ...RuleCommon,
  artifactKind: z.literal("table_cell"),
  tables: z.array(nonEmpty).min(1).optional(),
  rows: z.array(nonEmpty).min(1).optional(),
  columns: z.array(nonEmpty).min(1).optional(),
  periodPolicy: PeriodPolicySchema.default("optional")
}).strict().refine((rule) => rule.tables || rule.rows || rule.columns, { message: "table rule requires a literal table, row, or column match" });

const NarrativeRuleSchema = z.object({
  ...RuleCommon,
  artifactKind: z.literal("text_block"),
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
}).strict();

export type ExtractionRule = z.infer<typeof ExtractionRuleSchema>;
export type ExtractionProfile = z.infer<typeof ExtractionProfileSchema>;

export async function readExtractionProfile(path: string): Promise<ExtractionProfile> {
  return ExtractionProfileSchema.parse(parseYaml(await readFile(path, "utf8")));
}
