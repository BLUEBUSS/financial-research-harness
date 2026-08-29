import { describe, expect, it } from "vitest";
import { deriveMateriality } from "./materiality.js";

describe("change materiality", () => {
  it("makes an explicit invalidation trigger critical", () => {
    const result = deriveMateriality({ invalidationTriggered: true });

    expect(result.materiality).toBe("critical");
    expect(result.reasons.join(" ")).toMatch(/invalidation/i);
  });

  it("makes guidance changes affecting an active claim at least high", () => {
    expect(
      deriveMateriality({ changesGuidance: true, affectsActiveClaim: true }).materiality
    ).toBe("high");
  });

  it("does not treat unrelated price movement as material", () => {
    expect(deriveMateriality({ priceMovement: true }).materiality).toBe("low");
  });

  it("raises a linked watchpoint above an unrelated price movement", () => {
    expect(
      deriveMateriality({ priceMovement: true, triggersWatchpoint: true }).materiality
    ).toBe("medium");
  });

  it("does not make missing counter-evidence a hard invalidation", () => {
    const result = deriveMateriality({ missingCounterEvidence: true });

    expect(result.materiality).toBe("low");
    expect(result.reasons.join(" ")).toMatch(/counter-evidence|challenge/i);
  });
});
