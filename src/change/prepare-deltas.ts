import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BaselineSchema,
  EventIdSchema,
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

export type PreparedFact = Fact & { eventId?: string };

interface DocumentReadResult {
  documents: Map<string, SourceDocument>;
  issues: RunUnresolvedDiagnostic[];
}

export interface RunUnresolvedDiagnostic {
  deltaId?: string;
  stage: "metadata" | "facts" | "matching" | "assessment";
  sourceDocumentId?: string;
  path: string;
  line?: number;
  reason: string;
}

async function readAcceptedBaseline(projectRoot: string, baselineId?: string) {
  const manifest = parseManifest(await readFile(join(projectRoot, "research-project.yaml"), "utf8"));
  const id = baselineId ?? manifest.acceptedBaselineId;
  if (!id) throw new Error("no accepted baseline pointer found in project manifest");
  const baseline = BaselineSchema.parse(JSON.parse(await readFile(join(projectRoot, ".research", "baselines", `${assertSafeObjectId(id)}.json`), "utf8")));
  if (baseline.projectId !== manifest.id) {
    throw new Error(`baseline project ${baseline.projectId} does not match manifest project ${manifest.id}`);
  }
  return baseline;
}

export async function readPreparedDocuments(projectRoot: string): Promise<DocumentReadResult> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const documents = new Map<string, SourceDocument>();
  const issues: RunUnresolvedDiagnostic[] = [];
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const metadataPath = join(root, entry.name, "metadata.json");
    try {
      documents.set(entry.name, SourceDocumentSchema.parse(JSON.parse(await readFile(metadataPath, "utf8"))));
    } catch (error) {
      const reason = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "source metadata is missing"
        : "source metadata is malformed";
      issues.push({
        stage: "metadata",
        sourceDocumentId: entry.name,
        path: join("extracted", "documents", entry.name, "metadata.json"),
        reason
      });
    }
  }
  return { documents, issues };
}

export async function readPreparedFacts(projectRoot: string): Promise<{ facts: PreparedFact[]; issues: RunUnresolvedDiagnostic[] }> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const facts: PreparedFact[] = [];
  const issues: RunUnresolvedDiagnostic[] = [];
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const path = join(root, entry.name, "facts.jsonl");
    const content = await readFile(path, "utf8").catch(() => "");
    for (const [lineNumber, line] of content.split(/\r?\n/).entries()) {
      if (!line) continue;
      try {
        const raw = JSON.parse(line) as Record<string, unknown>;
        const parsed = FactSchema.parse(raw);
        const eventResult = raw.eventId === undefined ? undefined : EventIdSchema.safeParse(raw.eventId);
        if (raw.eventId !== undefined && !eventResult?.success) {
          issues.push({
            stage: "facts",
            sourceDocumentId: entry.name,
            path: join("extracted", "documents", entry.name, "facts.jsonl"),
            line: lineNumber + 1,
            reason: "eventId is not a safe identifier"
          });
        }
        facts.push({
          ...parsed,
          eventId: eventResult?.success ? eventResult.data : undefined
        });
      } catch {
        issues.push({
          stage: "facts",
          sourceDocumentId: entry.name,
          path: join("extracted", "documents", entry.name, "facts.jsonl"),
          line: lineNumber + 1,
          reason: "fact record is malformed"
        });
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
  unresolved: RunUnresolvedDiagnostic[];
  diagnosticsPath: string;
}

export async function prepareChangeRun(input: {
  projectRoot: string;
  runId: string;
  baselineId?: string;
}): Promise<PreparedChangeRun> {
  const baseline = await readAcceptedBaseline(input.projectRoot, input.baselineId);
  const documentResult = await readPreparedDocuments(input.projectRoot);
  const factResult = await readPreparedFacts(input.projectRoot);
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
      eventIds: [EventIdSchema.parse(safeEventId(eventKey))],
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
  }

  for (const issue of [...documentResult.issues, ...factResult.issues]) {
    const related = issue.sourceDocumentId
      ? deltas.find((delta) => delta.sourceDocumentIds.includes(issue.sourceDocumentId as string))
      : undefined;
    unresolved.push({ ...issue, deltaId: related?.id });
  }

  const diagnosticsPath = join("changes", "runs", `${assertSafeObjectId(input.runId)}.prepare.json`);
  await mkdir(join(input.projectRoot, "changes", "runs"), { recursive: true });
  await writeFile(join(input.projectRoot, diagnosticsPath), `${JSON.stringify({ baselineId: baseline.id, unresolved }, null, 2)}\n`, "utf8");
  return { baselineId: baseline.id, deltas, unresolved, diagnosticsPath };
}

export const prepareDeltas = prepareChangeRun;
