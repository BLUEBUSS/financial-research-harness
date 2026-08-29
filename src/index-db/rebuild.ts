import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ClaimSchema, SourceDocumentSchema } from "../domain/schemas.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { openIndexDatabase } from "./database.js";

async function documentMetadataPaths(projectRoot: string): Promise<string[]> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name, "metadata.json"));
}

async function claimPaths(projectRoot: string): Promise<string[]> {
  const root = join(projectRoot, "research", "claims");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(root, entry.name));
}

export async function rebuildIndex(projectRoot: string): Promise<{
  databasePath: string;
  counts: { documents: number; claims: number };
}> {
  const database = openIndexDatabase(projectRoot);
  try {
    database.reset();

    for (const path of await documentMetadataPaths(projectRoot)) {
      const document = SourceDocumentSchema.parse(JSON.parse(await readFile(path, "utf8")));
      database.insertDocument(document);
    }

    for (const path of await claimPaths(projectRoot)) {
      const claim = parseMarkdownObject(await readFile(path, "utf8"), ClaimSchema).object;
      database.insertClaim(claim);
    }

    return { databasePath: database.path, counts: database.counts() };
  } finally {
    database.close();
  }
}
