import { describe, expect, it } from "vitest";
import { classifyChange } from "./classification.js";

describe("change classification", () => {
  it("classifies an explicit invalidation", () => {
    expect(classifyChange({ invalidationTriggered: true })).toBe("invalidate");
  });

  it("classifies an unrelated price movement as no material impact", () => {
    expect(classifyChange({ priceMovement: true, linkedToWatchpoint: false })).toBe("no_material_impact");
  });

  it("classifies a resolved key gap as gap closed", () => {
    expect(classifyChange({ gapClosed: true })).toBe("gap_closed");
  });

  it("keeps conflicted evidence uncertain", () => {
    expect(classifyChange({ conflictingEvidence: true, strengthensClaim: true })).toBe("uncertain");
  });

  it("does not invalidate a low-impact claim only because counter-evidence is absent", () => {
    expect(classifyChange({ missingCounterEvidence: true, materiality: "low" })).toBe("uncertain");
  });
});
