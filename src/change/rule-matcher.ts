import type {
  Claim,
  EvidenceLink,
  Fact,
  PreparedDelta,
  Relationship,
  ResearchEvent,
  SourceDocument,
  Watchpoint
} from "../domain/types.js";

type DeterministicMatch = PreparedDelta["deterministicMatches"][number];
type Materiality = "low" | "medium" | "high" | "critical";

export interface RuleMatcherInput {
  delta: PreparedDelta;
  facts: Fact[];
  claims: Claim[];
  evidenceLinks: EvidenceLink[];
  relationships: Relationship[];
  relationshipIds?: string[];
  eventTypes?: ResearchEvent["type"][];
  watchpoints: Watchpoint[];
  documents: SourceDocument[];
}

export interface RuleMatcherResult {
  matches: DeterministicMatch[];
  candidateClaimIds: string[];
  candidateWatchpointIds: string[];
  materialityFloor: Materiality;
  classification?: "uncertain" | "gap_closed";
  unresolvedReasons: string[];
}

function intersects(left: readonly string[] | undefined, right: readonly string[]): boolean {
  return Boolean(left && left.some((value) => right.includes(value)));
}

function watchpointMatches(
  watchpoint: Watchpoint,
  input: RuleMatcherInput,
  relationshipIds: string[],
  eventTypes: string[]
): boolean {
  if (!watchpoint.match || !["active", "triggered"].includes(watchpoint.status)) return false;
  const criteria = watchpoint.match;
  return (!criteria.entityIds || intersects(criteria.entityIds, input.delta.entityIds)) &&
    (!criteria.predicates || intersects(criteria.predicates, input.delta.predicates)) &&
    (!criteria.eventTypes || intersects(criteria.eventTypes, eventTypes)) &&
    (!criteria.relationshipIds || intersects(criteria.relationshipIds, relationshipIds));
}

export function matchPreparedDelta(input: RuleMatcherInput): RuleMatcherResult {
  const matches: DeterministicMatch[] = [];
  const candidateClaimIds = new Set<string>();
  const candidateWatchpointIds = new Set<string>();
  const factIds = new Set(input.delta.factIds);
  const sourceDocumentIds = new Set(input.delta.sourceDocumentIds);
  const factsById = new Map(input.facts.map((fact) => [fact.id, fact]));
  const claimsById = new Map(input.claims.map((claim) => [claim.id, claim]));
  const documentsById = new Map(input.documents.map((document) => [document.id, document]));

  for (const evidence of input.evidenceLinks) {
    if (!evidence.factId || !factIds.has(evidence.factId) || !sourceDocumentIds.has(evidence.sourceDocumentId)) continue;
    const fact = factsById.get(evidence.factId);
    const claim = claimsById.get(evidence.claimId);
    const document = documentsById.get(evidence.sourceDocumentId);
    if (!fact || !claim || !document || !claim.evidenceLinks.includes(evidence.id)) continue;
    if (fact.sourceLocator !== evidence.sourceLocator) continue;
    candidateClaimIds.add(claim.id);
    matches.push({
      kind: "evidence_link",
      objectId: evidence.id,
      factIds: [fact.id],
      claimIds: [claim.id],
      reason: `EvidenceLink ${evidence.id} exactly links Fact ${fact.id} to Claim ${claim.id} at ${evidence.sourceLocator}.`
    });
  }

  const relationshipIds = input.relationshipIds ?? input.relationships
    .filter((relationship) => relationship.evidenceLinks.some((id) => input.delta.deterministicMatches.some((match) => match.objectId === id)))
    .map((relationship) => relationship.id);
  const eventTypes = input.eventTypes ?? [];
  let materialityFloor: Materiality = "low";
  for (const watchpoint of input.watchpoints) {
    if (!watchpointMatches(watchpoint, input, relationshipIds, eventTypes)) continue;
    candidateWatchpointIds.add(watchpoint.id);
    if (watchpoint.kind === "invalidation") materialityFloor = "critical";
    matches.push({
      kind: "watchpoint",
      objectId: watchpoint.id,
      factIds: input.delta.factIds,
      claimIds: watchpoint.relatedClaimIds.length > 0 ? watchpoint.relatedClaimIds : undefined,
      watchpointIds: [watchpoint.id],
      reason: `Watchpoint ${watchpoint.id} matched entity, predicate, event, or relationship criteria.`,
      materialityFloor: watchpoint.kind === "invalidation" ? "critical" : undefined
    });
  }

  let classification: RuleMatcherResult["classification"];
  if (input.delta.conflictGroupIds.length > 0) classification = "uncertain";
  else if ([...candidateWatchpointIds].some((id) => input.watchpoints.find((watchpoint) => watchpoint.id === id)?.kind === "data_gap")) classification = "gap_closed";

  const unresolvedReasons = matches.length === 0
    ? ["no EvidenceLink, Watchpoint, or Relationship rule matched this delta"]
    : [];
  return {
    matches,
    candidateClaimIds: [...candidateClaimIds].sort(),
    candidateWatchpointIds: [...candidateWatchpointIds].sort(),
    materialityFloor,
    classification,
    unresolvedReasons
  };
}
