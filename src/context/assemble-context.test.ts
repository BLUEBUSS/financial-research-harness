import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaimSchema, ResearchChangeSchema, WatchpointSchema } from "../domain/schemas.js";
import { initializeProject } from "../project/initialize.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { assembleContext } from "./assemble-context.js";

describe("bounded research context", () => {
  it("selects relevant state with reasons and never recursively loads raw sources", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-context-"));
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
          identifiers: { registry: "example-acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await writeFile(join(root, "research", "coverage.md"), "Coverage through 2026-Q2.");
      await writeFile(join(root, "research", "open-questions.md"), "What will demand do next?");
      await mkdir(join(root, "sources", "official"), { recursive: true });
      await writeFile(join(root, "sources", "official", "raw.txt"), "DO NOT LOAD THIS RAW SOURCE");

      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
        {
          id: "claim_demand",
          title: "Demand remains durable",
          statement: "Demand growth remains durable.",
          status: "active",
          evidenceStrength: "moderate",
          evidenceLinks: ["evidence_demand"],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "Evidence pointer: evidence_demand"
      );
      await new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema }).write(
        {
          id: "claim_competition",
          title: "Competition is manageable",
          statement: "Competition remains manageable.",
          status: "active",
          evidenceStrength: "moderate",
          evidenceLinks: [],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "Irrelevant claim body"
      );
      await new MarkdownObjectStore({ root, directory: "research/watchpoints", schema: WatchpointSchema }).write(
        {
          id: "watchpoint_demand",
          title: "Demand slowdown",
          description: "Watch for demand slowdown.",
          relatedClaimIds: ["claim_demand"],
          status: "active"
        },
        "Watchpoint details"
      );
      await new MarkdownObjectStore({ root, directory: "changes/inbox", schema: ResearchChangeSchema }).write(
        {
          id: "change_demand",
          baselineId: "baseline_1",
          eventIds: ["event_demand"],
          affectedClaimIds: ["claim_demand"],
          classification: "strengthen",
          materiality: "high",
          materialityReasons: ["guidance changed"],
          evidenceLinks: ["evidence_demand"],
          status: "inbox"
        },
        "Demand changed"
      );

      const result = await assembleContext({
        projectRoot: root,
        question: "Is demand growth durable?",
        maxCharacters: 900
      });

      expect(result.content).toContain("project_acme");
      expect(result.content).toContain("Coverage through 2026-Q2.");
      expect(result.content).toContain("claim_demand");
      expect(result.content).toContain("change_demand");
      expect(result.content).not.toContain("claim_competition");
      expect(result.content).not.toContain("DO NOT LOAD THIS RAW SOURCE");
      expect(result.content).not.toContain("Watchpoint details");
      expect(result.characters).toBeLessThanOrEqual(900);
      expect(result.selected.some((item) => item.pointer.includes("claim_demand"))).toBe(true);
      expect(result.excluded.some((item) => item.reason.match(/raw source|not relevant/i))).toBe(true);
      expect(result.content).toContain("evidence_demand");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports excluded items when the context budget cannot include them", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-context-"));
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
          identifiers: { registry: "example-acme" }
        },
        now: "2026-08-30T00:00:00Z"
      });
      await writeFile(join(root, "research", "coverage.md"), "A".repeat(500));

      const result = await assembleContext({ projectRoot: root, question: "unknown", maxCharacters: 120 });
      expect(result.characters).toBeLessThanOrEqual(120);
      expect(result.excluded.length).toBeGreaterThan(0);
      expect(result.selected.every((item) => item.reason.length > 0)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recalls a Chinese claim for a Chinese research question with match reasons", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-context-cjk-"));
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
      const claims = new MarkdownObjectStore({ root, directory: "research/claims", schema: ClaimSchema });
      await claims.write(
        {
          id: "claim_data_center",
          title: "数据中心需求增长",
          statement: "数据中心需求仍在增长阶段。",
          status: "active",
          evidenceStrength: "moderate",
          evidenceLinks: ["evidence_cjk"],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "证据指针 evidence_cjk"
      );
      await claims.write(
        {
          id: "claim_competition",
          title: "竞争格局稳定",
          statement: "竞争格局保持稳定。",
          status: "active",
          evidenceStrength: "moderate",
          evidenceLinks: [],
          risks: [],
          catalysts: [],
          invalidationConditions: [],
          openQuestions: [],
          version: 1,
          updatedAt: "2026-08-30T00:00:00Z"
        },
        "无关内容"
      );

      const result = await assembleContext({
        projectRoot: root,
        question: "数据中心需求是否仍在增长？",
        maxCharacters: 1200
      });

      expect(result.content).toContain("claim_data_center");
      expect(result.content).not.toContain("claim_competition");
      expect(result.selected.find((item) => item.pointer.includes("claim_data_center"))?.reason).toMatch(/数据|中心|需求|增长/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
