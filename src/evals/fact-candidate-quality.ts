import { z } from "zod";
import { FactCandidateSchema, type FactCandidate } from "../domain/schemas.js";

const OutcomeSchema = z.enum(["accepted", "modified", "rejected", "deferred"]);
const CountMetricSchema = z.object({ numerator: z.number().int().nonnegative(), denominator: z.number().int().nonnegative(), ratio: z.number().min(0).max(1).nullable() }).strict();

export interface CandidateReviewMeasurement {
  candidate: FactCandidate;
  outcome: "accepted" | "modified" | "rejected" | "deferred";
  reason: string;
  expected?: { value?: string; unit?: string; period?: string; subjectEntityId?: string };
}

export interface FactCandidateQualityReport {
  candidatePrecision: z.infer<typeof CountMetricSchema>;
  locatorResolution: z.infer<typeof CountMetricSchema>;
  valueCorrectness: z.infer<typeof CountMetricSchema>;
  unitCorrectness: z.infer<typeof CountMetricSchema>;
  periodCorrectness: z.infer<typeof CountMetricSchema>;
  entityCorrectness: z.infer<typeof CountMetricSchema>;
  parserCoverage: z.infer<typeof CountMetricSchema>;
  statusCounts: Record<"accepted" | "modified" | "rejected" | "deferred", number>;
  deferCount: number;
  reasonDistribution: Record<string, number>;
  explicitFailureCount: number;
}

function metric(numerator: number, denominator: number): z.infer<typeof CountMetricSchema> {
  return { numerator, denominator, ratio: denominator === 0 ? null : numerator / denominator };
}

function fieldMetric(reviews: CandidateReviewMeasurement[], field: "value" | "unit" | "period" | "subjectEntityId"): z.infer<typeof CountMetricSchema> {
  const comparable = reviews.filter((review) => review.expected?.[field] !== undefined);
  return metric(comparable.filter((review) => review.candidate[field === "subjectEntityId" ? "subjectEntityId" : field] === review.expected?.[field]).length, comparable.length);
}

export function buildFactCandidateQuality(input: { reviews: CandidateReviewMeasurement[]; parserCoverage: { parsed: number; expected: number }; explicitFailureCount: number }): FactCandidateQualityReport {
  const statusCounts = { accepted: 0, modified: 0, rejected: 0, deferred: 0 };
  const reasonDistribution: Record<string, number> = {};
  for (const review of input.reviews) {
    FactCandidateSchema.parse(review.candidate);
    const outcome = OutcomeSchema.parse(review.outcome);
    statusCounts[outcome] += 1;
    const reason = review.reason.trim();
    if (!reason) throw new Error("review reason is required for quality measurement");
    reasonDistribution[reason] = (reasonDistribution[reason] ?? 0) + 1;
  }
  const precisionReviews = input.reviews.filter((review) => review.outcome !== "deferred");
  const report: FactCandidateQualityReport = {
    candidatePrecision: metric(precisionReviews.filter((review) => review.outcome === "accepted" || review.outcome === "modified").length, precisionReviews.length),
    locatorResolution: metric(input.reviews.filter((review) => review.candidate.provenance.length > 0 && review.candidate.provenance.every((provenance) => provenance.sourceHash === review.candidate.provenance[0]?.sourceHash)).length, input.reviews.length),
    valueCorrectness: fieldMetric(input.reviews, "value"),
    unitCorrectness: fieldMetric(input.reviews, "unit"),
    periodCorrectness: fieldMetric(input.reviews, "period"),
    entityCorrectness: fieldMetric(input.reviews, "subjectEntityId"),
    parserCoverage: metric(input.parserCoverage.parsed, input.parserCoverage.expected),
    statusCounts,
    deferCount: statusCounts.deferred,
    reasonDistribution,
    explicitFailureCount: z.number().int().nonnegative().parse(input.explicitFailureCount)
  };
  return report;
}
