import type { CandidateStatus, CandidateReviewAction } from "../domain/schemas.js";

export function candidateTransition(from: CandidateStatus, to: Exclude<CandidateStatus, "pending_review">): boolean {
  if (from === "pending_review") return ["accepted", "modified", "rejected", "deferred"].includes(to);
  if (from === "deferred") return ["accepted", "modified", "rejected"].includes(to);
  return false;
}

export function actionStatus(action: CandidateReviewAction): Exclude<CandidateStatus, "pending_review"> {
  return action === "accept" ? "accepted" : action === "modify" ? "modified" : action === "reject" ? "rejected" : "deferred";
}
