import { createHash } from "node:crypto";
import { canonicalJson } from "../change/assessment-hash.js";
import { FactCandidateSchema, ParsedArtifactSchema, type FactCandidate, type ParsedArtifact } from "../domain/schemas.js";
import { ExtractionProfileSchema, type ExtractionProfile, type ExtractionRule } from "./extraction-profile.js";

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
  profileHash: string;
  ruleHash: string;
  value: string;
  period?: string;
  excerpt?: string;
  matchedKeyword?: string;
  matchedOffset?: number;
}): FactCandidate | undefined {
  const { artifact, rule } = input;
  const candidate = {
    kind: "fact_candidate" as const,
    id: candidateId({ profile: input.profile, profileHash: input.profileHash, rule, ruleHash: input.ruleHash, inputHash: input.inputHash, artifactId: artifact.id, sourceDocumentId: artifact.sourceDocumentId, sourceHash: artifact.sourceHash, value: input.value, period: input.period, locator: artifact.locator }),
    version: 1,
    candidateType: rule.artifactKind === "text_block" || rule.artifactKind === "pdf_page_text" ? "narrative" as const : "structured" as const,
    riskTier: rule.riskTier,
    status: "pending_review" as const,
    ...(rule.entityIds?.[0] ? { subjectEntityId: rule.entityIds[0] } : {}),
    predicate: rule.predicate,
    value: input.value,
    ...((artifact.kind === "xbrl_fact" || artifact.kind === "table_cell") && artifact.unit ? { unit: artifact.unit } : {}),
    ...(input.period ? { period: input.period } : {}),
    ...(input.excerpt ? { excerpt: input.excerpt } : {}),
    ...(input.matchedKeyword ? { matchedKeyword: input.matchedKeyword } : {}),
    ...(input.matchedOffset !== undefined ? { matchedOffset: input.matchedOffset } : {}),
    sourceClass: artifact.sourceClass,
    sourceArtifactIds: [artifact.id],
    provenance: [{ artifactId: artifact.id, sourceDocumentId: artifact.sourceDocumentId, sourceHash: artifact.sourceHash, sourceClass: artifact.sourceClass, locator: artifact.locator, parserName: artifact.parserName, parserVersion: artifact.parserVersion }],
    ruleId: rule.id,
    inputHash: input.inputHash,
    profileId: input.profile.id,
    profileHash: input.profileHash,
    ruleHash: input.ruleHash
  };
  const parsed = FactCandidateSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function xbrlCandidate(input: { artifact: Extract<ParsedArtifact, { kind: "xbrl_fact" }>; rule: Extract<ExtractionRule, { artifactKind: "xbrl_fact" }>; profile: ExtractionProfile; inputHash: string }, diagnostics: string[]): FactCandidate | undefined {
  const { artifact, rule, profile, inputHash } = input;
  if (!rule.concepts.includes(artifact.concept) && !(artifact.label && rule.labels?.includes(artifact.label))) return undefined;
  if (rule.sourceDocumentIds && !rule.sourceDocumentIds.includes(artifact.sourceDocumentId)) {
    diagnostics.push(`source scope mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  if (!rule.allowedContextScopes.includes(artifact.contextScope)) {
    diagnostics.push(`context scope mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  if (rule.expectedUnits && !rule.expectedUnits.includes(artifact.unit ?? "")) {
    diagnostics.push(`unit mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const period = periodText(artifact);
  if (rule.periodPolicy === "exact" && !rule.expectedPeriods?.includes(period)) {
    diagnostics.push(`period mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const candidate = candidateFrom({ artifact, rule, profile, inputHash, profileHash: hashProfile(profile), ruleHash: hashRule(rule), value: artifact.normalizedValue, period });
  if (!candidate) diagnostics.push(`candidate validation failed for ${artifact.id}`);
  return candidate;
}

function tableCandidate(input: { artifact: Extract<ParsedArtifact, { kind: "table_cell" }>; rule: Extract<ExtractionRule, { artifactKind: "table_cell" }>; profile: ExtractionProfile; inputHash: string }, diagnostics: string[]): FactCandidate | undefined {
  const { artifact, rule, profile, inputHash } = input;
  if (!includesLiteral(rule.tables, artifact.table) || !includesLiteral(rule.rows, artifact.rowLabel) || !includesLiteral(rule.columns, artifact.columnLabel)) return undefined;
  if (rule.sourceDocumentIds && !rule.sourceDocumentIds.includes(artifact.sourceDocumentId)) {
    diagnostics.push(`source scope mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  if (rule.expectedUnits && !rule.expectedUnits.includes(artifact.unit ?? "")) {
    diagnostics.push(`unit mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const derivedPeriod = rule.periodSource?.kind === "row" ? artifact.rowLabel : rule.periodSource?.kind === "column" ? artifact.columnLabel : rule.periodSource?.value;
  if (artifact.period && derivedPeriod && artifact.period !== derivedPeriod) {
    diagnostics.push(`period mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const period = derivedPeriod ?? artifact.period;
  if (rule.periodPolicy === "required" && !period) {
    diagnostics.push(`period missing for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  if (rule.periodPolicy === "exact" && (!period || !rule.expectedPeriods?.includes(period))) {
    diagnostics.push(`period mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  const candidate = candidateFrom({ artifact, rule, profile, inputHash, profileHash: hashProfile(profile), ruleHash: hashRule(rule), value: artifact.normalizedText, period });
  if (!candidate) diagnostics.push(`candidate validation failed for ${artifact.id}`);
  return candidate;
}

function narrativeCandidate(input: { artifact: Extract<ParsedArtifact, { kind: "text_block" | "pdf_page_text" }>; rule: Extract<ExtractionRule, { artifactKind: "text_block" | "pdf_page_text" }>; profile: ExtractionProfile; inputHash: string }, diagnostics: string[]): FactCandidate | undefined {
  const { artifact, rule, profile, inputHash } = input;
  if (rule.sourceDocumentIds && !rule.sourceDocumentIds.includes(artifact.sourceDocumentId)) {
    diagnostics.push(`source scope mismatch for ${artifact.id} under ${rule.id}`);
    return undefined;
  }
  if ((artifact.kind === "text_block" && !rule.sections.includes(artifact.locator.section)) || !includesText(artifact.normalizedText, rule.entityAliases)) return undefined;
  const lowered = artifact.normalizedText.toLocaleLowerCase();
  const matchedKeyword = rule.keywords.find((keyword) => lowered.includes(keyword.toLocaleLowerCase()));
  if (!matchedKeyword) return undefined;
  const matchedOffset = lowered.indexOf(matchedKeyword.toLocaleLowerCase());
  const maxChars = Math.min(rule.maxExcerptChars ?? profile.maxExcerptChars, MAX_EXCERPT_CHARS);
  if (matchedKeyword.length > maxChars) return undefined;
  const preferredStart = matchedOffset - Math.floor((maxChars - matchedKeyword.length) / 2);
  const start = Math.max(0, Math.min(preferredStart, Math.max(0, artifact.normalizedText.length - maxChars)));
  const excerpt = artifact.normalizedText.slice(start, start + maxChars);
  return candidateFrom({ artifact, rule, profile, inputHash, profileHash: hashProfile(profile), ruleHash: hashRule(rule), value: excerpt, excerpt, matchedKeyword, matchedOffset });
}

function hashProfile(profile: ExtractionProfile): string {
  return createHash("sha256").update(canonicalJson(profile), "utf8").digest("hex");
}

function hashRule(rule: ExtractionRule): string {
  return createHash("sha256").update(canonicalJson(rule), "utf8").digest("hex");
}

function xbrlLocator(candidate: FactCandidate): Record<string, unknown> | undefined {
  const locator = candidate.provenance[0]?.locator;
  return locator && "concept" in locator && "contextId" in locator ? locator as Record<string, unknown> : undefined;
}

function xbrlEquivalentKey(candidate: FactCandidate): string {
  const provenance = candidate.provenance[0]!;
  const locator = xbrlLocator(candidate)!;
  return canonicalJson({
    profileId: candidate.profileId,
    profileHash: candidate.profileHash,
    ruleId: candidate.ruleId,
    ruleHash: candidate.ruleHash,
    sourceDocumentId: provenance.sourceDocumentId,
    sourceClass: provenance.sourceClass,
    subjectEntityId: candidate.subjectEntityId,
    predicate: candidate.predicate,
    concept: locator.concept,
    contextId: locator.contextId,
    contextScope: locator.contextScope,
    dimensions: locator.dimensions,
    value: candidate.value,
    unit: candidate.unit,
    period: candidate.period,
    parserName: provenance.parserName,
    parserVersion: provenance.parserVersion
  });
}

function candidateSortKey(candidate: FactCandidate): string {
  return xbrlLocator(candidate) ? xbrlEquivalentKey(candidate) : candidate.id;
}

function provenanceOccurrence(candidate: FactCandidate): number {
  const occurrence = xbrlLocator(candidate)?.occurrence;
  return typeof occurrence === "number" ? occurrence : Number.MAX_SAFE_INTEGER;
}

export function generateCandidates(input: GenerateCandidatesInput): GenerateCandidatesResult {
  const profile = ExtractionProfileSchema.parse(input.profile);
  const diagnostics: string[] = [];
  const candidates: FactCandidate[] = [];
  for (const rawArtifact of input.artifacts) {
    const artifact = ParsedArtifactSchema.parse(rawArtifact);
    for (const rule of profile.rules) {
      let candidate: FactCandidate | undefined;
      if (rule.artifactKind === "xbrl_fact" && artifact.kind === "xbrl_fact") candidate = xbrlCandidate({ artifact, rule, profile, inputHash: input.inputHash }, diagnostics);
      if (rule.artifactKind === "table_cell" && artifact.kind === "table_cell") candidate = tableCandidate({ artifact, rule, profile, inputHash: input.inputHash }, diagnostics);
      if (rule.artifactKind === "text_block" && artifact.kind === "text_block") candidate = narrativeCandidate({ artifact, rule, profile, inputHash: input.inputHash }, diagnostics);
      if (rule.artifactKind === "pdf_page_text" && artifact.kind === "pdf_page_text") candidate = narrativeCandidate({ artifact, rule, profile, inputHash: input.inputHash }, diagnostics);
      if (candidate) candidates.push(candidate);
    }
  }

  const rawCandidateCount = candidates.length;
  const equivalentGroups = new Map<string, FactCandidate[]>();
  const nonXbrlCandidates: FactCandidate[] = [];
  for (const candidate of candidates) {
    const key = xbrlLocator(candidate);
    if (!key) nonXbrlCandidates.push(candidate);
    else equivalentGroups.set(xbrlEquivalentKey(candidate), [...(equivalentGroups.get(xbrlEquivalentKey(candidate)) ?? []), candidate]);
  }
  const deduplicated: FactCandidate[] = [...nonXbrlCandidates];
  let equivalentDuplicatesCollapsed = 0;
  for (const [key, group] of [...equivalentGroups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const sorted = group.slice().sort((left, right) => provenanceOccurrence(left) - provenanceOccurrence(right) || left.sourceArtifactIds[0]!.localeCompare(right.sourceArtifactIds[0]!) || left.id.localeCompare(right.id));
    const retained = sorted[0]!;
    deduplicated.push(retained);
    if (sorted.length > 1) {
      const collapsed = sorted.length - 1;
      equivalentDuplicatesCollapsed += collapsed;
      diagnostics.push(`xbrl_equivalent_duplicate_collapsed code=xbrl_equivalent_duplicate_collapsed count=${collapsed} retainedCandidate=${retained.id} retainedArtifact=${retained.sourceArtifactIds[0]}`);
    }
  }
  deduplicated.sort((left, right) => candidateSortKey(left).localeCompare(candidateSortKey(right)));

  const groups = new Map<string, FactCandidate[]>();
  for (const candidate of deduplicated) {
    const locator = xbrlLocator(candidate);
    const key = canonicalJson({
      ruleId: candidate.ruleId,
      subjectEntityId: candidate.subjectEntityId,
      predicate: candidate.predicate,
      concept: locator?.concept,
      contextId: locator?.contextId,
      contextScope: locator?.contextScope,
      dimensions: locator?.dimensions,
      period: candidate.period,
      unit: candidate.unit
    });
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  for (const [key, group] of groups) {
    if (new Set(group.map((candidate) => candidate.value)).size <= 1) continue;
    const conflictGroupId = `conflict_${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 24)}`;
    for (const candidate of group) candidate.conflictGroupId = conflictGroupId;
    diagnostics.push(`conflicting candidate values in ${conflictGroupId}`);
  }
  return { candidates: deduplicated, diagnostics, coverage: { artifacts: input.artifacts.length, rawCandidateCount, equivalentDuplicatesCollapsed, finalCandidateCount: deduplicated.length, candidates: deduplicated.length, rules: profile.rules.length } };
}
