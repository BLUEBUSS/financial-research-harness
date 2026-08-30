import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { stringify } from "yaml";
import type { ZodType } from "zod";
import type { Baseline } from "../domain/types.js";
import { BaselineSchema } from "../domain/schemas.js";
import { assertSafeObjectId } from "./object-store.js";
import { parseManifest } from "../project/manifest.js";

export interface StoredBaseline {
  object: Baseline;
  summary: string;
}

async function atomicWrite(path: string, content: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, content, "utf8");
  try {
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export class BaselineStore {
  private readonly root: string;
  private readonly schema: ZodType<Baseline>;

  constructor(input: { root: string; schema?: ZodType<Baseline> } ) {
    this.root = input.root;
    this.schema = input.schema ?? BaselineSchema;
  }

  private jsonPath(id: string): string {
    return join(this.root, ".research", "baselines", `${assertSafeObjectId(id)}.json`);
  }

  private summaryPath(id: string): string {
    return join(this.root, "research", "baselines", `${assertSafeObjectId(id)}.md`);
  }

  async write(baseline: Baseline, summary: string): Promise<StoredBaseline> {
    const validated = this.schema.parse(baseline);
    const jsonPath = this.jsonPath(validated.id);
    const summaryPath = this.summaryPath(validated.id);
    await mkdir(dirname(jsonPath), { recursive: true });
    await mkdir(dirname(summaryPath), { recursive: true });
    await atomicWrite(jsonPath, `${JSON.stringify(validated, null, 2)}\n`);
    await atomicWrite(summaryPath, summary);
    return { object: validated, summary };
  }

  async writeAccepted(baseline: Baseline, summary: string): Promise<StoredBaseline> {
    const manifestPath = join(this.root, "research-project.yaml");
    const manifest = parseManifest(await readFile(manifestPath, "utf8"));
    const validated = this.schema.parse(baseline);
    if (validated.projectId !== manifest.id) {
      throw new Error(`baseline project ${validated.projectId} does not match manifest project ${manifest.id}`);
    }
    const stored = await this.write(validated, summary);
    const updatedManifest = {
      ...manifest,
      acceptedBaselineId: stored.object.id,
      updatedAt: stored.object.acceptedAt
    };
    await atomicWrite(manifestPath, stringify(updatedManifest));
    return stored;
  }

  async read(id: string): Promise<StoredBaseline> {
    const object = this.schema.parse(JSON.parse(await readFile(this.jsonPath(id), "utf8")));
    const summary = await readFile(this.summaryPath(id), "utf8");
    return { object, summary };
  }
}
