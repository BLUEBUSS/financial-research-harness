import { describe, expect, it } from "vitest";
import { actionStatus, candidateTransition } from "./review.js";

describe("candidate review transitions", () => {
  it("allows only pending/deferred review transitions", () => {
    expect(candidateTransition("pending_review", "accepted")).toBe(true);
    expect(candidateTransition("pending_review", "deferred")).toBe(true);
    expect(candidateTransition("deferred", "modified")).toBe(true);
    expect(candidateTransition("accepted", "rejected")).toBe(false);
    expect(candidateTransition("modified", "accepted")).toBe(false);
    expect(candidateTransition("rejected", "accepted")).toBe(false);
  });

  it("rejects unknown review actions instead of defaulting to deferred", () => {
    expect(() => actionStatus("archive" as never)).toThrow(/invalid|enum|action/i);
  });
});
