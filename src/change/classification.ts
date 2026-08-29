import type { ChangeClassification } from "../domain/types.js";
import type { Materiality } from "./materiality.js";

export function classifyChange(input: {
  invalidationTriggered?: boolean;
  conflictingEvidence?: boolean;
  gapClosed?: boolean;
  priceMovement?: boolean;
  linkedToWatchpoint?: boolean;
  newClaim?: boolean;
  strengthensClaim?: boolean;
  weakensClaim?: boolean;
  missingCounterEvidence?: boolean;
  materiality?: Materiality;
}): ChangeClassification {
  if (input.conflictingEvidence) return "uncertain";
  if (input.invalidationTriggered) return "invalidate";
  if (input.gapClosed) return "gap_closed";
  if (input.priceMovement && !input.linkedToWatchpoint) return "no_material_impact";
  if (input.newClaim) return "new_claim";
  if (input.strengthensClaim) return "strengthen";
  if (input.weakensClaim) return "weaken";
  if (input.missingCounterEvidence) return "uncertain";
  return "uncertain";
}
