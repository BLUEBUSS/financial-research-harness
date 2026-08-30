import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SourcePackSchema, readSourcePack } from "./source-pack.js";

const validPack = {
  kind: "financial-research-source-pack",
  version: 1,
  id: "pack_example",
  name: "Example Company Historical Pack",
  profile: "company",
  sources: [
    {
      id: "source_baseline",
      title: "Example annual filing",
      publisher: "Example Company",
      sourceClass: "primary",
      sourceUrl: "https://example.com/annual.html",
      format: "html",
      window: "baseline",
      expectedPeriod: "FY2024",
      extractionProfile: "profiles/example.yaml"
    },
    {
      id: "source_update",
      title: "Example quarterly filing",
      publisher: "Example Company",
      sourceClass: "primary",
      sourceUrl: "https://example.com/quarter.pdf",
      format: "pdf",
      window: "update"
    }
  ]
};

describe("source pack contract", () => {
  it("reads a generic pack with baseline and update windows", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-pack-"));
    const path = join(root, "source-pack.yaml");
    try {
      await writeFile(path, "kind: financial-research-source-pack\nversion: 1\nid: pack_example\nname: Example Pack\nprofile: company\nsources:\n  - id: source_baseline\n    title: Example filing\n    publisher: Example Company\n    sourceClass: primary\n    sourceUrl: https://example.com/filing.html\n    format: html\n    window: baseline\n  - id: source_update\n    title: Example update\n    publisher: Example Company\n    sourceClass: primary\n    sourceUrl: https://example.com/update.pdf\n    format: pdf\n    window: update\n");

      const pack = await readSourcePack(path);

      expect(pack.profile).toBe("company");
      expect(pack.sources).toHaveLength(2);
      expect(pack.sources.find((source) => source.window === "baseline")?.format).toBe("html");
      expect(pack.sources.find((source) => source.window === "update")?.id).toBe("source_update");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts optional expected period, extraction profile, and SEC request policy", () => {
    const pack = SourcePackSchema.parse({
      ...validPack,
      sources: [{
        ...validPack.sources[0],
        sourceUrl: "https://www.sec.gov/Archives/example.htm",
        secRequestPolicy: { userAgentEnv: "FRH_SEC_USER_AGENT" }
      }, validPack.sources[1]]
    });

    expect(pack.sources[0]?.expectedPeriod).toBe("FY2024");
    expect(pack.sources[0]?.extractionProfile).toBe("profiles/example.yaml");
    expect(pack.sources[0]?.secRequestPolicy?.userAgentEnv).toBe("FRH_SEC_USER_AGENT");
  });

  it("rejects duplicate or unsafe ids, unsupported protocols, and an empty baseline", () => {
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [validPack.sources[0], { ...validPack.sources[1], id: validPack.sources[0].id }]
    })).toThrow();
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [{ ...validPack.sources[0], id: "../outside" }, validPack.sources[1]]
    })).toThrow();
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [{ ...validPack.sources[0], sourceUrl: "ftp://example.com/file" }, validPack.sources[1]]
    })).toThrow();
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [validPack.sources[1]]
    })).toThrow();
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [validPack.sources[0], { ...validPack.sources[1], id: "SOURCE_BASELINE" }]
    })).toThrow(/unique/i);
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [{ ...validPack.sources[0], id: "CON.txt" }, validPack.sources[1]]
    })).toThrow(/Windows|safe/i);
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [{ ...validPack.sources[0], id: "source_baseline." }, validPack.sources[1]]
    })).toThrow(/Windows|safe/i);
  });

  it("requires FRH_SEC_USER_AGENT policy metadata for SEC URLs", () => {
    expect(() => SourcePackSchema.parse({
      ...validPack,
      sources: [{
        ...validPack.sources[0],
        sourceUrl: "https://www.sec.gov/Archives/example.htm"
      }, validPack.sources[1]]
    })).toThrow(/SEC|User-Agent|policy/i);
  });

  it("reads the five-source NVDA reference pack without making it runtime-specific", async () => {
    const pack = await readSourcePack(resolve("fixtures/nvda/real/source-pack.yaml"));
    expect(pack.sources).toHaveLength(5);
    expect(pack.sources.every((source) => source.sourceUrl.startsWith("https://"))).toBe(true);
    expect(pack.sources.find((source) => source.id === "source_tsmc_q2_2024_transcript")).toMatchObject({ format: "pdf", documentKind: "transcript" });
  });
});
