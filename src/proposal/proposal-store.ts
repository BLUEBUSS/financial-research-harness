import { rm } from "node:fs/promises";
import { ClaimSchema, UpdateProposalSchema, type Claim, type UpdateProposal } from "../domain/schemas.js";
import { BaselineStore } from "../storage/baseline-store.js";
import { MarkdownObjectStore } from "../storage/object-store.js";
import { transitionProposalStatus, type ProposalDecision } from "./state-machine.js";

const proposalDirectories = ["proposals/pending", "proposals/accepted", "proposals/rejected"] as const;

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
      const target = (await claims.read(current.object.targetObjectId)).object;
      const proposed = decision === "modify" ? input.modifiedAfter : ClaimSchema.parse(current.object.after);
      if (!proposed) throw new Error("modified proposal requires modifiedAfter");
      const updatedClaim = ClaimSchema.parse({
        ...proposed,
        id: target.id,
        version: target.version + 1,
        updatedAt: reviewedAt,
        userConfirmedAt: reviewedAt
      });
      const targetBody = (await claims.read(target.id)).body;
      await claims.write(updatedClaim, targetBody);
      next = { ...next, after: updatedClaim };
      await new BaselineStore({ root: this.input.root }).write(
        {
          id: `baseline_${current.object.id}`,
          projectId: this.input.projectId,
          acceptedAt: reviewedAt,
          claimVersions: { [updatedClaim.id]: updatedClaim.version },
          factIds: [],
          relationshipIds: [],
          watchpointIds: []
        },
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
