import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z, type ZodType } from "zod";
import {
  ClaimSchema,
  EvidenceLinkSchema,
  RelationshipSchema,
  ResearchChangeSchema,
  WatchpointSchema,
  ImpactAssessmentSchema,
  type Claim,
  type EvidenceLink,
  type ImpactAssessment,
  type Relationship,
  type ResearchChange,
  type ResearchEvent,
  type SourceDocument,
  type Watchpoint
} from "../domain/schemas.js";
import type { Fact, PreparedDelta } from "../domain/types.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { UnresolvedStore } from "./unresolved-store.js";
import { deriveMateriality } from "./materiality.js";
import { matchPreparedDelta, type RuleMatcherResult } from "./rule-matcher.js";
import { validateImpactAssessment } from "./assessment-validator.js";
import {
  prepareChangeRun,
  readPreparedDocuments,
  readPreparedFacts,
  type PreparedChangeRun,
  type RunUnresolvedDiagnostic
} from "./prepare-deltas.js";

export { prepareChangeRun, prepareDeltas } from "./prepare-deltas.js";
export type { PreparedChangeRun } from "./prepare-deltas.js";

export type ScannedResearchChange = ResearchChange & { inboxVisible: boolean };

interface ProjectState {
  facts: Fact[];
  claims: Claim[];
  evidenceLinks: EvidenceLink[];
  relationships: Relationship[];
  watchpoints: Watchpoint[];
  documents: SourceDocument[];
}

async function readMarkdownRecords<T extends { id: string }>(
  projectRoot: string,
  directory: string,
  schema: ZodType<T>
): Promise<T[]> {
  const root = join(projectRoot, directory);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const records: T[] = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    records.push(parseMarkdownObject(await readFile(join(root, entry.name), "utf8"), schema).object);
  }
  return records;
}

async function readEvidenceLinks(projectRoot: string): Promise<EvidenceLink[]> {
  const content = await readFile(join(projectRoot, "research", "evidence-links.jsonl"), "utf8").catch(() => "");
  const links: EvidenceLink[] = [];
  for (const line of content.split(/\r?\n/).filter(Boolean)) {
    const parsed = EvidenceLinkSchema.safeParse(JSON.parse(line));
    if (parsed.success) links.push(parsed.data);
  }
  return links;
}

async function readProjectState(projectRoot: string): Promise<ProjectState & { preparationIssues: RunUnresolvedDiagnostic[] }> {
  const documents = await readPreparedDocuments(projectRoot);
  const facts = await readPreparedFacts(projectRoot);
  return {
    facts: facts.facts,
    claims: await readMarkdownRecords(projectRoot, "research/claims", ClaimSchema),
    evidenceLinks: await readEvidenceLinks(projectRoot),
    relationships: await readMarkdownRecords(projectRoot, "research/relationships", RelationshipSchema),
    watchpoints: await readMarkdownRecords(projectRoot, "research/watchpoints", WatchpointSchema),
    documents: [...documents.documents.values()],
    preparationIssues: [...documents.issues, ...facts.issues]
  };
}

function hashAssessment(assessment: Omit<ImpactAssessment, "outputHash">): string {
  return createHash("sha256").update(JSON.stringify(assessment)).digest("hex");
}

function materialityMax(left: ResearchChange["materiality"], right: ResearchChange["materiality"]): ResearchChange["materiality"] {
  const rank: Record<ResearchChange["materiality"], number> = { low: 0, medium: 1, high: 2, critical: 3 };
  return rank[left] >= rank[right] ? left : right;
}

