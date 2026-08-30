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
  const matchedEvidenceLinkIds = new Set<string>();
  const relationshipIssues: string[] = [];

  for (const evidence of input.evidenceLinks) {
    if (!evidence.factId || !factIds.has(evidence.factId) || !sourceDocumentIds.has(evidence.sourceDocumentId)) continue;
    const fact = factsById.get(evidence.factId);
    const claim = claimsById.get(evidence.claimId);
    const document = documentsById.get(evidence.sourceDocumentId);
    if (!fact || !claim || !document || !claim.evidenceLinks.includes(evidence.id)) continue;
    if (["archived", "invalidated"].includes(claim.status)) continue;
    if (fact.sourceLocator !== evidence.sourceLocator) continue;
    candidateClaimIds.add(claim.id);
    matchedEvidenceLinkIds.add(evidence.id);
    matches.push({
      kind: "evidence_link",
      objectId: evidence.id,
      factIds: [fact.id],
      claimIds: [claim.id],
      reason: `EvidenceLink ${evidence.id} exactly links Fact ${fact.id} to Claim ${claim.id} at ${evidence.sourceLocator}.`
    });
  }

  const explicitRelationshipIds = new Set(input.relationshipIds ?? []);
  const resolvedRelationships = input.relationships.filter((relationship) => {
    const derived = relationship.evidenceLinks.some((id) => matchedEvidenceLinkIds.has(id));
    const explicit = explicitRelationshipIds.has(relationship.id);
    if (!derived && !explicit) return false;
    if (["primary_verified", "verified_external"].includes(relationship.status)) return true;
    relationshipIssues.push(
      relationship.status === "disputed"
        ? `disputed Relationship ${relationship.id} cannot form a deterministic match and requires conflict review.`
        : `signal Relationship ${relationship.id} is not sufficiently verified for a deterministic match.`
    );
    return false;
  });
  const relationshipIds = resolvedRelationships.map((relationship) => relationship.id);
  for (const relationship of resolvedRelationships) {
    const evidenceIds = relationship.evidenceLinks.filter((id) => matchedEvidenceLinkIds.has(id));
    const isExplicit = explicitRelationshipIds.has(relationship.id);
    const isDerived = evidenceIds.length > 0;
    const reason = isDerived && isExplicit
      ? `Relationship ${relationship.id} is derived from matched EvidenceLink(s) ${evidenceIds.join(", ")} and was also explicitly selected from verified project state.`
      : isDerived
        ? `Relationship ${relationship.id} is derived from matched EvidenceLink(s) ${evidenceIds.join(", ")}.`
        : `Relationship ${relationship.id} was explicitly selected from verified project state.`;
    matches.push({
      kind: "relationship",
      objectId: relationship.id,
      factIds: input.delta.factIds,
      relationshipIds: [relationship.id],
      reason
    });
  }
  const eventTypes = input.eventTypes ?? [];
  let materialityFloor: Materiality = "low";
  for (const watchpoint of input.watchpoints) {
    if (!watchpointMatches(watchpoint, input, relationshipIds, eventTypes)) continue;
    candidateWatchpointIds.add(watchpoint.id);
    const eligibleClaimIds = watchpoint.relatedClaimIds.filter((id) => {
      const claim = claimsById.get(id);
      return Boolean(claim && !["archived", "invalidated"].includes(claim.status));
    });
    for (const claimId of eligibleClaimIds) candidateClaimIds.add(claimId);
    if (watchpoint.kind === "invalidation") materialityFloor = "critical";
    matches.push({
      kind: "watchpoint",
      objectId: watchpoint.id,
      factIds: input.delta.factIds,
      claimIds: eligibleClaimIds.length > 0 ? eligibleClaimIds : undefined,
      watchpointIds: [watchpoint.id],
      reason: `Watchpoint ${watchpoint.id} matched entity, predicate, event, or relationship criteria.`,
      materialityFloor: watchpoint.kind === "invalidation" ? "critical" : undefined
    });
  }

  let classification: RuleMatcherResult["classification"];
  if (input.delta.conflictGroupIds.length > 0 || relationshipIssues.some((reason) => reason.startsWith("disputed"))) classification = "uncertain";
  else if ([...candidateWatchpointIds].some((id) => input.watchpoints.find((watchpoint) => watchpoint.id === id)?.kind === "data_gap")) classification = "gap_closed";

  const unresolvedReasons = [
    ...relationshipIssues,
    ...(matches.length === 0 ? ["no EvidenceLink, Watchpoint, or Relationship rule matched this delta"] : [])
  ];
  return {
    matches,
    candidateClaimIds: [...candidateClaimIds].sort(),
    candidateWatchpointIds: [...candidateWatchpointIds].sort(),
    materialityFloor,
    classification,
    unresolvedReasons
  };
}
