import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseManifest } from "./manifest.js";
import { initializeProject } from "./initialize.js";

const entity = {
  id: "entity_acme",
  type: "company" as const,
  name: "Acme Corporation",
  aliases: ["Acme"],
  identifiers: { registry: "example-acme" }
};

describe("company research project initialization", () => {
  it("creates the approved protocol layout and identifies the primary entity", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-project-"));

    try {
      const result = await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: entity,
        now: "2026-08-30T00:00:00Z"
      });
      const manifest = parseManifest(await readFile(result.manifestPath, "utf8"));

      for (const directory of [
        "sources",
        "extracted",
        "research",
        "changes",
        "proposals",
        "reports",
        "corrections",
        ".research"
      ]) {
        await expect(access(join(root, directory))).resolves.toBeUndefined();
      }

      expect(manifest.profile).toBe("company");
      expect(manifest.primaryEntityId).toBe("entity_acme");
      expect(result.createdPaths).toContain("research/claims");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not overwrite an existing manifest on repeat initialization", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-project-"));

    try {
      const first = await initializeProject({
        root,
        id: "project_acme",
        name: "Original Name",
        primaryEntity: entity,
        now: "2026-08-30T00:00:00Z"
      });
      const before = await readFile(first.manifestPath, "utf8");

      await initializeProject({
        root,
        id: "project_other",
        name: "Replacement Name",
        primaryEntity: entity,
        now: "2026-08-31T00:00:00Z"
      });

      await expect(readFile(first.manifestPath, "utf8")).resolves.toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects absolute and traversal paths in the manifest", () => {
    const base = {
      kind: "financial-research-project",
      version: 1,
      id: "project_acme",
      name: "Acme Research",
      profile: "company",
      language: "en-US",
      createdAt: "2026-08-30T00:00:00Z",
      updatedAt: "2026-08-30T00:00:00Z",
      status: "active",
      primaryEntityId: "entity_acme",
      entities: ["entity_acme"],
      sourcePolicy: {
        primaryPreferred: true,
        externalIndependentSourcesRequired: 2,
        preserveExternalVerificationLabel: true
      },
      automation: { scanMode: "manual", factWrites: "automatic", thesisWrites: "requireConfirmation" },
      context: { maxDocuments: 12, maxCharacters: 48000, defaultStatePaths: ["/outside"] }
    };

    expect(() => parseManifest(base)).toThrow();
    expect(() =>
      parseManifest({
        ...base,
        context: { ...base.context, defaultStatePaths: ["research/../outside"] }
      })
    ).toThrow();
  });

  it("generates instructions that protect sources and gate proposal writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-project-"));

    try {
      await initializeProject({
        root,
        id: "project_acme",
        name: "Acme Research",
        primaryEntity: entity,
        now: "2026-08-30T00:00:00Z"
      });
      const agents = await readFile(join(root, "AGENTS.md"), "utf8");

      expect(agents).toMatch(/sources[\\/] .*read-only|sources.*read-only/i);
      expect(agents).toMatch(/proposal.*confirm|confirm.*proposal/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