function deterministicAssessment(delta: PreparedDelta, matcher: RuleMatcherResult): ImpactAssessment {
  const materiality = deriveMateriality({
    invalidationTriggered: matcher.materialityFloor === "critical",
    triggersWatchpoint: matcher.candidateWatchpointIds.length > 0,
    affectsActiveClaim: matcher.candidateClaimIds.length > 0,
    affectsKeyRelationship: matcher.matches.some((match) => match.kind === "relationship"),
    closesKeyGap: matcher.classification === "gap_closed"
  });
  const withoutHash: Omit<ImpactAssessment, "outputHash"> = {
    id: `assessment_${delta.id}`,
    deltaId: delta.id,
    assessor: {
      kind: "deterministic",
      schemaVersion: "impact-assessment.v1",
      rulesetVersion: "watchpoint-evidence.v1",
      methodVersion: "b-first-matcher.v1"
    },
    classification: matcher.classification ?? "uncertain",
    affectedClaimIds: matcher.candidateClaimIds,
    evidenceLinkIds: matcher.matches.filter((match) => match.kind === "evidence_link").map((match) => match.objectId),
    proposedMateriality: materialityMax(materiality.materiality, matcher.materialityFloor),
    rationale: `Deterministic B-first rules matched ${matcher.matches.length} trusted project relationship(s).`,
    followUpQuestions: matcher.unresolvedReasons
  };
  return ImpactAssessmentSchema.parse({ ...withoutHash, outputHash: hashAssessment(withoutHash) });
}

async function persistUnresolved(
  projectRoot: string,
  delta: PreparedDelta,
  reasons: string[],
  stage: "matching" | "assessment"
): Promise<RunUnresolvedDiagnostic> {
  const id = `unresolved_${delta.id}`;
  const path = join("changes", "unresolved", `${id}.md`);
  const record = {
    id,
    deltaId: delta.id,
    projectId: delta.projectId,
    runId: delta.runId,
    factIds: delta.factIds,
    sourceDocumentIds: delta.sourceDocumentIds,
    reasons: [...new Set(reasons)].filter(Boolean),
    status: "unresolved" as const,
    createdAt: new Date().toISOString()
  };
  if (record.reasons.length > 0) {
    try {
      await new UnresolvedStore({ root: projectRoot }).append(record, `# Unresolved Delta\n\n${record.reasons.map((reason) => `- ${reason}`).join("\n")}\n`);
    } catch (error) {
      if (!(error instanceof Error) || !/already exists|append-only/i.test(error.message)) throw error;
    }
  }
  return {
    deltaId: delta.id,
    stage,
    sourceDocumentId: delta.sourceDocumentIds[0],
    path,
    reason: record.reasons.join("; ")
  };
}

export interface CommitChangeRunInput {
  projectRoot: string;
  preparedRun: PreparedChangeRun;
  facts: Fact[];
  claims: Claim[];
  evidenceLinks: EvidenceLink[];
  relationships: Relationship[];
  watchpoints: Watchpoint[];
  documents: SourceDocument[];
  eventTypes?: ResearchEvent["type"][];
  relationshipIds?: string[];
  assessments?: unknown[];
}

