import type { SourceDocument } from "../domain/types.js";
import { groupIndependentSources } from "./independence.js";

type StancedDocument = SourceDocument & { stance?: "supports" | "opposes" };

export interface SourcePolicyAssessment {
  classification: "primary" | "verified_external" | "external_signal" | "conflicted";
  independentSourceCount: number;
  label?: "external verification";
  explanation: string;
  sourceGroups: ReturnType<typeof groupIndependentSources>;
}

export function assessSourcePolicy(input: { documents: StancedDocument[] }): SourcePolicyAssessment {
  const documents = input.documents;
  const sourceGroups = groupIndependentSources(documents);
  const resolvedGroups = sourceGroups.filter((group) => group.lineageResolved);
  const independentSourceCount = documents.some((document) => document.sourceClass === "primary")
    ? sourceGroups.length
    : resolvedGroups.length;
  const hasSupport = documents.some((document) => document.stance === "supports");
  const hasOpposition = documents.some((document) => document.stance === "opposes");
  const highQuality = documents.some((document) => document.sourceClass === "primary") || resolvedGroups.length >= 2;

  if (hasSupport && hasOpposition && highQuality) {
    return {
      classification: "conflicted",
      independentSourceCount,
      sourceGroups,
      explanation: "High-quality sources contain conflicting stances; do not choose a direction automatically."
    };
  }

  if (documents.some((document) => document.sourceClass === "primary")) {
    return {
      classification: "primary",
      independentSourceCount,
      sourceGroups,
      explanation: "At least one source is an official primary document."
    };
  }

  if (resolvedGroups.length >= 2) {
    return {
      classification: "verified_external",
      independentSourceCount: resolvedGroups.length,
      label: "external verification",
      sourceGroups,
      explanation: "Two or more independently resolved external source lineages support this evidence."
    };
  }

  return {
    classification: "external_signal",
    independentSourceCount: resolvedGroups.length,
    sourceGroups,
    explanation: sourceGroups.some((group) => group.key.startsWith("upstream:"))
      ? "Sources share one upstream lineage and do not count as independent verification."
      : "Source lineage is unresolved or insufficient for independent verification."
  };
}
