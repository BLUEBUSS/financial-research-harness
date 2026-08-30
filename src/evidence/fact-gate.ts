import { CanonicalDecimalStringSchema, FactSchema } from "../domain/schemas.js";
import type { SourceDocument } from "../domain/types.js";

export interface FactGateResult {
  accepted: boolean;
  errors: string[];
  warnings: string[];
}

function issueMessages(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string[] {
  return error.issues.map((issue) => {
    const path = (issue.path.join(".") || "fact").replace(/([a-z])([A-Z])/g, "$1 $2");
    return `${path}: ${issue.message}`;
  });
}

export function validateFact(input: {
  fact: unknown;
  sourceDocument?: SourceDocument;
  expectedSubjectEntityId?: string;
  presentedAsCurrent?: boolean;
  currentAsOf?: string;
}): FactGateResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const parsed = FactSchema.safeParse(input.fact);

  if (!parsed.success) {
    return { accepted: false, errors: issueMessages(parsed.error), warnings };
  }

  const fact = parsed.data;
  if (!input.sourceDocument) {
    errors.push("source document is missing");
  } else {
    if (fact.sourceDocumentId !== input.sourceDocument.id) errors.push("source document does not match fact");
    if (input.sourceDocument.sourceClass === "external_signal") {
      errors.push("external signal cannot be represented as a verified fact");
    }
  }

  if (input.expectedSubjectEntityId && fact.subjectEntityId !== input.expectedSubjectEntityId) {
    errors.push("fact subject identity does not match the requested entity");
  }

  const isCanonicalDecimal = typeof fact.value === "number" || CanonicalDecimalStringSchema.safeParse(fact.value).success;
  if (isCanonicalDecimal && (!fact.period || !fact.unit)) {
    errors.push("numerical fact requires an unambiguous period and unit");
  }

  if (input.presentedAsCurrent && input.currentAsOf && fact.asOf && fact.asOf < input.currentAsOf) {
    errors.push("stale fact cannot be presented as current");
  }

  return { accepted: errors.length === 0, errors, warnings };
}
