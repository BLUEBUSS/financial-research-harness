import { randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { JsonSafeValueSchema, ParsedArtifactSchema, SafeIdentifierSchema, type ParsedArtifact } from "../domain/schemas.js";
import { z } from "zod";

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/i);
const JsonSafeRecordSchema = z.record(z.string(), JsonSafeValueSchema);

export const ParsedArtifactManifestSchema = z.object({
  kind: z.literal("parsed-artifact-manifest"),
  version: z.literal(1),
  sourceDocumentId: SafeIdentifierSchema,
  parserName: z.string().min(1),
  parserVersion: SafeIdentifierSchema,
  inputHash: Sha256Schema,
  artifactCount: z.number().int().nonnegative(),
  warnings: z.array(z.string().min(1)),
  coverage: JsonSafeRecordSchema
}).strict();

export type ParsedArtifactManifest = z.infer<typeof ParsedArtifactManifestSchema>;

export interface WriteParsedArtifactsInput {
  projectRoot: string;
  sourceDocumentId: string;
  parserName: string;
  parserVersion: string;
  inputHash: string;
  artifacts: ParsedArtifact[];
  warnings: string[];
  coverage: Record<string, unknown>;
}

export interface ParsedArtifactStoreResult {
  artifactsPath: string;
  manifestPath: string;
  artifactCount: number;
}

function paths(input: Pick<WriteParsedArtifactsInput, "projectRoot" | "sourceDocumentId" | "parserVersion">) {
  SafeIdentifierSchema.parse(input.sourceDocumentId);
  SafeIdentifierSchema.parse(input.parserVersion);
  const relativeDirectory = `extracted/${input.sourceDocumentId}/${input.parserVersion}`;
  return {
    directory: join(input.projectRoot, ...relativeDirectory.split("/")),
    artifacts: join(input.projectRoot, ...relativeDirectory.split("/"), "artifacts.jsonl"),
    manifest: join(input.projectRoot, ...relativeDirectory.split("/"), "manifest.json"),
    mutex: join(input.projectRoot, ...relativeDirectory.split("/"), ".artifacts.mutex"),
    artifactsPath: `${relativeDirectory}/artifacts.jsonl`,
    manifestPath: `${relativeDirectory}/manifest.json`
  };
}

async function withArtifactLock<T>(mutexPath: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(dirname(mutexPath), { recursive: true });
  const deadline = Date.now() + 10_000;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  while (!handle) {
    try {
      handle = await open(mutexPath, "wx");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || Date.now() >= deadline) throw error;
      await delay(10);
    }
  }
  try {
    return await operation();
  } finally {
    await handle.close();
    await rm(mutexPath, { force: true });
  }
}

