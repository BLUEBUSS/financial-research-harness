import { readFile, rm } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { measureCitationCompleteness } from "./citation-completeness.js";
import { measureChangeAccuracy, summarizeFactExtractionErrors } from "./change-accuracy.js";
import { measureInboxFalsePositiveRate } from "./inbox-false-positives.js";
import { recordCorrection } from "../corrections/store.js";

describe("research eval metrics", () => {
  it("measures citation completeness only over evidence-required items", () => {
    const result = measureCitationCompleteness([
      { id: "claim_1", requiresCitation: true, citationsValid: true },
      { id: "claim_2", requiresCitation: true, citationsValid: false },
      { id: "note_1", requiresCitation: false, citationsValid: false }
    ]);

    expect(result).toEqual({ complete: 1, required: 2, rate: 0.5 });
  });

  it("measures change accuracy including affected claim identity", () => {
    const result = measureChangeAccuracy([
      {
        expected: { classification: "strengthen", affectedClaimIds: ["claim_1"] },
        actual: { classification: "strengthen", affectedClaimIds: ["claim_1"] }
      },
      {
        expected: { classification: "weaken", affectedClaimIds: ["claim_2"] },
        actual: { classification: "weaken", affectedClaimIds: ["claim_other"] }
      }
    ]);

    expect(result).toEqual({ correct: 1, total: 2, rate: 0.5 });
  });

  it("reports inbox false positives separately from entered inbox items", () => {
    const result = measureInboxFalsePositiveRate([
      { enteredInbox: true, materiallyRelated: true },
      { enteredInbox: true, materiallyRelated: false },
      { enteredInbox: false, materiallyRelated: true }
    ]);

    expect(result).toEqual({ falsePositives: 1, inboxItems: 2, rate: 0.5 });
  });

  it("reports critical fact extraction errors separately from aggregate metrics", () => {
    expect(
      summarizeFactExtractionErrors([
        { severity: "critical", message: "wrong value" },
        { severity: "minor", message: "formatting" },
        { severity: "critical", message: "wrong period" }
      ])
    ).toEqual({ critical: 2, total: 3 });
  });

  it("keeps critical fact extraction errors as a separate count", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-corrections-"));
    try {
      await recordCorrection({
        projectRoot: root,
        action: "reject",
        objectId: "change_1",
        originalOutput: "unsupported claim",
        errorType: "wrong_source_locator",
        rootCauseCandidate: "locator was inferred",
        rationale: "Rejected by user.",
        createdAt: "2026-08-30T00:00:00Z"
      });
      await recordCorrection({
        projectRoot: root,
        action: "modify",
        objectId: "claim_1",
        originalOutput: "overstated claim",
        userChange: "softened claim",
        errorType: "overclaim",
        rootCauseCandidate: "missing uncertainty label",
        rationale: "Modified by user.",
        createdAt: "2026-08-30T00:01:00Z"
      });

      const rules = parseYaml(await readFile(join(root, "corrections", "project-rules.yaml"), "utf8")) as {
        rules: unknown[];
      };
      const cases = (await readFile(join(root, "corrections", "eval-cases.jsonl"), "utf8"))
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line));

      expect(rules.rules).toHaveLength(2);
      expect(cases).toHaveLength(2);
      expect(cases.every((item) => item.scope === "project")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
