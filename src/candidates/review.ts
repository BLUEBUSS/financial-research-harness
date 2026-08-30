import { CandidateReviewActionSchema, type CandidateStatus } from "../domain/schemas.js";

export function candidateTransition(from: CandidateStatus, to: Exclude<CandidateStatus, "pending_review">): boolean {
  if (from === "pending_review") return ["accepted", "modified", "rejected", "deferred"].includes(to);
  if (from === "deferred") return ["accepted", "modified", "rejected"].includes(to);
  return false;
}

export function actionStatus(action: unknown): Exclude<CandidateStatus, "pending_review"> {
  switch (CandidateReviewActionSchema.parse(action)) {
    case "accept": return "accepted";
    case "modify": return "modified";
    case "reject": return "rejected";
    case "defer": return "deferred";
  }
}
