import { createHash } from "node:crypto";
import { canonicalJson } from "../change/assessment-hash.js";
import { FactCandidateSchema, ParsedArtifactSchema, type FactCandidate, type ParsedArtifact } from "../domain/schemas.js";
import type { ExtractionProfile, ExtractionRule } from "./extraction-profile.js";

const MAX_EXCERPT_CHARS = 600;

export interface GenerateCandidatesInput {
  artifacts: ParsedArtifact[];
  profile: ExtractionProfile;
  inputHash: string;
}

export interface GenerateCandidatesResult {
  candidates: FactCandidate[];
  diagnostics: string[];
  coverage: Record<string, unknown>;
}

function candidateId(seed: unknown): string {
  return `candidate_${createHash("sha256").update(canonicalJson(seed), "utf8").digest("hex").slice(0, 32)}`;
}

function periodText(artifact: Extract<ParsedArtifact, { kind: "xbrl_fact" }>): string {
  return artifact.period.kind === "instant" ? artifact.period.instant : `${artifact.period.start}/${artifact.period.end}`;
}

function includesLiteral(values: string[] | undefined, value: string): boolean {
  return values === undefined || values.includes(value);
}

function includesText(text: string, values: string[] | undefined): boolean {
  const lowered = text.toLocaleLowerCase();
  return values === undefined || values.some((value) => lowered.includes(value.toLocaleLowerCase()));
}

function candidateFrom(input: {
  artifact: ParsedArtifact;
  rule: ExtractionRule;
  profile: ExtractionProfile;
  inputHash: string;
  value: string;
  period?: string;
  excerpt?: string;
}): FactCandidate | undefined {
  const { artifact, rule } = input;
  const candidate = {
    kind: "fact_candidate" as const,
    id: candidateId({ profile: input.profile.id, profileVersion: input.profile.version, rule: rule.id, inputHash: input.inputHash, artifactId: artifact.id, value: input.value, period: input.period, locator: artifact.locator }),
    version: 1,
    candidateType: rule.artifactKind === "text_block" ? "narrative" as const : "structured" as const,
    riskTier: rule.riskTier,
    status: "pending_review" as const,
    ...(rule.entityIds?.[0] ? { subjectEntityId: rule.entityIds[0] } : {}),
    predicate: rule.predicate,
    value: input.value,
    ...(artifact.kind === "xbrl_fact" && artifact.unit ? { unit: artifact.unit } : {}),
    ...(input.period ? { period: input.period } : {}),
    ...(input.excerpt ? { excerpt: input.excerpt } : {}),
    sourceClass: artifact.sourceClass,
    sourceArtifactIds: [artifact.id],
    provenance: [{ artifactId: artifact.id, sourceDocumentId: artifact.sourceDocumentId, sourceHash: artifact.sourceHash, sourceClass: artifact.sourceClass, locator: artifact.locator, parserName: artifact.parserName, parserVersion: artifact.parserVersion }],
    ruleId: rule.id,
    inputHash: input.inputHash
  };
  const parsed = FactCandidateSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function xbrlCandidate(input: { artifact: Extract<ParsedArtifact, { kind: "xbrl_fact" }>; rule: Extract<ExtractionRule, { artifactKind: "xbrl_fact" }>; profile: ExtractionProfile; inputHash: string }, diagnostics: string[]): FactCandidate | undefined {
  const { artifact, rule, profile, inputHash } = input;
  if (!rule.concepts.includes(artifact.concept) && !(artifact.label && rule.labels?.includes(artifact.label))) return undefined;
  if (rule.expectedUnits && !rule.expectedUnits.includes(artifact.unit ?? "")) {
    diagnostics.push(`unit mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const period = periodText(artifact);
  if (rule.periodPolicy === "exact" && !rule.expectedPeriods?.includes(period)) {
    diagnostics.push(`period mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const candidate = candidateFrom({ artifact, rule, profile, inputHash, value: artifact.normalizedValue, period });
  if (!candidate) diagnostics.push(`candidate validation failed for ${artifact.id}`);
  return candidate;
}

function tableCandidate(input: { artifact: Extract<ParsedArtifact, { kind: "table_cell" }>; rule: Extract<ExtractionRule, { artifactKind: "table_cell" }>; profile: ExtractionProfile; inputHash: string }, diagnostics: string[]): FactCandidate | undefined {
  const { artifact, rule, profile, inputHash } = input;
  if (!includesLiteral(rule.tables, artifact.table) || !includesLiteral(rule.rows, artifact.rowLabel) || !includesLiteral(rule.columns, artifact.columnLabel)) return undefined;
  if (rule.periodPolicy === "required") {
    diagnostics.push(`period missing for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const candidate = candidateFrom({ artifact, rule, profile, inputHash, value: artifact.normalizedText });
  if (!candidate) diagnostics.push(`candidate validation failed for ${artifact.id}`);
  return candidate;
}

function narrativeCandidate(input: { artifact: Extract<ParsedArtifact, { kind: "text_block" }>; rule: Extract<ExtractionRule, { artifactKind: "text_block" }>; profile: ExtractionProfile; inputHash: string }): FactCandidate | undefined {
  const { artifact, rule, profile, inputHash } = input;
  if (!rule.sections.includes(artifact.locator.section) || !includesText(artifact.normalizedText, rule.keywords) || !includesText(artifact.normalizedText, rule.entityAliases)) return undefined;
  const maxChars = Math.min(rule.maxExcerptChars ?? profile.maxExcerptChars, MAX_EXCERPT_CHARS);
  const excerpt = artifact.normalizedText.slice(0, maxChars);
  return candidateFrom({ artifact, rule, profile, inputHash, value: excerpt, excerpt });
}

export function generateCandidates(input: GenerateCandidatesInput): GenerateCandidatesResult {
  const diagnostics: string[] = [];
  const candidates: FactCandidate[] = [];
  for (const rawArtifact of input.artifacts) {
    const artifact = ParsedArtifactSchema.parse(rawArtifact);
    for (const rule of input.profile.rules) {
      let candidate: FactCandidate | undefined;
      if (rule.artifactKind === "xbrl_fact" && artifact.kind === "xbrl_fact") candidate = xbrlCandidate({ artifact, rule, profile: input.profile, inputHash: input.inputHash }, diagnostics);
      if (rule.artifactKind === "table_cell" && artifact.kind === "table_cell") candidate = tableCandidate({ artifact, rule, profile: input.profile, inputHash: input.inputHash }, diagnostics);
      if (rule.artifactKind === "text_block" && artifact.kind === "text_block") candidate = narrativeCandidate({ artifact, rule, profile: input.profile, inputHash: input.inputHash });
      if (candidate) candidates.push(candidate);
    }
  }

  const groups = new Map<string, FactCandidate[]>();
  for (const candidate of candidates) {
    const key = `${candidate.ruleId}|${candidate.subjectEntityId ?? ""}|${candidate.predicate}|${candidate.period ?? ""}|${candidate.unit ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  for (const [key, group] of groups) {
    if (new Set(group.map((candidate) => candidate.value)).size <= 1) continue;
    const conflictGroupId = `conflict_${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 24)}`;
    for (const candidate of group) candidate.conflictGroupId = conflictGroupId;
    diagnostics.push(`conflicting candidate values in ${conflictGroupId}`);
  }
  return { candidates, diagnostics, coverage: { artifacts: input.artifacts.length, candidates: candidates.length, rules: input.profile.rules.length } };
}