async function readManifest(path: string): Promise<ParsedArtifactManifest | undefined> {
  try {
    return ParsedArtifactManifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function readArtifactFile(path: string): Promise<{ exists: boolean; artifacts: ParsedArtifact[] }> {
  try {
    const text = await readFile(path, "utf8");
    return { exists: true, artifacts: text.trim() ? text.trim().split("\n").map((line) => ParsedArtifactSchema.parse(JSON.parse(line))) : [] };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { exists: false, artifacts: [] };
    throw error;
  }
}

function validateBatch(input: WriteParsedArtifactsInput): void {
  SafeIdentifierSchema.parse(input.sourceDocumentId);
  SafeIdentifierSchema.parse(input.parserVersion);
  Sha256Schema.parse(input.inputHash);
  JsonSafeRecordSchema.parse(input.coverage);
  const ids = new Set<string>();
  for (const artifact of input.artifacts) {
    const parsed = ParsedArtifactSchema.parse(artifact);
    if (ids.has(parsed.id)) throw new Error(`duplicate parsed artifact id ${parsed.id}`);
    ids.add(parsed.id);
    if (parsed.sourceDocumentId !== input.sourceDocumentId || parsed.sourceHash !== input.inputHash) {
      throw new Error(`parsed artifact ${parsed.id} does not match the input hash`);
    }
    if (parsed.parserName !== input.parserName || parsed.parserVersion !== input.parserVersion) {
      throw new Error(`parsed artifact ${parsed.id} does not match the parser identity`);
    }
  }
}

function validateExisting(manifest: ParsedArtifactManifest, artifacts: ParsedArtifact[]): void {
  if (manifest.artifactCount !== artifacts.length) throw new Error("parsed artifact manifest count mismatch");
  const ids = new Set<string>();
  for (const artifact of artifacts) {
    if (ids.has(artifact.id)) throw new Error(`duplicate parsed artifact id ${artifact.id}`);
    ids.add(artifact.id);
    if (artifact.sourceDocumentId !== manifest.sourceDocumentId || artifact.sourceHash !== manifest.inputHash || artifact.parserName !== manifest.parserName || artifact.parserVersion !== manifest.parserVersion) {
      throw new Error("parsed artifact identity does not match its manifest");
    }
  }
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

export async function writeParsedArtifacts(input: WriteParsedArtifactsInput): Promise<ParsedArtifactStoreResult> {
  validateBatch(input);
  const target = paths(input);
  return withArtifactLock(target.mutex, async () => {
    const existingManifest = await readManifest(target.manifest);
    const artifactFile = await readArtifactFile(target.artifacts);
    if (!existingManifest && artifactFile.exists) throw new Error("parsed artifact JSONL exists without a manifest; refusing orphan adoption");
    if (existingManifest) {
      if (existingManifest.sourceDocumentId !== input.sourceDocumentId || existingManifest.parserName !== input.parserName || existingManifest.parserVersion !== input.parserVersion || existingManifest.inputHash !== input.inputHash) {
        throw new Error("parsed artifact manifest identity mismatch");
      }
      validateExisting(existingManifest, artifactFile.artifacts);
    }

    const byId = new Map(artifactFile.artifacts.map((artifact) => [artifact.id, artifact]));
    const additions: ParsedArtifact[] = [];
    for (const artifact of input.artifacts) {
      const existing = byId.get(artifact.id);
      if (!existing) additions.push(artifact);
      else if (!isDeepStrictEqual(existing, artifact)) throw new Error(`parsed artifact ${artifact.id} changed after append`);
    }

    await mkdir(target.directory, { recursive: true });
    if (additions.length > 0) await appendFile(target.artifacts, additions.map((artifact) => `${JSON.stringify(artifact)}\n`).join(""), "utf8");
    const manifest: ParsedArtifactManifest = ParsedArtifactManifestSchema.parse({
      kind: "parsed-artifact-manifest",
      version: 1,
      sourceDocumentId: input.sourceDocumentId,
      parserName: input.parserName,
      parserVersion: input.parserVersion,
      inputHash: input.inputHash,
      artifactCount: artifactFile.artifacts.length + additions.length,
      warnings: [...new Set([...(existingManifest?.warnings ?? []), ...input.warnings])],
      coverage: input.coverage
    });
    await atomicWrite(target.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    return { artifactsPath: target.artifactsPath, manifestPath: target.manifestPath, artifactCount: manifest.artifactCount };
  });
}

export async function readParsedArtifacts(input: { projectRoot: string; sourceDocumentId: string; parserVersion: string; parserName?: string; inputHash?: string }): Promise<ParsedArtifact[]> {
  const target = paths(input);
  return withArtifactLock(target.mutex, async () => {
    const manifest = await readManifest(target.manifest);
    if (!manifest) throw new Error("parsed artifact manifest is missing; refusing to expose incomplete data");
    if (manifest.sourceDocumentId !== input.sourceDocumentId || manifest.parserVersion !== input.parserVersion || (input.parserName !== undefined && manifest.parserName !== input.parserName) || (input.inputHash !== undefined && manifest.inputHash !== input.inputHash)) {
      throw new Error("parsed artifact manifest identity mismatch");
    }
    const artifactFile = await readArtifactFile(target.artifacts);
    if (!artifactFile.exists) {
      if (manifest.artifactCount === 0) return [];
      throw new Error("parsed artifact JSONL is missing");
    }
    validateExisting(manifest, artifactFile.artifacts);
    return artifactFile.artifacts;
  });
}
