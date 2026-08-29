import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ClaimSchema,
  ResearchChangeSchema,
  WatchpointSchema,
  type Claim,
  type ResearchChange,
  type Watchpoint
} from "../domain/schemas.js";
import { parseManifest } from "../project/manifest.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { fitContextBudget, type ContextCandidate, type ContextExclusion } from "./context-budget.js";

const stopWords = new Set(["a", "an", "and", "are", "do", "for", "is", "of", "the", "to", "what", "will"]);

export function tokenizeResearchText(text: string): string[] {
  const chunks = text.toLowerCase().match(/[\u3400-\u9fff]+|[\p{L}\p{N}]+/gu) ?? [];
  const tokens: string[] = [];
  for (const chunk of chunks) {
    if (/^[\u3400-\u9fff]+$/.test(chunk)) {
      tokens.push(chunk);
      for (let index = 0; index < chunk.length - 1; index += 1) {
        tokens.push(chunk.slice(index, index + 2));
      }
    } else if (!stopWords.has(chunk)) {
      tokens.push(chunk);
    }
  }
  return [...new Set(tokens)];
}

function matchingTokens(text: string, tokens: string[]): string[] {
  const candidate = text.toLowerCase();
  return tokens.filter((token) => candidate.includes(token));
}

function questionTokens(question: string): string[] {
  return tokenizeResearchText(question);
}

async function optionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readMarkdownObjects<T>(
  root: string,
  directory: string,
  schema: Parameters<typeof parseMarkdownObject<T>>[1]
): Promise<Array<{ object: T; body: string; pointer: string }>> {
  const directoryPath = join(root, directory);
  const entries = await readdir(directoryPath, { withFileTypes: true }).catch(() => []);
  const objects: Array<{ object: T; body: string; pointer: string }> = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    const pointer = `${directory}/${entry.name}`;
    const parsed = parseMarkdownObject(await readFile(join(directoryPath, entry.name), "utf8"), schema);
    objects.push({ ...parsed, pointer });
  }
  return objects;
}

function claimText(claim: Claim): string {
  return [claim.id, claim.title, claim.statement, ...claim.openQuestions, ...claim.evidenceLinks].join(" ");
}

function changeText(change: ResearchChange, body: string): string {
  return [change.id, change.classification, change.affectedClaimIds.join(" "), change.evidenceLinks.join(" "), body].join(" ");
}

export interface AssembledContext {
  content: string;
  selected: ContextCandidate[];
  excluded: ContextExclusion[];
  characters: number;
}

export async function assembleContext(input: {
  projectRoot: string;
  question: string;
  maxCharacters?: number;
  maxDocuments?: number;
}): Promise<AssembledContext> {
  const manifest = parseManifest(await readFile(join(input.projectRoot, "research-project.yaml"), "utf8"));
  const tokens = questionTokens(input.question);
  const candidates: ContextCandidate[] = [
    {
      pointer: "research-project.yaml",
      text: `project=${manifest.id}; profile=${manifest.profile}; primaryEntity=${manifest.primaryEntityId}; status=${manifest.status}`,
      reason: "manifest is required project context"
    }
  ];
  const excluded: ContextExclusion[] = [
    { pointer: "sources/", reason: "raw sources are not recursively loaded; use an explicit pointer" }
  ];

  for (const statePath of ["research/coverage.md", "research/open-questions.md"]) {
    const text = await optionalText(join(input.projectRoot, statePath));
    if (text) candidates.push({ pointer: statePath, text, reason: "default project state path" });
  }

  const claims = await readMarkdownObjects(input.projectRoot, "research/claims", ClaimSchema);
  const selectedClaimIds = new Set<string>();
  for (const item of claims) {
    const matched = matchingTokens(claimText(item.object), tokens);
    if (matched.length > 0) {
      selectedClaimIds.add(item.object.id);
      candidates.push({
        pointer: item.pointer,
        text: `claim=${item.object.id}; title=${item.object.title}; statement=${item.object.statement}; evidence=${item.object.evidenceLinks.join(",")}`,
        reason: `claim matches the research question on tokens: ${matched.join(", ")}`
      });
    } else {
      excluded.push({ pointer: item.pointer, reason: "claim is not relevant to the research question" });
    }
  }

  const watchpoints = await readMarkdownObjects(input.projectRoot, "research/watchpoints", WatchpointSchema);
  for (const item of watchpoints) {
    const matched = matchingTokens(`${item.object.title} ${item.object.description}`, tokens);
    const relevant = matched.length > 0 ||
      item.object.relatedClaimIds.some((id) => selectedClaimIds.has(id));
    if (relevant) {
      candidates.push({
        pointer: item.pointer,
        text: `watchpoint=${item.object.id}; title=${item.object.title}; description=${item.object.description}; claims=${item.object.relatedClaimIds.join(",")}`,
        reason: matched.length > 0
          ? `watchpoint matches the research question on tokens: ${matched.join(", ")}`
          : "watchpoint is related to a selected claim"
      });
    } else {
      excluded.push({ pointer: item.pointer, reason: "watchpoint is not relevant to the research question" });
    }
  }

  const changes = await readMarkdownObjects(input.projectRoot, "changes/inbox", ResearchChangeSchema);
  const maxDocuments = input.maxDocuments ?? manifest.context.maxDocuments;
  let changeCount = 0;
  for (const item of changes) {
    const matched = matchingTokens(changeText(item.object, item.body), tokens);
    const relevant = item.object.affectedClaimIds.some((id) => selectedClaimIds.has(id)) ||
      matched.length > 0;
    if (relevant && changeCount < maxDocuments) {
      changeCount += 1;
      candidates.push({
        pointer: item.pointer,
        text: `change=${item.object.id}; classification=${item.object.classification}; materiality=${item.object.materiality}; claims=${item.object.affectedClaimIds.join(",")}; evidence=${item.object.evidenceLinks.join(",")}`,
        reason: matched.length > 0
          ? `recent change matches the research question on tokens: ${matched.join(", ")}`
          : "recent change affects a selected claim"
      });
    } else {
      excluded.push({
        pointer: item.pointer,
        reason: relevant ? "recent change exceeded the selected document limit" : "change is not relevant to the research question"
      });
    }
  }

  const budgeted = fitContextBudget(candidates, input.maxCharacters ?? manifest.context.maxCharacters);
  const allExcluded = [...excluded, ...budgeted.excluded];
  return {
    content: budgeted.selected.map((item) => item.text).join("\n\n"),
    selected: budgeted.selected,
    excluded: allExcluded,
    characters: budgeted.characters
  };
}
