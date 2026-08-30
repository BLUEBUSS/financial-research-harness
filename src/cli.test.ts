import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./cli.js";

async function run(args: string[]) {
  const output: string[] = [];
  const code = await runCli(args, { stdout: (value) => output.push(value) });
  return { code, output: output.join("") };
}

describe("local research CLI", () => {
  it("initializes a generic company project and reports status", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-"));
    try {
      const initialized = await run(["init", root, "--symbol", "ACME"]);
      const status = await run(["status", root]);

      expect(initialized.code).toBe(0);
      expect(JSON.parse(initialized.output)).toMatchObject({ profile: "company", symbol: "ACME" });
      expect(status.code).toBe(0);
      expect(JSON.parse(status.output)).toMatchObject({ profile: "company", status: "active" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("imports a source and rebuilds the index through thin commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-"));
    const inputPath = join(root, "source.txt");
    await writeFile(inputPath, "source content");
    try {
      await run(["init", root, "--symbol", "ACME"]);
      const imported = await run(["import", root, inputPath, "--class", "primary"]);
      const rebuilt = await run(["index", "rebuild", root]);

      expect(imported.code).toBe(0);
      expect(JSON.parse(imported.output).sourceClass).toBe("primary");
      expect(rebuilt.code).toBe(0);
      expect(JSON.parse(rebuilt.output).counts.documents).toBe(1);
      await expect(access(join(root, ".research", "index.sqlite"))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("downloads a source pack window through the research CLI", async () => {
    const root = await mkdtemp(join(tmpdir(), "research-cli-source-pack-"));
    const packPath = join(root, "source-pack.yaml");
    const output: string[] = [];
    const fetcher = async (url: RequestInfo | URL) => new Response(`content for ${url}`, {
      status: 200,
      headers: { "content-type": "text/html" }
    });
    try {
      await writeFile(packPath, [
        "kind: financial-research-source-pack",
        "version: 1",
        "id: pack_example",
        "name: Example source pack",
        "profile: company",
        "sources:",
        "  - id: baseline_filing",
        "    title: Baseline filing",
        "    publisher: Example Company",
        "    sourceClass: primary",
        "    sourceUrl: https://example.com/baseline.html",
        "    format: html",
        "    window: baseline",
        "  - id: update_filing",
        "    title: Update filing",
        "    publisher: Example Company",
        "    sourceClass: primary",
        "    sourceUrl: https://example.com/update.html",
        "    format: html",
        "    window: update",
        ""
      ].join("\n"), "utf8");
      const code = await runCli(["source-pack", "download", root, packPath, "--window", "baseline"], {
        stdout: (value) => output.push(value),
        fetcher
      });
      expect(code).toBe(0);
      const results = JSON.parse(output.join("")) as Array<{ sourceId: string; originalPath: string }>;
      expect(results.map((entry) => entry.sourceId)).toEqual(["baseline_filing"]);
      expect(output.join("")).not.toContain("content for https://example.com/baseline.html");
      await expect(access(join(root, results[0]!.originalPath))).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
