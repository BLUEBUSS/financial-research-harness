import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaimSchema, EntitySchema, RelationshipSchema, WatchpointSchema } from "../domain/schemas.js";
import { readSourcePack } from "../ingestion/source-pack.js";
import { parseManifest } from "../project/manifest.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { bootstrapProject } from "./bootstrap.js";

const templateRoot = resolve("fixtures/nvda/real");

describe("generic dogfood bootstrap", () => {
  it("creates a user-selected project from templates without originals or lock state", async () => {
    const root = await mkdtemp(join(tmpdir(), "dogfood-bootstrap-"));
    try {
      const result = await bootstrapProject({ projectRoot: root, templateRoot, now: "2026-08-31T00:00:00Z" });
      const manifest = parseManifest(await readFile(join(root, "research-project.yaml"), "utf8"));
      const pack = await readSourcePack(join(root, "source-pack.yaml"));
      expect(result.createdPaths).toContain("source-pack.yaml");
      expect(manifest).toMatchObject({ id: "project_nvda", primaryEntityId: "entity_nvidia" });
      expect(manifest.entities).toEqual(["entity_nvidia", "entity_microsoft", "entity_tsmc"]);
      await expect((await import("node:fs/promises")).readdir(join(root, "research", "company"))).resolves.toHaveLength(3);
      expect(parseMarkdownObject(await readFile(join(root, "research", "company", "entity_nvidia.md"), "utf8"), EntitySchema).object).toMatchObject({ id: "entity_nvidia", name: "NVIDIA Corporation", type: "company" });
      expect(parseMarkdownObject(await readFile(join(root, "research", "company", "entity_microsoft.md"), "utf8"), EntitySchema).object).toMatchObject({ id: "entity_microsoft", name: "Microsoft Corporation", type: "company" });
      expect(parseMarkdownObject(await readFile(join(root, "research", "company", "entity_tsmc.md"), "utf8"), EntitySchema).object).toMatchObject({ id: "entity_tsmc", name: "Taiwan Semiconductor Manufacturing Company", type: "company" });
      expect(pack.sources.map((source) => source.id)).toEqual([
        "source_nvda_fy2024_10k", "source_nvda_fy2025_q1_10q", "source_nvda_fy2025_q2_10q", "source_microsoft_fy2024_annual", "source_tsmc_q2_2024_transcript"
      ]);
      expect(await readFile(join(root, "research", "claims", "claim_demand.md"), "utf8")).toContain("draft");
      expect(parseMarkdownObject(await readFile(join(root, "research", "claims", "claim_supply.md"), "utf8"), ClaimSchema).object.status).toBe("draft");
      expect((await import("node:fs/promises")).readdir(join(root, "research", "watchpoints"))).resolves.toHaveLength(4);
      expect((await import("node:fs/promises")).readdir(join(root, "research", "relationships"))).resolves.toHaveLength(3);
      expect(parseMarkdownObject(await readFile(join(root, "research", "watchpoints", "watchpoint_nvda_demand.md"), "utf8"), WatchpointSchema).object.status).toBe("active");
      expect(parseMarkdownObject(await readFile(join(root, "research", "relationships", "relationship_microsoft_nvidia.md"), "utf8"), RelationshipSchema).object.status).toBe("signal");
      await expect(access(join(root, "source-pack.lock.json"))).rejects.toThrow();
      await expect(access(join(root, "sources"))).resolves.toBeUndefined();
      await expect(access(join(root, "sources", "official"))).resolves.toBeUndefined();
      await expect(access(join(root, "sources", "originals"))).rejects.toThrow();
      await expect(access(join(root, "extracted"))).resolves.toBeUndefined();
      expect(manifest.acceptedBaselineId).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a non-empty non-matching directory and preserves matching user files on repeat", async () => {
    const blocked = await mkdtemp(join(tmpdir(), "dogfood-bootstrap-blocked-"));
    const matching = await mkdtemp(join(tmpdir(), "dogfood-bootstrap-matching-"));
    try {
      await writeFile(join(blocked, "user-file.txt"), "keep me");
      await expect(bootstrapProject({ projectRoot: blocked, templateRoot })).rejects.toThrow(/non-empty|matching|refus/i);
      await bootstrapProject({ projectRoot: matching, templateRoot });
      await writeFile(join(matching, "README.md"), "user marker\n");
      await writeFile(join(matching, "research", "company", "entity_nvidia.md"), "user entity marker\n");
      const repeated = await bootstrapProject({ projectRoot: matching, templateRoot });
      expect(repeated.createdPaths).toEqual([]);
      expect(await readFile(join(matching, "README.md"), "utf8")).toBe("user marker\n");
      expect(await readFile(join(matching, "research", "company", "entity_nvidia.md"), "utf8")).toBe("user entity marker\n");
    } finally {
      await rm(blocked, { recursive: true, force: true });
      await rm(matching, { recursive: true, force: true });
    }
  });

  it("safely migrates missing authoritative entities into an accepted matching project", async () => {
    const root = await mkdtemp(join(tmpdir(), "dogfood-bootstrap-migration-"));
    try {
      await bootstrapProject({ projectRoot: root, templateRoot });
      await rm(join(root, "research", "company"), { recursive: true, force: true });
      await mkdir(join(root, "research", "company"), { recursive: true });
      const manifestPath = join(root, "research-project.yaml");
      await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}acceptedBaselineId: candidate_project_nvda\n`, "utf8");
      await writeFile(join(root, "user-owned.txt"), "preserve me\n", "utf8");

      const migrated = await bootstrapProject({ projectRoot: root, templateRoot });

      expect(migrated.createdPaths.sort()).toEqual([
        "research/company/entity_microsoft.md",
        "research/company/entity_nvidia.md",
        "research/company/entity_tsmc.md"
      ]);
      expect(parseManifest(await readFile(manifestPath, "utf8")).acceptedBaselineId).toBe("candidate_project_nvda");
      expect(await readFile(join(root, "user-owned.txt"), "utf8")).toBe("preserve me\n");
      expect(await bootstrapProject({ projectRoot: root, templateRoot })).toMatchObject({ createdPaths: [] });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("performs zero writes when any template preflight fails", async () => {
    const cases = [
      async (copyRoot: string) => unlink(join(copyRoot, "README.md")),
      async (copyRoot: string) => writeFile(join(copyRoot, "research-project.yaml"), `${await readFile(join(copyRoot, "research-project.yaml"), "utf8")}acceptedBaselineId: forbidden_template_baseline\n`, "utf8")
    ];
    for (const mutate of cases) {
      const copyRoot = await mkdtemp(join(tmpdir(), "dogfood-bootstrap-invalid-template-"));
      const target = await mkdtemp(join(tmpdir(), "dogfood-bootstrap-zero-write-"));
      try {
        await cp(templateRoot, copyRoot, { recursive: true });
        await mutate(copyRoot);
        await expect(bootstrapProject({ projectRoot: target, templateRoot: copyRoot })).rejects.toThrow();
        expect(await readdir(target)).toEqual([]);
      } finally {
        await rm(copyRoot, { recursive: true, force: true });
        await rm(target, { recursive: true, force: true });
      }
    }
  });
});
