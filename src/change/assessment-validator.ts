import {
  ClaimSchema,
  EvidenceLinkSchema,
  ImpactAssessmentSchema,
  SafeIdentifierSchema,
  SourceDocumentSchema,
  ValidatedImpactSchema,
  type Claim,
  type EvidenceLink,
  type Fact,
  type ImpactAssessment,
  type PreparedDelta,
  type SourceDocument,
  type ValidatedImpact
} from "../domain/schemas.js";
import { hashImpactAssessment } from "./assessment-hash.js";

type Materiality = ValidatedImpact["finalMateriality"];

const materialityRank: Record<Materiality, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3
};

const directionalClassifications = new Set(["strengthen", "weaken", "invalidate"]);

export interface ImpactAssessmentValidationInput {
  assessment: unknown;
  delta: PreparedDelta;
  facts: Fact[];
  claims: Claim[];
  evidenceLinks: unknown[];
  documents: unknown[];
  materialityFloor: Materiality;
}

function result(input: {
  assessmentId: string;
  deltaId: string;
  materialityFloor: Materiality;
  finalMateriality: Materiality;
  validatorResults: ValidatedImpact["validatorResults"];
  rejectionReasons: string[];
}): ValidatedImpact {
  return ValidatedImpactSchema.parse({
    ...input,
    accepted: input.rejectionReasons.length === 0
  });
}

function safeAssessmentId(value: unknown): string {
  const parsed = SafeIdentifierSchema.safeParse(value);
  return parsed.success ? parsed.data : "invalid_assessment";
}

