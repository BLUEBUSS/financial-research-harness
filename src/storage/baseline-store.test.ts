import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BaselineSchema } from "../domain/schemas.js";
import { BaselineStore } from "./baseline-store.js";
import { initializeProject } from "../project/initialize.js";

const baseline = (id: string, claimVersion: number) => ({
  id,
  projectId: "project_acme",
  acceptedAt: "2026-08-30T00:00:00Z",
  claimVersions: { claim_acme_demand: claimVersion },
  factIds: ["fact_revenue"],
  relationshipIds: [],
  watchpointIds: []
});

describe("baseline store", () => {
  it("records exact accepted versions without mutating an earlier baseline", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-baseline-"));

    try {
      const store = new BaselineStore({ root, schema: BaselineSchema });
      await store.write(baseline("baseline_1", 2), "# Baseline 1\n\nAccepted state.\n");
      const firstBefore = await store.read("baseline_1");

      await store.write(baseline("baseline_2", 3), "# Baseline 2\n\nUpdated accepted state.\n");
      const firstAfter = await store.read("baseline_1");
      const second = await store.read("baseline_2");

      expect(firstAfter.object).toEqual(firstBefore.object);
      expect(firstAfter.object.claimVersions).toEqual({ claim_acme_demand: 2 });
      expect(second.object.claimVersions).toEqual({ claim_acme_demand: 3 });
      expect(firstAfter.summary).toContain("Accepted state.");
      expect(await readFile(join(root, ".research", "baselines", "baseline_1.json"), "utf8")).toContain(
        '"claim_acme_demand": 2'
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an accepted baseline from another project", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-baseline-consistency-"));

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
      await expect(
        new BaselineStore({ root }).writeAccepted(
          {
            id: "baseline_other",
            projectId: "project_other",
            acceptedAt: "2026-08-30T00:00:00Z",
            claimVersions: {},
            factIds: [],
            relationshipIds: [],
            watchpointIds: []
          },
          "# Invalid baseline\n"
        )
      ).rejects.toThrow(/project/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
