import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("company research project skill", () => {
  it("defines the generic trusted research workflow", async () => {
    const skill = await readFile("skills/company-research-project/SKILL.md", "utf8");

    for (const requirement of [
      "research_project_status",
      "bounded context",
      "facts",
      "external signals",
      "agent inference",
      "user judgment",
      "claim-level citations",
      "UpdateProposal",
      "sources/",
      "K-line",
      "research_change_prepare",
      "research_change_commit",
      "prepare before assessment",
      "fixture answer fields"
    ]) {
      expect(skill).toContain(requirement);
    }
    expect(skill).not.toMatch(/NVDA|NVIDIA|NASDAQ/i);
  });

  it("keeps generated project instructions generic and secret-safe", async () => {
    const agents = await readFile("templates/project/AGENTS.md", "utf8");

    expect(agents).toMatch(/company-research-project/i);
    expect(agents).toContain("research_project_status");
    expect(agents).toContain("research_context_get");
    expect(agents).not.toMatch(/C:\\Users|\.env|secret|token/i);
    expect(agents).not.toMatch(/NVDA|NVIDIA|NASDAQ/i);
  });
});
