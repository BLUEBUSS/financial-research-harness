import { describe, expect, it } from "vitest";
import { isCliEntry } from "./cli.js";

describe("CLI entry detection", () => {
  it("recognizes a Windows file URL as the current CLI module", () => {
    expect(isCliEntry("C:\\work\\src\\cli.ts", "file:///C:/work/src/cli.ts")).toBe(true);
  });
});
