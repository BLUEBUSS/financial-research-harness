import { z } from "zod";
import { FactCandidateSchema, type FactCandidate } from "../domain/schemas.js";

const OutcomeSchema = z.enum(["accepted", "modified", "rejected", "deferred"]);
const CountMetricSchema = z.object({ numerator: z.number().int().nonnegative(), denominator: z.number().int().nonnegative(), ratio: z.number().min(0).max(1).nullable() }).strict();
const CandidateReviewMeasurementSchema = z.object({
  candidate: FactCandidateSchema,
  outcome: OutcomeSchema,
  reason: z.string().min(1),
  locatorResolved: z.boolean(),
  expected: z.object({ value: z.string().optional(), unit: z.string().optional(), period: z.string().optional(), subjectEntityId: z.string().optional() }).strict().optional()
}).strict();

export interface CandidateReviewMeasurement {
  candidate: FactCandidate;
  outcome: "accepted" | "modified" | "rejected" | "deferred";
  reason: string;
  locatorResolved: boolean;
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

export function buildFactCandidateQuality(input: { reviews: CandidateReviewMeasurement[]; parserCoverage: { expectedSlots: string[]; completedSlots: string[] }; explicitFailureCount: number }): FactCandidateQualityReport {
  const statusCounts = { accepted: 0, modified: 0, rejected: 0, deferred: 0 };
  const reasonDistribution: Record<string, number> = {};
  const reviews = input.reviews.map((review) => CandidateReviewMeasurementSchema.parse(review));
  const expectedSlots = input.parserCoverage.expectedSlots;
  const completedSlots = input.parserCoverage.completedSlots;
  if (new Set(expectedSlots).size !== expectedSlots.length || new Set(completedSlots).size !== completedSlots.length) throw new Error("duplicate parser coverage slot");
  if (completedSlots.some((slot) => !expectedSlots.includes(slot))) throw new Error("completed parser coverage slot is not expected");
  for (const review of reviews) {
    const outcome = review.outcome;
    statusCounts[outcome] += 1;
    const reason = review.reason.trim();
    reasonDistribution[reason] = (reasonDistribution[reason] ?? 0) + 1;
  }
  const precisionReviews = reviews.filter((review) => review.outcome !== "deferred");
  const report: FactCandidateQualityReport = {
    candidatePrecision: metric(precisionReviews.filter((review) => review.outcome === "accepted" || review.outcome === "modified").length, precisionReviews.length),
    locatorResolution: metric(reviews.filter((review) => review.locatorResolved).length, reviews.length),
    valueCorrectness: fieldMetric(reviews, "value"),
    unitCorrectness: fieldMetric(reviews, "unit"),
    periodCorrectness: fieldMetric(reviews, "period"),
    entityCorrectness: fieldMetric(reviews, "subjectEntityId"),
    parserCoverage: metric(completedSlots.length, expectedSlots.length),
    statusCounts,
    deferCount: statusCounts.deferred,
    reasonDistribution,
    explicitFailureCount: z.number().int().nonnegative().parse(input.explicitFailureCount)
  };
  return report;
}
