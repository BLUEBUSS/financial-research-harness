export type Materiality = "low" | "medium" | "high" | "critical";

export interface MaterialityInput {
  invalidationTriggered?: boolean;
  changesGuidance?: boolean;
  affectsActiveClaim?: boolean;
  affectsHighConvictionClaim?: boolean;
  affectsKeyRelationship?: boolean;
  triggersWatchpoint?: boolean;
  closesKeyGap?: boolean;
  priceMovement?: boolean;
  missingCounterEvidence?: boolean;
}

export interface MaterialityResult {
  materiality: Materiality;
  reasons: string[];
}

export function deriveMateriality(input: MaterialityInput): MaterialityResult {
  if (input.invalidationTriggered) {
    return { materiality: "critical", reasons: ["explicit invalidation condition was triggered"] };
  }

  if (input.changesGuidance && input.affectsActiveClaim) {
    return { materiality: "high", reasons: ["company guidance changed for an active claim"] };
  }

  if (input.affectsHighConvictionClaim || input.affectsKeyRelationship) {
    return { materiality: "high", reasons: ["high-conviction claim or key relationship is affected"] };
  }

  if (input.triggersWatchpoint || input.closesKeyGap) {
    return {
      materiality: "medium",
      reasons: [input.triggersWatchpoint ? "an active watchpoint was triggered" : "a key research gap was closed"]
    };
  }

  if (input.priceMovement) {
    return { materiality: "low", reasons: ["price movement is not linked to a research watchpoint"] };
  }

  if (input.missingCounterEvidence) {
    return { materiality: "low", reasons: ["missing counter-evidence recommends challenge research but is not invalidation"] };
  }

  return { materiality: "low", reasons: ["no hard materiality trigger was detected"] };
}
