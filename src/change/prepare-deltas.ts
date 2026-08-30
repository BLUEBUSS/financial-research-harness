import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BaselineSchema,
  FactSchema,
  PreparedDeltaSchema,
  SourceDocumentSchema,
  type Fact,
  type PreparedDelta,
  type SourceDocument
} from "../domain/schemas.js";
import { parseManifest } from "../project/manifest.js";
import { assertSafeObjectId } from "../storage/object-store.js";
import { groupByEvent } from "./group-events.js";

type PreparedFact = Fact & { eventId?: string };

interface DocumentReadResult {
  documents: Map<string, SourceDocument>;
  issues: Array<{ sourceDocumentId: string; reason: string }>;
}

async function readAcceptedBaseline(projectRoot: string, baselineId?: string) {
  const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
  const id = baselineId ?? manifest.acceptedBaselineId;
  if (!id) throw new Error("no accepted baseline pointer found in project manifest");
  return BaselineSchema.parse(JSON.parse(await readFile(join(projectRoot, ".research", "baselines", `${assertSafeObjectId(id)}.json`), "utf8")));
}

async function readDocuments(projectRoot: string): Promise<DocumentReadResult> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const documents = new Map<string, SourceDocument>();
  const issues: Array<{ sourceDocumentId: string; reason: string }> = [];
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const metadataPath = join(root, entry.name, "metadata.json");
    try {
      documents.set(entry.name, SourceDocumentSchema.parse(JSON.parse(await readFile(metadataPath, "utf8"))));
    } catch (error) {
      const reason = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "source metadata is missing"
        : "source metadata is malformed";
      issues.push({ sourceDocumentId: entry.name, reason });
    }
  }
  return { documents, issues };
}

async function readFacts(projectRoot: string): Promise<{ facts: PreparedFact[]; issues: Array<{ sourceDocumentId: string; reason: string }> }> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const facts: PreparedFact[] = [];
  const issues: Array<{ sourceDocumentId: string; reason: string }> = [];
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const path = join(root, entry.name, "facts.jsonl");
    const content = await readFile(path, "utf8").catch(() => "");
    for (const [lineNumber, line] of content.split(/\r?\n/).entries()) {
      if (!line) continue;
      try {
        const raw = JSON.parse(line) as Record<string, unknown>;
        const parsed = FactSchema.parse(raw);
        facts.push({
          ...parsed,
          eventId: typeof raw.eventId === "string" ? raw.eventId : undefined
        });
      } catch {
        issues.push({ sourceDocumentId: entry.name, reason: `fact record at line ${lineNumber + 1} is malformed` });
      }
    }
  }
  return { facts, issues };
}

function stableHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function safeEventId(eventKey: string): string {
  return eventKey.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export interface PreparedChangeRun {
  baselineId: string;
  deltas: PreparedDelta[];
  unresolved: Array<{ deltaId: string; factIds: string[]; reason: string }>;
  diagnosticsPath: string;
}

export async function prepareChangeRun(input: {
  projectRoot: string;
  runId: string;
  baselineId?: string;
}): Promise<PreparedChangeRun> {
  const baseline = await readAcceptedBaseline(input.projectRoot, input.baselineId);
  const documentResult = await readDocuments(input.projectRoot);
  const factResult = await readFacts(input.projectRoot);
  const newFacts = factResult.facts.filter((fact) => !baseline.factIds.includes(fact.id));
  const groups = groupByEvent(newFacts, (sourceDocumentId) => documentResult.documents.get(sourceDocumentId)?.upstreamSourceId);
  const deltas: PreparedDelta[] = [];
  const unresolved: PreparedChangeRun["unresolved"] = [];

  for (const [eventKey, records] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const sourceDocumentIds = [...new Set(records.map((record) => record.sourceDocumentId))].sort();
    const entityIds = [...new Set(records.map((record) => record.subjectEntityId))].sort();
    const predicates = [...new Set(records.map((record) => record.predicate))].sort();
    const conflictGroupIds = [...new Set(records.map((record) => record.conflictGroupId).filter(Boolean))] as string[];
    const unresolvedReasons = sourceDocumentIds
      .filter((id) => !documentResult.documents.has(id))
      .map((id) => `source metadata is missing for ${id}`);
    const id = `delta_${safeEventId(eventKey)}`;
    const delta = PreparedDeltaSchema.parse({
      id,
      projectId: baseline.projectId,
      runId: input.runId,
      baselineId: baseline.id,
      factIds: records.map((record) => record.id).sort(),
      sourceDocumentIds,
      entityIds,
      predicates,
      conflictGroupIds,
      candidateClaimIds: [],
      candidateWatchpointIds: [],
      deterministicMatches: [],
      unresolvedReasons,
      inputHash: stableHash({ baselineId: baseline.id, records: records.map(({ eventId: _eventId, ...fact }) => fact).sort((left, right) => left.id.localeCompare(right.id)) })
    });
    deltas.push(delta);
    for (const reason of unresolvedReasons) unresolved.push({ deltaId: delta.id, factIds: delta.factIds, reason });
  }

  for (const issue of [...documentResult.issues, ...factResult.issues]) {
    const related = deltas.find((delta) => delta.sourceDocumentIds.includes(issue.sourceDocumentId));
    const sameCategory = (reason: string) => reason.toLowerCase().includes("source metadata") && issue.reason.toLowerCase().includes("source metadata");
    if (related && !unresolved.some((item) => item.deltaId === related.id && sameCategory(item.reason))) {
      unresolved.push({ deltaId: related.id, factIds: related.factIds, reason: issue.reason });
    }
  }

  const diagnosticsPath = join("changes", "runs", `${assertSafeObjectId(input.runId)}.prepare.json`);
  await mkdir(join(input.projectRoot, "changes", "runs"), { recursive: true });
  await writeFile(join(input.projectRoot, diagnosticsPath), `${JSON.stringify({ baselineId: baseline.id, unresolved }, null, 2)}\n`, "utf8");
  return { baselineId: baseline.id, deltas, unresolved, diagnosticsPath };
}

export const prepareDeltas = prepareChangeRun;
