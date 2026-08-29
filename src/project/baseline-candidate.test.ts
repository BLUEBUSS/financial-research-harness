import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaimSchema } from "../domain/schemas.js";
import { initializeProject } from "./initialize.js";
import { buildBaselineCandidate } from "./baseline-candidate.js";
import { MarkdownObjectStore } from "../storage/object-store.js";

describe("baseline candidate builder", () => {
  it("builds a generic candidate without activating an accepted baseline", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-candidate-"));
    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: {
          id: "entity_acme",
          type: "company",
          name: "Acme Corporation",
          aliases: [],
          identifiers: { registry: "acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
        {
          id: "claim_acme",
          title: "Demand",
          statement: "Demand is durable.",
          status: "draft",
          evidenceStrength: "insufficient",
          evidenceLinks: [],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "# Candidate claim\n"
      );

      const candidate = await buildBaselineCandidate({
        projectRoot: root,
        candidateId: "candidate_acme",
        now: "2026-08-30T01:00:00Z"
      });

      expect(candidate.status).toBe("candidate");
      expect(candidate.claimVersions).toEqual({ claim_acme: 1 });
      await expect(access(join(root, candidate.candidatePath))).resolves.toBeUndefined();
      await expect(access(join(root, ".research", "baselines", "candidate_acme.json"))).rejects.toThrow();
      expect(JSON.parse(await readFile(join(root, candidate.candidatePath), "utf8")).claimVersions).toEqual({ claim_acme: 1 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
