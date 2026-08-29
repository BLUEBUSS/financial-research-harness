import type { UpdateProposal } from "../domain/types.js";

export type ProposalDecision = "accept" | "modify" | "reject" | "defer" | "reopen";

export function transitionProposalStatus(
  status: UpdateProposal["status"],
  decision: ProposalDecision
): UpdateProposal["status"] {
  if (status === "pending" && decision === "accept") return "accepted";
  if (status === "pending" && decision === "modify") return "modified";
  if (status === "pending" && decision === "reject") return "rejected";
  if (status === "pending" && decision === "defer") return "deferred";
  if (status === "deferred" && decision === "reopen") return "pending";
  throw new Error(`illegal proposal transition: ${status} -> ${decision}`);
}
