import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";

export interface CorrectionInput {
  projectRoot: string;
  action: "reject" | "modify";
  objectId: string;
  originalOutput: string;
  userChange?: string;
  errorType: string;
  rootCauseCandidate: string;
  rationale: string;
  createdAt: string;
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

export async function recordCorrection(input: CorrectionInput): Promise<void> {
  const correctionsRoot = join(input.projectRoot, "corrections");
  const rulesPath = join(correctionsRoot, "project-rules.yaml");
  const casesPath = join(correctionsRoot, "eval-cases.jsonl");
  await mkdir(correctionsRoot, { recursive: true });

  const rulesText = await readFile(rulesPath, "utf8").catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "rules: []\n";
    throw error;
  });
  const rulesDocument = parse(rulesText) as { rules?: unknown[] };
  const rule = {
    id: `rule_${randomUUID()}`,
    objectId: input.objectId,
    action: input.action,
    errorType: input.errorType,
    rootCauseCandidate: input.rootCauseCandidate,
    rationale: input.rationale,
    createdAt: input.createdAt
  };
  await atomicWrite(rulesPath, stringify({ rules: [...(rulesDocument.rules ?? []), rule] }));

  const casesText = await readFile(casesPath, "utf8").catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
  const regressionCase = {
    id: `case_${randomUUID()}`,
    scope: "project",
    objectId: input.objectId,
    action: input.action,
    originalOutput: input.originalOutput,
    userChange: input.userChange,
    errorType: input.errorType,
    expectedRule: rule.id,
    createdAt: input.createdAt
  };
  await atomicWrite(casesPath, `${casesText}${JSON.stringify(regressionCase)}\n`);
}