export function validateImpactAssessment(input: ImpactAssessmentValidationInput): ValidatedImpact {
  const raw = input.assessment as Record<string, unknown> | null;
  const assessmentResult = ImpactAssessmentSchema.safeParse(input.assessment);
  if (!assessmentResult.success) {
    return result({
      assessmentId: safeAssessmentId(raw?.id),
      deltaId: input.delta.id,
      materialityFloor: input.materialityFloor,
      finalMateriality: input.materialityFloor,
      validatorResults: [{ name: "assessment-schema", accepted: false, reason: "assessment schema or provenance is invalid" }],
      rejectionReasons: ["assessment schema or provenance is invalid"]
    });
  }

  const assessment: ImpactAssessment = assessmentResult.data;
  const validatorResults: ValidatedImpact["validatorResults"] = [];
  const rejectionReasons: string[] = [];
  const pass = (name: string, reason: string) => validatorResults.push({ name, accepted: true, reason });
  const fail = (name: string, reason: string) => {
    validatorResults.push({ name, accepted: false, reason });
    rejectionReasons.push(reason);
  };

  if (assessment.outputHash !== hashImpactAssessment(assessment)) {
    fail("output-hash", "assessment outputHash does not match the canonical structured assessment");
  } else {
    pass("output-hash", "assessment outputHash matches the canonical structured assessment");
  }

  if (assessment.deltaId !== input.delta.id) fail("delta-reference", "assessment references an unknown delta");
  else pass("delta-reference", "assessment delta is bounded to the prepared delta");

  if (assessment.deltaInputHash !== input.delta.inputHash) {
    fail("delta-input-hash", "assessment deltaInputHash does not match the current prepared delta input");
  } else {
    pass("delta-input-hash", "assessment is bound to the current prepared delta input");
  }

  const claimsById = new Map(input.claims.map((claim) => [claim.id, claim]));
  const allowedClaimIds = new Set([
    ...input.delta.candidateClaimIds,
    ...input.delta.deterministicMatches.flatMap((match) => match.claimIds ?? [])
  ]);
  for (const claimId of assessment.affectedClaimIds) {
    const claim = claimsById.get(claimId);
    if (!claim) fail("claim-reference", `assessment references unknown Claim ${claimId}`);
    else if (["archived", "invalidated"].includes(claim.status)) fail("claim-reference", `Claim ${claimId} is not eligible for impact assessment`);
    else if (!allowedClaimIds.has(claimId)) fail("claim-boundary", `Claim ${claimId} is outside the prepared delta boundary`);
  }
  if (assessment.affectedClaimIds.length === 0 || rejectionReasons.every((reason) => !reason.includes("Claim"))) {
    pass("claim-reference", "affected Claims are known and eligible within the project boundary");
  }

  const factsById = new Map(input.facts.map((fact) => [fact.id, fact]));
  const documentsById = new Map<string, SourceDocument>();
  for (const document of input.documents) {
    const parsed = SourceDocumentSchema.safeParse(document);
    if (parsed.success) documentsById.set(parsed.data.id, parsed.data);
  }
  const linksById = new Map<string, EvidenceLink>();
  for (const link of input.evidenceLinks) {
    const parsed = EvidenceLinkSchema.safeParse(link);
    if (parsed.success) linksById.set(parsed.data.id, parsed.data);
  }
  const preparedEvidenceIds = new Set(
    input.delta.deterministicMatches
      .filter((match) => match.kind === "evidence_link")
      .map((match) => match.objectId)
  );
  for (const evidenceId of assessment.evidenceLinkIds) {
    const link = linksById.get(evidenceId);
    if (!link) {
      fail("evidence-reference", `assessment references unknown EvidenceLink ${evidenceId}`);
      continue;
    }
    if (!input.delta.sourceDocumentIds.includes(link.sourceDocumentId) ||
      (link.factId !== undefined && !input.delta.factIds.includes(link.factId))) {
      fail("evidence-boundary", `EvidenceLink ${evidenceId} is outside the prepared delta boundary`);
    }
    if (preparedEvidenceIds.size > 0 && !preparedEvidenceIds.has(evidenceId)) {
      fail("evidence-boundary", `EvidenceLink ${evidenceId} was not in the prepared bounded evidence set`);
    }
    if (link.factId !== undefined && !factsById.has(link.factId)) fail("fact-reference", `EvidenceLink ${evidenceId} references unknown Fact ${link.factId}`);
    if (!documentsById.has(link.sourceDocumentId)) fail("source-reference", `EvidenceLink ${evidenceId} references unknown source document ${link.sourceDocumentId}`);
  }
  const malformedEvidence = input.evidenceLinks.some((link) => !EvidenceLinkSchema.safeParse(link).success);
  if (malformedEvidence) fail("citation-locator", "one or more bounded EvidenceLinks has an invalid or missing source locator");
  else if (assessment.evidenceLinkIds.length > 0) pass("citation-locator", "bounded EvidenceLinks have resolvable source locators");

  if (assessment.affectedClaimIds.length > 0) {
    for (const claimId of assessment.affectedClaimIds) {
      const claim = claimsById.get(claimId);
      const boundEvidence = assessment.evidenceLinkIds.some((evidenceId) => {
        const link = linksById.get(evidenceId);
        return Boolean(link && link.claimId === claimId && claim?.evidenceLinks.includes(evidenceId) &&
          input.delta.factIds.includes(link.factId ?? "") && input.delta.sourceDocumentIds.includes(link.sourceDocumentId));
      });
      if (!boundEvidence) fail("claim-citation-binding", `Claim ${claimId} has no bounded EvidenceLink belonging to that Claim`);
    }
    if (!rejectionReasons.some((reason) => reason.includes("no bounded EvidenceLink"))) {
      pass("claim-citation-binding", "each affected Claim has its own bounded EvidenceLink");
    }
  } else {
    pass("claim-citation-binding", "no existing Claim is affected; uncertain/new-claim path is explicit");
  }

  const finalMateriality = materialityRank[assessment.proposedMateriality] >= materialityRank[input.materialityFloor]
    ? assessment.proposedMateriality
    : input.materialityFloor;
  if (materialityRank[assessment.proposedMateriality] < materialityRank[input.materialityFloor]) {
    fail("materiality-floor", `assessment materiality ${assessment.proposedMateriality} lowers the deterministic floor ${input.materialityFloor}`);
  } else {
    pass("materiality-floor", `assessment respects the deterministic ${input.materialityFloor} floor`);
  }

  if (input.delta.conflictGroupIds.length > 0 && directionalClassifications.has(assessment.classification)) {
    fail("conflict-gate", "conflicted evidence cannot become a directional assessment");
  } else {
    pass("conflict-gate", "assessment does not bypass the conflict direction gate");
  }

  const hasExternalSignal = input.delta.sourceDocumentIds
    .map((id) => documentsById.get(id))
    .some((document) => document?.sourceClass === "external_signal");
  if (hasExternalSignal && directionalClassifications.has(assessment.classification)) {
    fail("external-signal-gate", "external signals that have not passed source policy cannot become directional conclusions");
  } else {
    pass("external-signal-gate", "assessment respects unresolved external signal limits");
  }

  const hasStaleEvidence = assessment.evidenceLinkIds.some((id) => linksById.get(id)?.freshness === "stale");
  if (hasStaleEvidence && directionalClassifications.has(assessment.classification)) {
    fail("stale-evidence-gate", "stale EvidenceLink cannot support a directional conclusion");
  } else {
    pass("stale-evidence-gate", "assessment does not use stale evidence directionally");
  }

  const mutationRequested = ["mutatesActiveClaim", "activeClaimMutation", "targetObjectType", "targetObjectId"]
    .some((key) => Object.prototype.hasOwnProperty.call(raw, key));
  if (mutationRequested) fail("claim-write-gate", "ImpactAssessment cannot directly request active Claim mutation");
  else pass("claim-write-gate", "assessment contains no direct active Claim mutation request");

  if (assessment.classification === "new_claim" && !assessment.newClaimCandidate) {
    fail("new-claim-gate", "new_claim assessment requires a bounded newClaimCandidate");
  } else {
    pass("new-claim-gate", "new Claim path is explicit or not requested");
  }

  return result({
    assessmentId: assessment.id,
    deltaId: assessment.deltaId,
    materialityFloor: input.materialityFloor,
    finalMateriality,
    validatorResults,
    rejectionReasons
  });
}
