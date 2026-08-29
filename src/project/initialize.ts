import { access, mkdir, open, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { stringify } from "yaml";
import { EntitySchema } from "../domain/schemas.js";
import { parseManifest, type ProjectManifest } from "./manifest.js";
import { PROJECT_AGENTS, PROJECT_DIRECTORIES, PROJECT_README } from "./layout.js";

export interface InitializeProjectInput {
  root: string;
  id: string;
  name: string;
  primaryEntity: unknown;
  now?: string;
}

export interface InitializeProjectResult {
  manifestPath: string;
  createdPaths: string[];
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function createFile(path: string, content: string): Promise<void> {
  const handle = await open(path, "wx");
  try {
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close();
  }
}

function buildManifest(input: InitializeProjectInput, now: string): ProjectManifest {
  const primaryEntity = EntitySchema.parse(input.primaryEntity);
  return parseManifest({
    kind: "financial-research-project",
    version: 1,
    id: input.id,
    name: input.name,
    profile: "company",
    language: "zh-CN",
    createdAt: now,
    updatedAt: now,
    status: "active",
    primaryEntityId: primaryEntity.id,
    entities: [primaryEntity.id],
    sourcePolicy: {
      primaryPreferred: true,
      externalIndependentSourcesRequired: 2,
      preserveExternalVerificationLabel: true
    },
    automation: {
      scanMode: "manual",
      factWrites: "automatic",
      thesisWrites: "requireConfirmation"
    },
    context: {
      maxDocuments: 12,
      maxCharacters: 48000,
      defaultStatePaths: [
        "research/coverage.md",
        "research/open-questions.md",
        "research/claims",
        "research/watchpoints"
      ]
    }
  });
}

export async function initializeProject(
  input: InitializeProjectInput
): Promise<InitializeProjectResult> {
  const root = resolve(input.root);
  const manifestPath = join(root, "research-project.yaml");

  if (await exists(manifestPath)) {
    parseManifest(await readFile(manifestPath, "utf8"));
    return { manifestPath, createdPaths: [] };
  }

  const now = input.now ?? new Date().toISOString();
  const manifest = buildManifest(input, now);
  await mkdir(root, { recursive: true });

  for (const directory of PROJECT_DIRECTORIES) {
    await mkdir(join(root, directory), { recursive: true });
  }

  await createFile(join(root, "AGENTS.md"), PROJECT_AGENTS);
  await createFile(join(root, "README.md"), PROJECT_README);
  await createFile(manifestPath, stringify(manifest));

  return {
    manifestPath,
    createdPaths: [
      ...PROJECT_DIRECTORIES,
      "AGENTS.md",
      "README.md",
      "research-project.yaml"
    ]
  };
}
