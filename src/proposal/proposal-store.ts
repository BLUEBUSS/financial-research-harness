import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ZodType } from "zod";
import {
  ClaimSchema,
  FactSchema,
  RelationshipSchema,
  UpdateProposalSchema,
  WatchpointSchema,
  type Baseline,
  type Claim,
  type UpdateProposal
} from "../domain/schemas.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { parseMarkdownObject } from "../storage/markdown-object.js";
import { withProjectStateMutex } from "../storage/project-state-coordinator.js";
import { transitionProposalStatus, type ProposalDecision } from "./state-machine.js";

const proposalDirectories = ["proposals/pending", "proposals/accepted", "proposals/rejected"] as const;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)])
    );
  }
  return value;
}

async function readObjectIds<T extends { id: string }>(root: string, directory: string, schema: ZodType<T>): Promise<string[]> {
  const directoryPath = join(root, directory);
  const entries = await readdir(directoryPath, { withFileTypes: true }).catch(() => []);
  const ids: string[] = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    ids.push(parseMarkdownObject(await readFile(join(directoryPath, entry.name), "utf8"), schema).object.id);
  }
  return ids.sort();
}

async function readProjectBaselineSnapshot(root: string, projectId: string, acceptedAt: string, id: string, claim: Claim): Promise<Baseline> {
  const claimEntries = await readdir(join(root, "research", "claims"), { withFileTypes: true }).catch(() => []);
  const claimVersions: Record<string, number> = {};
  for (const entry of claimEntries.filter((item) => item.isFile() && item.name.endsWith(".md"))) {
    const object = parseMarkdownObject(
      await readFile(join(root, "research", "claims", entry.name), "utf8"),
      ClaimSchema
    ).object;
    claimVersions[object.id] = object.version;
  }
  claimVersions[claim.id] = claim.version;

  const factIds: string[] = [];
  const documentEntries = await readdir(join(root, "extracted", "documents"), { withFileTypes: true }).catch(() => []);
  for (const entry of documentEntries.filter((item) => item.isDirectory())) {
    const facts = await readFile(join(root, "extracted", "documents", entry.name, "facts.jsonl"), "utf8").catch(() => "");
    for (const line of facts.split(/\r?\n/).filter(Boolean)) factIds.push(FactSchema.parse(JSON.parse(line)).id);
  }

  return {
    id,
    projectId,
    acceptedAt,
    claimVersions: Object.fromEntries(Object.entries(claimVersions).sort(([left], [right]) => left.localeCompare(right))),
    factIds: [...new Set(factIds)].sort(),
    relationshipIds: await readObjectIds(root, "research/relationships", RelationshipSchema),
    watchpointIds: await readObjectIds(root, "research/watchpoints", WatchpointSchema)
  };
}

export interface ProposalReviewInput {
  reviewedAt?: string;
  rationale?: string;
  modifiedAfter?: Claim;
}

export class ProposalStore {
  constructor(private readonly input: { root: string; projectId: string }) {}

  private store(directory: (typeof proposalDirectories)[number]): MarkdownObjectStore<UpdateProposal> {
    return new MarkdownObjectStore({ root: this.input.root, directory, schema: UpdateProposalSchema });
  }

  async create(proposal: UpdateProposal): Promise<UpdateProposal> {
    const validated = UpdateProposalSchema.parse({ ...proposal, status: "pending" });
    if (validated.targetObjectType !== "claim") throw new Error("v0.1 only supports Claim proposals");
    await this.store("proposals/pending").write(
      validated,
      `## Rationale\n\n${validated.rationale}\n\n## Evidence\n\n${validated.evidenceLinks.map((id) => "- " + id).join("\n")}\n`
    );
    return validated;
  }

  async read(id: string): Promise<{ object: UpdateProposal; body: string }> {
    for (const directory of proposalDirectories) {
      try {
        return await this.store(directory).read(id);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    throw new Error(`proposal not found: ${id}`);
  }

  async review(
    id: string,
    decision: Exclude<ProposalDecision, "reopen">,
    input: ProposalReviewInput = {}
  ): Promise<{ object: UpdateProposal; body: string }> {
    if (decision === "accept" || decision === "modify") {
      return withProjectStateMutex(this.input.root, () => this.reviewUnlocked(id, decision, input));
    }
    return this.reviewUnlocked(id, decision, input);
  }

  private async reviewUnlocked(
    id: string,
    decision: Exclude<ProposalDecision, "reopen">,
    input: ProposalReviewInput
  ): Promise<{ object: UpdateProposal; body: string }> {
    const current = await this.read(id);
    const nextStatus = transitionProposalStatus(current.object.status, decision);
    const reviewedAt = input.reviewedAt ?? new Date().toISOString();
    let next: UpdateProposal = UpdateProposalSchema.parse({
      ...current.object,
      status: nextStatus,
      reviewedAt
    });

    if (decision === "accept" || decision === "modify") {
      const claims = new MarkdownObjectStore({ root: this.input.root, directory: "research/claims", schema: ClaimSchema });
      if (current.object.targetObjectType !== "claim") throw new Error("v0.1 only supports Claim proposals");
      const storedTarget = await claims.read(current.object.targetObjectId);
      const target = storedTarget.object;
      const before = ClaimSchema.parse(current.object.before);
      if (before.id !== target.id || before.version !== target.version ||
        JSON.stringify(canonicalize(before)) !== JSON.stringify(canonicalize(target))) {
        throw new Error("stale proposal: target Claim changed since proposal creation");
      }
      const proposed = decision === "modify" ? input.modifiedAfter : ClaimSchema.parse(current.object.after);
      if (!proposed) throw new Error("modified proposal requires modifiedAfter");
      const updatedClaim = ClaimSchema.parse({
        ...proposed,
        id: target.id,
        version: target.version + 1,
        updatedAt: reviewedAt,
        userConfirmedAt: reviewedAt
      });
      await claims.write(updatedClaim, storedTarget.body);
      next = { ...next, after: updatedClaim };
      await new BaselineStore({ root: this.input.root }).writeAccepted(
        await readProjectBaselineSnapshot(
          this.input.root,
          this.input.projectId,
          reviewedAt,
          `baseline_${current.object.id}`,
          updatedClaim
        ),
        `# Accepted baseline\n\nCreated from ${current.object.id}.\n`
      );
    }

    const auditTrail = [
      ...(current.object.auditTrail ?? []),
      { decision, at: reviewedAt, ...(input.rationale ? { rationale: input.rationale } : {}) }
    ];
    next = UpdateProposalSchema.parse({ ...next, auditTrail });
    const directory = nextStatus === "rejected"
      ? "proposals/rejected"
      : nextStatus === "deferred"
        ? "proposals/pending"
        : "proposals/accepted";
    await this.store(directory).write(next, current.body);
    if (current.object.status === "pending" && nextStatus !== "deferred") {
      await rm(this.store("proposals/pending").pathFor(id), { force: true });
    }
    return { object: next, body: current.body };
  }

  async reopen(id: string): Promise<{ object: UpdateProposal; body: string }> {
    const current = await this.read(id);
    const reviewedAt = new Date().toISOString();
    const next = UpdateProposalSchema.parse({
      ...current.object,
      status: transitionProposalStatus(current.object.status, "reopen"),
      reviewedAt: undefined,
      auditTrail: [...(current.object.auditTrail ?? []), { decision: "reopen", at: reviewedAt }]
    });
    await this.store("proposals/pending").write(next, current.body);
    return { object: next, body: current.body };
  }
}
