import { ClaimSchema, EvidenceLinkSchema } from "../domain/schemas.js";
import type { Claim, EvidenceLink, SourceDocument } from "../domain/types.js";

export interface CitationValidationResult {
  accepted: boolean;
  errors: string[];
  warnings: string[];
}

export function validateClaimCitations(input: {
  claim: Claim;
  evidenceLinks: EvidenceLink[];
  documents: SourceDocument[];
  availableLocators?: Record<string, string[]>;
}): CitationValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const claimResult = ClaimSchema.safeParse(input.claim);
  if (!claimResult.success) return { accepted: false, errors: ["claim is invalid"], warnings };

  const documentIds = new Set(input.documents.map((document) => document.id));
  const linksById = new Map<string, EvidenceLink>();
  for (const link of input.evidenceLinks) {
    const parsed = EvidenceLinkSchema.safeParse(link);
    if (!parsed.success) {
      errors.push("evidence link is invalid");
      continue;
    }
    linksById.set(parsed.data.id, parsed.data);
  }

  for (const evidenceId of claimResult.data.evidenceLinks) {
    const link = linksById.get(evidenceId);
    if (!link) {
      errors.push(`evidence link ${evidenceId} is missing`);
      continue;
    }
    if (link.claimId !== claimResult.data.id) errors.push(`evidence link ${link.id} points to another claim`);
    if (!documentIds.has(link.sourceDocumentId)) {
      errors.push(`source document ${link.sourceDocumentId} is unknown`);
      continue;
    }
    const locators = input.availableLocators?.[link.sourceDocumentId];
    if (locators && !locators.includes(link.sourceLocator)) {
      errors.push(`source locator ${link.sourceLocator} cannot be resolved`);
    }
    if (link.freshness === "stale") warnings.push(`evidence link ${link.id} is stale`);
  }

  return { accepted: errors.length === 0, errors, warnings };
}
