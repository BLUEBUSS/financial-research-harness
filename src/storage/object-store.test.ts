import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaimSchema } from "../domain/schemas.js";
import { MarkdownObjectStore } from "./object-store.js";

describe("markdown object store", () => {
  it("round-trips Claim frontmatter, evidence ids, and a readable body", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-storage-"));
    const claim = {
      id: "claim_acme_demand",
      title: "Demand remains durable",
      statement: "The company has durable demand.",
      status: "active" as const,
      evidenceStrength: "moderate" as const,
      userConviction: "medium" as const,
      evidenceLinks: ["evidence_1", "evidence_2"],
      risks: ["Demand may normalize."],
      catalysts: [],
      invalidationConditions: ["Orders decline for two periods."],
      openQuestions: [],
      version: 2,
      updatedAt: "2026-08-30T00:00:00Z"
    };

    try {
      const store = new MarkdownObjectStore({
        root,
        directory: "research/claims",
        schema: ClaimSchema
      });
      const objectPath = await store.write(claim, "## Statement\n\nA user-readable explanation.\n");
      const restored = await store.read("claim_acme_demand");

      expect(objectPath).toBe(join(root, "research", "claims", "claim_acme_demand.md"));
      expect(restored.object.evidenceLinks).toEqual(["evidence_1", "evidence_2"]);
      expect(restored.body).toContain("A user-readable explanation.");
      expect(await readFile(objectPath, "utf8")).toContain("evidenceLinks:");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("derives stable paths from safe object ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-storage-"));

    try {
      const store = new MarkdownObjectStore({
        root,
        directory: "research/claims",
        schema: ClaimSchema
      });

      expect(store.pathFor("claim_acme")).toBe(join(root, "research", "claims", "claim_acme.md"));
      expect(() => store.pathFor("../outside")).toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
