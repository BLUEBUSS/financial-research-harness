import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { JsonSafeValueSchema, ParsedArtifactSchema, SafeIdentifierSchema, type ParsedArtifact } from "../domain/schemas.js";
import { withFileMutex } from "../storage/file-mutex.js";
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
  artifactsHash: Sha256Schema,
  artifactCount: z.number().int().nonnegative().max(100_000),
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

export interface ExactParsedArtifactStoreResult {
  artifact: ParsedArtifact;
  artifactsPath: string;
  manifestPath: string;
}

export class ParsedArtifactStoreReadError extends Error {
  constructor(message: string, readonly pointer: string) {
    super(message);
    this.name = "ParsedArtifactStoreReadError";
  }
}

const MAX_EXACT_ARTIFACT_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_EXACT_ARTIFACT_JSONL_BYTES = 64 * 1024 * 1024;

function paths(input: Pick<WriteParsedArtifactsInput, "projectRoot" | "sourceDocumentId" | "parserVersion">) {
  SafeIdentifierSchema.parse(input.sourceDocumentId);
  SafeIdentifierSchema.parse(input.parserVersion);
  const relativeDirectory = `extracted/${pathSegmentFor(input.sourceDocumentId)}/${pathSegmentFor(input.parserVersion)}`;
  return {
    directory: join(input.projectRoot, ...relativeDirectory.split("/")),
    artifacts: join(input.projectRoot, ...relativeDirectory.split("/"), "artifacts.jsonl"),
    manifest: join(input.projectRoot, ...relativeDirectory.split("/"), "manifest.json"),
    mutex: join(input.projectRoot, ...relativeDirectory.split("/"), ".artifacts.mutex"),
    artifactsPath: `${relativeDirectory}/artifacts.jsonl`,
    manifestPath: `${relativeDirectory}/manifest.json`
  };
}

function pathSegmentFor(value: string): string {
  return `id_${createHash("sha256").update(value, "utf8").digest("hex")}`;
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
    return { exists: true, artifacts: text.trim() ? text.trim().split(/\r?\n/).map((line) => ParsedArtifactSchema.parse(JSON.parse(line))) : [] };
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
  z.array(z.string().min(1)).parse(input.warnings);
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

function canonicalArtifactsJsonl(artifacts: ParsedArtifact[]): string {
  return artifacts
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((artifact) => canonicalJson(artifact))
    .join("\n") + (artifacts.length > 0 ? "\n" : "");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("value must be JSON serializable");
  return serialized;
}

function artifactsHash(artifacts: ParsedArtifact[]): string {
  return createHash("sha256").update(canonicalArtifactsJsonl(artifacts), "utf8").digest("hex");
}

function validateExisting(manifest: ParsedArtifactManifest, artifacts: ParsedArtifact[]): void {
  if (manifest.artifactCount !== artifacts.length) throw new Error("parsed artifact manifest count mismatch");
  if (manifest.artifactsHash !== artifactsHash(artifacts)) throw new Error("parsed artifact content hash mismatch");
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
  return withFileMutex(target.mutex, async () => {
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

    const allArtifacts = [...artifactFile.artifacts, ...additions];
    const manifest: ParsedArtifactManifest = ParsedArtifactManifestSchema.parse({
      kind: "parsed-artifact-manifest",
      version: 1,
      sourceDocumentId: input.sourceDocumentId,
      parserName: input.parserName,
      parserVersion: input.parserVersion,
      inputHash: input.inputHash,
      artifactsHash: artifactsHash(allArtifacts),
      artifactCount: allArtifacts.length,
      warnings: [...new Set([...(existingManifest?.warnings ?? []), ...input.warnings])],
      coverage: input.coverage
    });
    await mkdir(target.directory, { recursive: true });
    await atomicWrite(target.artifacts, canonicalArtifactsJsonl(allArtifacts));
    await atomicWrite(target.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    return { artifactsPath: target.artifactsPath, manifestPath: target.manifestPath, artifactCount: manifest.artifactCount };
  });
}

export async function readParsedArtifacts(input: { projectRoot: string; sourceDocumentId: string; parserVersion: string; parserName?: string; inputHash?: string }): Promise<ParsedArtifact[]> {
  const target = paths(input);
  return withFileMutex(target.mutex, async () => {
    const manifest = await readManifest(target.manifest);
    if (!manifest) throw new Error("parsed artifact manifest is missing; refusing to expose incomplete data");
    if (manifest.sourceDocumentId !== input.sourceDocumentId || manifest.parserVersion !== input.parserVersion || (input.parserName !== undefined && manifest.parserName !== input.parserName) || (input.inputHash !== undefined && manifest.inputHash !== input.inputHash)) {
      throw new Error("parsed artifact manifest identity mismatch");
    }
    const artifactFile = await readArtifactFile(target.artifacts);
    if (!artifactFile.exists) throw new Error("parsed artifact JSONL is missing");
    validateExisting(manifest, artifactFile.artifacts);
    return artifactFile.artifacts;
  });
}

async function readBoundedExactManifest(path: string, pointer: string): Promise<ParsedArtifactManifest> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > MAX_EXACT_ARTIFACT_MANIFEST_BYTES) throw new Error("parsed artifact manifest exceeds bounded size");
    const content = await readFile(path, "utf8");
    if (Buffer.byteLength(content, "utf8") > MAX_EXACT_ARTIFACT_MANIFEST_BYTES) throw new Error("parsed artifact manifest exceeds bounded size");
    return ParsedArtifactManifestSchema.parse(JSON.parse(content));
  } catch (error) {
    if (error instanceof ParsedArtifactStoreReadError) throw error;
    throw new ParsedArtifactStoreReadError(error instanceof Error ? error.message : "parsed artifact manifest read failed", pointer);
  }
}

