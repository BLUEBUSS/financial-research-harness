import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { ClaimSchema, EntitySchema, RelationshipSchema, WatchpointSchema, type Claim, type Relationship, type Watchpoint } from "../domain/schemas.js";
import { readExtractionProfile } from "../candidates/extraction-profile.js";
import { readSourcePack } from "../ingestion/source-pack.js";
import { parseManifest, ProjectManifestSchema, type ProjectManifest } from "../project/manifest.js";
import { PROJECT_AGENTS, PROJECT_DIRECTORIES } from "../project/layout.js";
import { MarkdownObjectStore } from "../storage/object-store.js";

const ClaimsTemplateSchema = z.object({ kind: z.literal("financial-research-claims"), version: z.literal(1), claims: z.array(ClaimSchema).length(2) }).strict();
const EntitiesTemplateSchema = z.object({
  kind: z.literal("financial-research-entities"),
  version: z.literal(1),
  entities: z.array(EntitySchema.strict()).min(1).max(100)
}).strict().superRefine((template, context) => {
  if (new Set(template.entities.map((entity) => entity.id)).size !== template.entities.length) {
    context.addIssue({ code: "custom", path: ["entities"], message: "entity template contains duplicate ids" });
  }
});
const WatchpointsTemplateSchema = z.object({ kind: z.literal("financial-research-watchpoints"), version: z.literal(1), watchpoints: z.array(WatchpointSchema).min(3).max(4) }).strict();
const RelationshipsTemplateSchema = z.object({ kind: z.literal("financial-research-relationships"), version: z.literal(1), relationships: z.array(RelationshipSchema).length(3) }).strict();

export interface BootstrapResult {
  projectRoot: string;
  projectId: string;
  createdPaths: string[];
}

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

async function readTemplate<T>(templateRoot: string, name: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(parseYaml(await readFile(join(templateRoot, name), "utf8")));
}

async function copyIfMissing(projectRoot: string, name: string, content: string, createdPaths: string[]): Promise<void> {
  const target = join(projectRoot, name);
  if (await exists(target)) return;
  await mkdir(resolve(target, ".."), { recursive: true });
  await writeFile(target, content, { flag: "wx" });
  createdPaths.push(name.replace(/\\/gu, "/"));
}

async function writeIfMissing<T extends { id: string }>(root: string, directory: string, object: T, body: string, schema: z.ZodType<T>, createdPaths: string[], projectRoot: string): Promise<void> {
  const store = new MarkdownObjectStore({ root, directory, schema });
  const path = store.pathFor(object.id);
  if (await exists(path)) return;
  await store.write(object, body);
  createdPaths.push(relative(projectRoot, path).replace(/\\/gu, "/"));
}

export async function bootstrapProject(input: { projectRoot: string; templateRoot: string; now?: string }): Promise<BootstrapResult> {
  const projectRoot = resolve(input.projectRoot);
  const templateRoot = resolve(input.templateRoot);
  const copiedTemplateNames = ["research-project.yaml", "source-pack.yaml", "extraction-profile.yaml", "watchpoints.yaml", "claims.yaml", "entities.yaml", "relationships.yaml", "README.md"] as const;
  const copiedTemplateContents = Object.fromEntries(await Promise.all(copiedTemplateNames.map(async (name) => [name, await readFile(join(templateRoot, name), "utf8")] as const))) as Record<typeof copiedTemplateNames[number], string>;
  const templateManifest = ProjectManifestSchema.parse(parseYaml(copiedTemplateContents["research-project.yaml"]));
  if (templateManifest.acceptedBaselineId) throw new Error("bootstrap template must not activate a baseline");
  let entries;
  try {
    entries = await readdir(projectRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    entries = [];
  }
  const manifestPath = join(projectRoot, "research-project.yaml");
  if (entries.length > 0) {
    if (!(await exists(manifestPath))) throw new Error("refusing non-empty directory without a matching research project");
    const existing = parseManifest(await readFile(manifestPath, "utf8"));
    if (existing.id !== templateManifest.id) throw new Error("refusing non-empty directory for a different research project");
  }

  await readSourcePack(join(templateRoot, "source-pack.yaml"));
  await readExtractionProfile(join(templateRoot, "extraction-profile.yaml"));
  const claims = await readTemplate(templateRoot, "claims.yaml", ClaimsTemplateSchema);
  const entities = await readTemplate(templateRoot, "entities.yaml", EntitiesTemplateSchema);
  const watchpoints = await readTemplate(templateRoot, "watchpoints.yaml", WatchpointsTemplateSchema);
  const relationships = await readTemplate(templateRoot, "relationships.yaml", RelationshipsTemplateSchema);
  if (JSON.stringify(entities.entities.map((entity) => entity.id)) !== JSON.stringify(templateManifest.entities) || !templateManifest.entities.includes(templateManifest.primaryEntityId)) {
    throw new Error("entity template identities must exactly match the project manifest");
  }
  const createdPaths: string[] = [];
  await mkdir(projectRoot, { recursive: true });
  for (const directory of PROJECT_DIRECTORIES) await mkdir(join(projectRoot, directory), { recursive: true });
  await copyIfMissing(projectRoot, "research-project.yaml", copiedTemplateContents["research-project.yaml"], createdPaths);
  await copyIfMissing(projectRoot, "source-pack.yaml", copiedTemplateContents["source-pack.yaml"], createdPaths);
  await copyIfMissing(projectRoot, "extraction-profile.yaml", copiedTemplateContents["extraction-profile.yaml"], createdPaths);
  await copyIfMissing(projectRoot, "watchpoints.yaml", copiedTemplateContents["watchpoints.yaml"], createdPaths);
  await copyIfMissing(projectRoot, "claims.yaml", copiedTemplateContents["claims.yaml"], createdPaths);
  await copyIfMissing(projectRoot, "entities.yaml", copiedTemplateContents["entities.yaml"], createdPaths);
  await copyIfMissing(projectRoot, "relationships.yaml", copiedTemplateContents["relationships.yaml"], createdPaths);
  for (const entity of entities.entities) await writeIfMissing(projectRoot, "research/company", entity, `## Identity\n\n${entity.name}\n`, EntitySchema, createdPaths, projectRoot);
  if (!(await exists(join(projectRoot, "AGENTS.md")))) {
    await writeFile(join(projectRoot, "AGENTS.md"), PROJECT_AGENTS, { flag: "wx" });
    createdPaths.push("AGENTS.md");
  }
  await copyIfMissing(projectRoot, "README.md", copiedTemplateContents["README.md"], createdPaths);
  for (const claim of claims.claims) await writeIfMissing(projectRoot, "research/claims", claim, `## Statement\n\n${claim.statement}\n\n## Open Questions\n\n${claim.openQuestions.map((question) => `- ${question}`).join("\n")}\n`, ClaimSchema, createdPaths, projectRoot);
  for (const watchpoint of watchpoints.watchpoints) await writeIfMissing(projectRoot, "research/watchpoints", watchpoint, `## Description\n\n${watchpoint.description}\n\n## Trigger Rule\n\n${watchpoint.triggerRule ?? "Review manually."}\n`, WatchpointSchema, createdPaths, projectRoot);
  for (const relationship of relationships.relationships) await writeIfMissing(projectRoot, "research/relationships", relationship, "## Status\n\nSignal pending verification.\n", RelationshipSchema, createdPaths, projectRoot);
  const manifest = parseManifest(await readFile(manifestPath, "utf8"));
  return { projectRoot, projectId: manifest.id, createdPaths };
}
