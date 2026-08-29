import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { SafeRelativePathSchema } from "../domain/schemas.js";
import { parseMarkdownObject, serializeMarkdownObject, type MarkdownObject } from "./markdown-object.js";

type ObjectWithId = { id: string };

export function assertSafeObjectId(id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new Error("object id must be a portable path-safe identifier");
  }
  return id;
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

export class MarkdownObjectStore<T extends ObjectWithId> {
  private readonly directoryPath: string;

  constructor(input: { root: string; directory: string; schema: ZodType<T> }) {
    SafeRelativePathSchema.parse(input.directory);
    this.directoryPath = join(input.root, input.directory);
    this.schema = input.schema;
  }

  private readonly schema: ZodType<T>;

  pathFor(id: string): string {
    return join(this.directoryPath, `${assertSafeObjectId(id)}.md`);
  }

  async write(object: T, body: string): Promise<string> {
    const validated = this.schema.parse(object);
    const path = this.pathFor(validated.id);
    await mkdir(dirname(path), { recursive: true });
    await atomicWrite(path, serializeMarkdownObject(validated, body));
    return path;
  }

  async read(id: string): Promise<MarkdownObject<T>> {
    return parseMarkdownObject(await readFile(this.pathFor(id), "utf8"), this.schema);
  }
}
