import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BaselineSchema,
  ChangeClassificationSchema,
  MaterialitySchema,
  ResearchChangeSchema,
  SourceDocumentSchema,
  FactSchema,
  type Fact,
  type ResearchChange,
  type SourceDocument
} from "../domain/schemas.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { MarkdownObjectStore, assertSafeObjectId } from "../storage/object-store.js";
import { classifyChange } from "./classification.js";
import { groupByEvent } from "./group-events.js";

type FactRecord = Fact & {
  eventId?: string;
  affectedClaimIds?: string[];
  classificationHint?: ResearchChange["classification"];
  materialityHint?: ResearchChange["materiality"];
  conflictingEvidence?: boolean;
  evidenceLinkIds?: string[];
};

export type ScannedResearchChange = ResearchChange & { inboxVisible: boolean };

async function latestBaselineId(projectRoot: string): Promise<string | undefined> {
  const entries = await readdir(join(projectRoot, ".research", "baselines"), { withFileTypes: true }).catch(() => []);
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name);
  return files.sort().at(-1)?.replace(/\.json$/, "");
}

async function readBaseline(projectRoot: string, baselineId?: string) {
  const id = baselineId ?? (await latestBaselineId(projectRoot));
  if (!id) throw new Error("no accepted baseline was found");
  const path = join(projectRoot, ".research", "baselines", `${assertSafeObjectId(id)}.json`);
  return BaselineSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

async function readDocuments(projectRoot: string): Promise<Map<string, SourceDocument>> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const documents = new Map<string, SourceDocument>();
  for (const entry of entries.filter((item) => item.isDirectory())) {
    try {
      const document = SourceDocumentSchema.parse(
        JSON.parse(await readFile(join(root, entry.name, "metadata.json"), "utf8"))
      );
      documents.set(document.id, document);
    } catch {
      // A malformed metadata file is recorded by the ingestion layer; scanning skips it.
    }
  }
  return documents;
}

async function readFactRecords(projectRoot: string): Promise<FactRecord[]> {
  const root = join(projectRoot, "extracted", "documents");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const records: FactRecord[] = [];
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const path = join(root, entry.name, "facts.jsonl");
    const content = await readFile(path, "utf8").catch(() => "");
    for (const line of content.split(/\r?\n/).filter(Boolean)) {
      const raw = JSON.parse(line) as Record<string, unknown>;
      const fact = FactSchema.parse(raw);
      records.push({
        ...fact,
        eventId: typeof raw.eventId === "string" ? raw.eventId : undefined,
        affectedClaimIds: Array.isArray(raw.affectedClaimIds)
          ? raw.affectedClaimIds.filter((value): value is string => typeof value === "string")
          : [],
        classificationHint: ChangeClassificationSchema.safeParse(raw.classificationHint).success
          ? (raw.classificationHint as FactRecord["classificationHint"])
          : undefined,
        materialityHint: MaterialitySchema.safeParse(raw.materialityHint).success
          ? (raw.materialityHint as FactRecord["materialityHint"])
          : undefined,
        conflictingEvidence: raw.conflictingEvidence === true,
        evidenceLinkIds: Array.isArray(raw.evidenceLinkIds)
          ? raw.evidenceLinkIds.filter((value): value is string => typeof value === "string")
          : []
      });
    }
  }
  return records;
}

const materialityRank: Record<ResearchChange["materiality"], number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3
};

function maxMateriality(records: FactRecord[]): ResearchChange["materiality"] {
  return records.reduce<ResearchChange["materiality"]>(
    (maximum, record) =>
      record.materialityHint && materialityRank[record.materialityHint] > materialityRank[maximum]
        ? record.materialityHint
        : maximum,
    "low"
  );
}

export async function scanChanges(input: {
  projectRoot: string;
  baselineId?: string;
  runId: string;
}): Promise<{ changes: ScannedResearchChange[]; diagnosticsPath: string }> {
  const baseline = await readBaseline(input.projectRoot, input.baselineId);
  const documents = await readDocuments(input.projectRoot);
  const records = (await readFactRecords(input.projectRoot)).filter((record) => !baseline.factIds.includes(record.id));
  const excluded: Array<{ factId: string; reason: string }> = [];
  const usable = records.filter((record) => {
    if (!documents.has(record.sourceDocumentId)) {
      excluded.push({ factId: record.id, reason: "source document is missing" });
      return false;
    }
    return true;
  });
  const groups = groupByEvent(usable, (sourceDocumentId) => documents.get(sourceDocumentId)?.upstreamSourceId);
  const changes: ScannedResearchChange[] = [];

  for (const [eventKey, group] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const affectedClaimIds = [...new Set(group.flatMap((record) => record.affectedClaimIds ?? []))].sort();
    const evidenceLinks = [...new Set(group.flatMap((record) => record.evidenceLinkIds ?? []))].sort();
    const hintSet = new Set(group.map((record) => record.classificationHint).filter(Boolean));
    const hasConflict = group.some((record) => record.conflictingEvidence);
    const hintedClassification = hintSet.size === 1 ? [...hintSet][0] : undefined;
    const classification = classifyChange({
      conflictingEvidence: hasConflict || hintSet.size > 1,
      invalidationTriggered: hintedClassification === "invalidate",
      gapClosed: hintedClassification === "gap_closed",
      priceMovement: hintedClassification === "no_material_impact",
      linkedToWatchpoint: affectedClaimIds.length > 0,
      newClaim: hintedClassification === "new_claim",
      strengthensClaim: hintedClassification === "strengthen",
      weakensClaim: hintedClassification === "weaken",
      missingCounterEvidence: hintedClassification === "uncertain"
    });
    const inboxVisible = classification !== "no_material_impact" && affectedClaimIds.length > 0;
    if (!inboxVisible) {
      excluded.push({ factId: group[0]?.id ?? eventKey, reason: "no material impact on current research state" });
      continue;
    }

    const change = ResearchChangeSchema.parse({
      id: `change_${eventKey}`,
      baselineId: baseline.id,
      eventIds: [eventKey],
      affectedClaimIds,
      classification,
      materiality: maxMateriality(group),
      materialityReasons: [`derived from ${group.length} fact record(s)`],
      evidenceLinks,
      status: "inbox"
    }) as ScannedResearchChange;
    change.inboxVisible = true;
    changes.push(change);
    await new MarkdownObjectStore({
      root: input.projectRoot,
      directory: "changes/inbox",
      schema: ResearchChangeSchema
    }).write(change, `## Event\n\n${eventKey}\n\n## Evidence\n\n${evidenceLinks.map((id) => "- " + id).join("\n")}\n`);
  }

  const diagnosticsPath = join("changes", "runs", `${assertSafeObjectId(input.runId)}.json`);
  await mkdir(join(input.projectRoot, "changes", "runs"), { recursive: true });
  await writeFile(
    join(input.projectRoot, diagnosticsPath),
    `${JSON.stringify({ baselineId: baseline.id, scanned: records.length, excluded }, null, 2)}\n`,
    "utf8"
  );
  changes.sort((left, right) => left.id.localeCompare(right.id));
  return { changes, diagnosticsPath };
}
