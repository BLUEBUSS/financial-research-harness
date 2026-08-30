import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { SafeIdentifierSchema, SafeRelativePathSchema } from "../domain/schemas.js";
import { parseMarkdownObject, serializeMarkdownObject } from "../storage/markdown-object.js";
import { assertSafeObjectId } from "../storage/object-store.js";

const UnresolvedChangeSchema = z.object({
  id: SafeIdentifierSchema,
  deltaId: SafeIdentifierSchema,
  projectId: SafeIdentifierSchema,
  runId: SafeIdentifierSchema,
  factIds: z.array(SafeIdentifierSchema),
  sourceDocumentIds: z.array(SafeIdentifierSchema),
  reasons: z.array(z.string().min(1)).min(1),
  status: z.literal("unresolved"),
  createdAt: z.string().min(1)
});

export type UnresolvedChange = z.infer<typeof UnresolvedChangeSchema>;

export class UnresolvedStore {
  private readonly root: string;

  constructor(input: { root: string }) {
    this.root = input.root;
  }

  private pathFor(id: string): string {
    assertSafeObjectId(id);
    return join(this.root, "changes", "unresolved", `${id}.md`);
  }

  async append(record: UnresolvedChange, body: string): Promise<string> {
    const validated = UnresolvedChangeSchema.parse(record);
    const path = this.pathFor(validated.id);
    SafeRelativePathSchema.parse(`changes/unresolved/${validated.id}.md`);
    await mkdir(join(this.root, "changes", "unresolved"), { recursive: true });
    try {
      await access(path);
      throw new Error(`unresolved record already exists: ${validated.id}; store is append-only`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await writeFile(path, serializeMarkdownObject(validated, body), { encoding: "utf8", flag: "wx" });
    return path;
  }

  async read(id: string): Promise<{ object: UnresolvedChange; body: string }> {
    return parseMarkdownObject(await readFile(this.pathFor(id), "utf8"), UnresolvedChangeSchema);
  }
}