export async function commitChangeRun(input: CommitChangeRunInput): Promise<{
  changes: ScannedResearchChange[];
  unresolved: RunUnresolvedDiagnostic[];
  diagnosticsPath: string;
}> {
  const changes: ScannedResearchChange[] = [];
  const unresolved: RunUnresolvedDiagnostic[] = [...input.preparedRun.unresolved];
  const suppliedAssessments = input.assessments ?? [];
  for (const delta of input.preparedRun.deltas) {
    const matcher = matchPreparedDelta({
      delta,
      facts: input.facts,
      claims: input.claims,
      evidenceLinks: input.evidenceLinks,
      relationships: input.relationships,
      relationshipIds: input.relationshipIds,
      eventTypes: input.eventTypes,
      watchpoints: input.watchpoints,
      documents: input.documents
    });
    const validationDelta = {
      ...delta,
      candidateClaimIds: matcher.candidateClaimIds,
      candidateWatchpointIds: matcher.candidateWatchpointIds,
      deterministicMatches: matcher.matches
    };
    const supplied = suppliedAssessments.find((assessment) =>
      assessment && typeof assessment === "object" && "deltaId" in assessment && assessment.deltaId === delta.id
    );
    const assessment = supplied ?? (matcher.matches.length > 0 ? deterministicAssessment(validationDelta, matcher) : undefined);
    if (matcher.unresolvedReasons.length > 0) {
      unresolved.push(await persistUnresolved(input.projectRoot, delta, matcher.unresolvedReasons, "matching"));
    }
    if (!assessment) continue;

    const validated = validateImpactAssessment({
      assessment,
      delta: validationDelta,
      facts: input.facts,
      claims: input.claims,
      evidenceLinks: input.evidenceLinks,
      documents: input.documents,
      materialityFloor: matcher.materialityFloor
    });
    if (!validated.accepted) {
      unresolved.push(await persistUnresolved(input.projectRoot, delta, validated.rejectionReasons, "assessment"));
      continue;
    }
    const parsedAssessment = ImpactAssessmentSchema.parse(assessment);
    const change = ResearchChangeSchema.parse({
      id: `change_${delta.id}`,
      baselineId: delta.baselineId,
      eventIds: [delta.id.replace(/^delta_/, "event_")],
      affectedClaimIds: parsedAssessment.affectedClaimIds,
      classification: parsedAssessment.classification,
      materiality: validated.finalMateriality,
      materialityReasons: [
        `deterministic materiality floor: ${validated.materialityFloor}`,
        ...matcher.matches.map((match) => match.reason),
        ...deriveMateriality({
          invalidationTriggered: matcher.materialityFloor === "critical",
          triggersWatchpoint: matcher.candidateWatchpointIds.length > 0,
          affectsActiveClaim: matcher.candidateClaimIds.length > 0,
          affectsKeyRelationship: matcher.matches.some((match) => match.kind === "relationship"),
          closesKeyGap: parsedAssessment.classification === "gap_closed"
        }).reasons
      ],
      evidenceLinks: parsedAssessment.evidenceLinkIds,
      status: "inbox",
      provenance: {
        assessmentId: parsedAssessment.id,
        deltaId: delta.id,
        assessor: parsedAssessment.assessor,
        ruleIds: matcher.matches.map((match) => match.objectId),
        inputHash: delta.inputHash
      }
    }) as ScannedResearchChange;
    change.inboxVisible = true;
    changes.push(change);
    await new MarkdownObjectStore({ root: input.projectRoot, directory: "changes/inbox", schema: ResearchChangeSchema }).write(
      change,
      `## Impact Assessment\n\n${parsedAssessment.rationale}\n\n## Provenance\n\n${JSON.stringify(change.provenance, null, 2)}\n`
    );
  }

  changes.sort((left, right) => left.id.localeCompare(right.id));
  const diagnosticsPath = join("changes", "runs", `${deltaRunId(input.preparedRun)}.json`);
  await mkdir(join(input.projectRoot, "changes", "runs"), { recursive: true });
  await writeFile(join(input.projectRoot, diagnosticsPath), `${JSON.stringify({
    preparedDiagnosticsPath: input.preparedRun.diagnosticsPath,
    changes: changes.map((change) => change.id),
    unresolved
  }, null, 2)}\n`, "utf8");
  return { changes, unresolved, diagnosticsPath };
}

function deltaRunId(preparedRun: PreparedChangeRun): string {
  return preparedRun.deltas[0]?.runId ?? preparedRun.diagnosticsPath.split(/[\\/]/).pop()?.replace(/\.prepare\.json$/, "") ?? "run_commit";
}

export async function scanChanges(input: {
  projectRoot: string;
  baselineId?: string;
  runId: string;
  assessments?: unknown[];
}): Promise<{ changes: ScannedResearchChange[]; unresolved: RunUnresolvedDiagnostic[]; diagnosticsPath: string }> {
  const preparedRun = await prepareChangeRun(input);
  const state = await readProjectState(input.projectRoot);
  return commitChangeRun({
    projectRoot: input.projectRoot,
    preparedRun,
    facts: state.facts,
    claims: state.claims,
    evidenceLinks: state.evidenceLinks,
    relationships: state.relationships,
    watchpoints: state.watchpoints,
    documents: state.documents,
    assessments: input.assessments
  });
}
