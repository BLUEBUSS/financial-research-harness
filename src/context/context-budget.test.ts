import { describe, expect, it } from "vitest";
import { fitContextBudget } from "./context-budget.js";

describe("context budget", () => {
  it("keeps selected text within the character budget and explains exclusions", () => {
    const result = fitContextBudget(
      [
        { pointer: "manifest", text: "manifest", reason: "required" },
        { pointer: "claim_1", text: "x".repeat(100), reason: "matches question" }
      ],
      20
    );

    expect(result.characters).toBeLessThanOrEqual(20);
    expect(result.excluded.some((item) => item.pointer === "claim_1")).toBe(true);
  });
});
