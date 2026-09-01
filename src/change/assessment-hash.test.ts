import { describe, expect, it } from "vitest";
import { canonicalJson } from "./assessment-hash.js";

describe("canonical JSON", () => {
  it("sorts keys by deterministic Unicode code-unit order", () => {
    const input = {
      "ı": 4,
      "i": 2,
      "İ": 3,
      "I": 1,
      nested: { z: 2, Z: 1 }
    };

    expect(canonicalJson(input)).toBe('{"I":1,"i":2,"nested":{"Z":1,"z":2},"İ":3,"ı":4}');
    expect(canonicalJson({ i: 2, I: 1, "ı": 4, "İ": 3, nested: { Z: 1, z: 2 } })).toBe(canonicalJson(input));
  });
});
