import { describe, expect, it } from "vitest";
import { PROJECT_KIND } from "../src/index.js";

describe("package", () => {
  it("exports the protocol identity", () => {
    expect(PROJECT_KIND).toBe("financial-research-project");
  });
});
