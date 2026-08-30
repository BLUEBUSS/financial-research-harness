import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ParsedArtifactSchema, SafeIdentifierSchema, type ParsedArtifact } from "../domain/schemas.js";

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/i);

export const ParsedArtifactManifestSchema = z.object({
  kind: z.literal("parsed-artifact-manifest"),
  version: z.literal(1),
  sourceDocumentId: SafeIdentifierSchema,
  parserName: z.string().min(1),
  parserVersion: SafeIdentifierSchema,
  inputHash: Sha256Schema,
  artifactCount: z.number().int().nonnegative(),
  warnings: z.array(z.string().min(1)),
  coverage: z.record(z.string(), z.unknown())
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
    artifactsPath: `${relativeDirectory}/artifacts.jsonl`,
    manifestPath: `${relativeDirectory}/manifest.json`
  };
}

async function readManifest(path: string): Promise<ParsedArtifactManifest | undefined> {
  try {
    return ParsedArtifactManifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function readLines(path: string): Promise<ParsedArtifact[]> {
  try {
    const text = await readFile(path, "utf8");
    return text.trim() ? text.trim().split("\n").map((line) => ParsedArtifactSchema.parse(JSON.parse(line))) : [];
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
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

function validateBatch(input: WriteParsedArtifactsInput): void {
  SafeIdentifierSchema.parse(input.sourceDocumentId);
  SafeIdentifierSchema.parse(input.parserVersion);
  Sha256Schema.parse(input.inputHash);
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

export async function writeParsedArtifacts(input: WriteParsedArtifactsInput): Promise<ParsedArtifactStoreResult> {
  validateBatch(input);
  const target = paths(input);
  const existingManifest = await readManifest(target.manifest);
  if (existingManifest && existingManifest.inputHash !== input.inputHash) {
    throw new Error(`parsed artifact input hash mismatch for ${input.sourceDocumentId}`);
  }

  const existingArtifacts = await readLines(target.artifacts);
  const byId = new Map(existingArtifacts.map((artifact) => [artifact.id, artifact]));
  const additions: ParsedArtifact[] = [];
  for (const artifact of input.artifacts) {
    const existing = byId.get(artifact.id);
    if (!existing) additions.push(artifact);
    else if (!isDeepStrictEqual(existing, artifact)) throw new Error(`parsed artifact ${artifact.id} changed after append`);
  }

  await mkdir(target.directory, { recursive: true });
  if (additions.length > 0) await appendFile(target.artifacts, additions.map((artifact) => `${JSON.stringify(artifact)}\n`).join(""), "utf8");
  const warnings = [...new Set([...(existingManifest?.warnings ?? []), ...input.warnings])];
  const manifest: ParsedArtifactManifest = ParsedArtifactManifestSchema.parse({
    kind: "parsed-artifact-manifest",
    version: 1,
    sourceDocumentId: input.sourceDocumentId,
    parserName: input.parserName,
    parserVersion: input.parserVersion,
    inputHash: input.inputHash,
    artifactCount: existingArtifacts.length + additions.length,
    warnings,
    coverage: input.coverage
  });
  await atomicWrite(target.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  return { artifactsPath: target.artifactsPath, manifestPath: target.manifestPath, artifactCount: manifest.artifactCount };
}

export async function readParsedArtifacts(input: { projectRoot: string; sourceDocumentId: string; parserVersion: string }): Promise<ParsedArtifact[]> {
  const target = paths(input);
  return readLines(target.artifacts);
}
