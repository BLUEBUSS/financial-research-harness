export const PROJECT_KIND = "financial-research-project" as const;
export const PROJECT_VERSION = 1 as const;

export * from "./domain/index.js";

export {
  ReviewConsoleReadError,
  listCandidateSummaries,
  readBaselineCandidateView,
  readCandidateDetail,
  readProjectOverview,
  readRecentAuditEvents
} from "./local-api/project-read-model.js";
export type {
  AuditEventSummary,
  BaselineCandidateView,
  CandidateDetail,
  CandidatePage,
  CandidateSummary,
  ProjectOverview
} from "./local-api/contracts.js";