export async function readParsedArtifactById(input: {
  projectRoot: string;
  sourceDocumentId: string;
  parserVersion: string;
  artifactId: string;
  parserName?: string;
  inputHash?: string;
}): Promise<ExactParsedArtifactStoreResult> {
  SafeIdentifierSchema.parse(input.artifactId);
  const target = paths(input);
  return withFileMutex(target.mutex, async () => {
    const manifest = await readBoundedExactManifest(target.manifest, target.manifestPath);
    if (manifest.sourceDocumentId !== input.sourceDocumentId
      || manifest.parserVersion !== input.parserVersion
      || (input.parserName !== undefined && manifest.parserName !== input.parserName)
      || (input.inputHash !== undefined && manifest.inputHash !== input.inputHash)) {
      throw new ParsedArtifactStoreReadError("parsed artifact manifest identity mismatch", target.manifestPath);
    }
    try {
      const metadata = await stat(target.artifacts);
      if (!metadata.isFile() || metadata.size > MAX_EXACT_ARTIFACT_JSONL_BYTES) throw new Error("parsed artifact JSONL exceeds bounded size");
      const digest = createHash("sha256");
      const reader = createInterface({ input: createReadStream(target.artifacts, { encoding: "utf8" }), crlfDelay: Infinity });
      let bytesRead = 0;
      let count = 0;
      let previousId: string | undefined;
      let matched: ParsedArtifact | undefined;
      for await (const line of reader) {
        bytesRead += Buffer.byteLength(line, "utf8") + 1;
        if (bytesRead > MAX_EXACT_ARTIFACT_JSONL_BYTES) throw new Error("parsed artifact JSONL exceeds bounded streamed bytes");
        if (!line) throw new Error("parsed artifact JSONL contains an empty record");
        const artifact = ParsedArtifactSchema.parse(JSON.parse(line));
        if (artifact.sourceDocumentId !== manifest.sourceDocumentId
          || artifact.sourceHash !== manifest.inputHash
          || artifact.parserName !== manifest.parserName
          || artifact.parserVersion !== manifest.parserVersion) {
          throw new Error("parsed artifact identity does not match its manifest");
        }
        if (previousId !== undefined && artifact.id.localeCompare(previousId) <= 0) throw new Error("parsed artifact JSONL contains duplicate or non-canonical ids");
        previousId = artifact.id;
        count += 1;
        digest.update(`${canonicalJson(artifact)}\n`, "utf8");
        if (artifact.id === input.artifactId) {
          if (matched) throw new Error("exact parsed artifact id is duplicated");
          matched = artifact;
        }
      }
      if (count !== manifest.artifactCount) throw new Error("parsed artifact manifest count mismatch");
      if (digest.digest("hex") !== manifest.artifactsHash) throw new Error("parsed artifact content hash mismatch");
      if (!matched) throw new Error("exact parsed artifact is missing");
      return { artifact: matched, artifactsPath: target.artifactsPath, manifestPath: target.manifestPath };
    } catch (error) {
      if (error instanceof ParsedArtifactStoreReadError) throw error;
      throw new ParsedArtifactStoreReadError(error instanceof Error ? error.message : "parsed artifact JSONL read failed", target.artifactsPath);
    }
  });
}
