import { z } from "zod";

const nonEmptyString = z.string().min(1);

export const SafeRelativePathSchema = nonEmptyString.refine(
  (value) => {
    if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(value)) return false;
    const segments = value.split(/[\\/]/);
    return segments.every((segment) => segment !== ".." && segment !== ".");
  },
  { message: "path must be a safe relative path" }
);

const isoLikeTimestamp = nonEmptyString;

export const ProjectStatusSchema = z.enum(["active", "paused", "archived"]);
export const EntityTypeSchema = z.enum([
  "company",
  "security",
  "product",
  "technology",
  "market",
  "policy_body"
]);
export const InstrumentAssetClassSchema = z.enum([
  "equity",
  "etf",
  "fund",
  "bond",
  "option",
  "future",
  "other"
]);
export const SourceClassSchema = z.enum([
  "primary",
  "verified_external",
  "external_signal",
  "user_material"
]);
export const ParseStatusSchema = z.enum(["pending", "parsed", "partial", "failed"]);
export const ExtractionStatusSchema = z.enum(["extracted", "reviewed", "corrected"]);
export const ClaimStatusSchema = z.enum([
  "draft",
  "active",
  "challenged",
  "invalidated",
  "archived"
]);
export const EvidenceStrengthSchema = z.enum([
  "insufficient",
  "weak",
  "moderate",
  "strong",
  "conflicted"
]);
export const UserConvictionSchema = z.enum(["low", "medium", "high"]);
export const ChallengeStatusSchema = z.enum(["not_needed", "recommended", "completed"]);
export const EvidenceStanceSchema = z.enum(["supports", "opposes", "context", "uncertain"]);
export const FreshnessSchema = z.enum(["current", "stale", "unknown"]);
export const RelationshipTypeSchema = z.enum([
  "customer",
  "supplier",
  "competitor",
  "partner",
  "depends_on",
  "exposed_to"
]);
export const RelationshipStatusSchema = z.enum([
  "signal",
  "verified_external",
  "primary_verified",
  "disputed"
]);
export const EventTypeSchema = z.enum([
  "filing",
  "earnings",
  "guidance",
  "capacity",
  "customer_capex",
  "product",
  "policy",
  "other"
]);
export const EventStatusSchema = z.enum(["signal", "verified", "conflicted"]);
export const WatchpointStatusSchema = z.enum(["active", "triggered", "resolved", "archived"]);
export const ChangeClassificationSchema = z.enum([
  "strengthen",
  "weaken",
  "invalidate",
  "no_material_impact",
  "uncertain",
  "new_claim",
  "gap_closed"
]);
export const MaterialitySchema = z.enum(["low", "medium", "high", "critical"]);
export const ChangeStatusSchema = z.enum([
  "inbox",
  "reviewed",
  "dismissed",
  "investigating",
  "proposed"
]);
export const ProposalTargetTypeSchema = z.enum([
  "claim",
  "relationship",
  "watchpoint",
  "project_state"
]);
export const ProposalStatusSchema = z.enum([
  "pending",
  "accepted",
  "modified",
  "rejected",
  "deferred"
]);
export const ProposalDecisionSchema = z.enum(["accept", "modify", "reject", "defer", "reopen"]);

export const InstrumentIdentitySchema = z.object({
  assetClass: InstrumentAssetClassSchema,
  symbol: nonEmptyString,
  venue: nonEmptyString,
  currency: nonEmptyString,
  stableId: nonEmptyString
});

export const ResearchProjectSchema = z.object({
  id: nonEmptyString,
  name: nonEmptyString,
  profile: z.literal("company"),
  primaryEntityId: nonEmptyString,
  status: ProjectStatusSchema,
  acceptedBaselineId: nonEmptyString.optional(),
  createdAt: isoLikeTimestamp,
  updatedAt: isoLikeTimestamp
});

export const EntitySchema = z.object({
  id: nonEmptyString,
  type: EntityTypeSchema,
  name: nonEmptyString,
  aliases: z.array(nonEmptyString),
  identifiers: z.record(z.string(), nonEmptyString),
  instrumentIdentity: InstrumentIdentitySchema.optional()
});

export const SourceDocumentSchema = z.object({
  id: nonEmptyString,
  title: nonEmptyString,
  sourceClass: SourceClassSchema,
  publisher: nonEmptyString,
  sourceUrl: z.string().url().optional(),
  publishedAt: isoLikeTimestamp.optional(),
  observedAt: isoLikeTimestamp,
  effectivePeriod: nonEmptyString.optional(),
  originalPath: SafeRelativePathSchema,
  extractedPath: SafeRelativePathSchema.optional(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/i),
  upstreamSourceId: nonEmptyString.optional(),
  parseStatus: ParseStatusSchema
});

export const FactSchema = z.object({
  id: nonEmptyString,
  subjectEntityId: nonEmptyString,
  predicate: nonEmptyString,
  value: z.unknown(),
  unit: nonEmptyString.optional(),
  period: nonEmptyString.optional(),
  asOf: isoLikeTimestamp.optional(),
  sourceDocumentId: nonEmptyString,
  sourceLocator: nonEmptyString,
  extractionStatus: ExtractionStatusSchema,
  conflictGroupId: nonEmptyString.optional()
});

export const ClaimSchema = z.object({
  id: nonEmptyString,
  title: nonEmptyString,
  statement: nonEmptyString,
  horizon: nonEmptyString.optional(),
  status: ClaimStatusSchema,
  evidenceStrength: EvidenceStrengthSchema,
  userConviction: UserConvictionSchema.optional(),
  convictionReason: nonEmptyString.optional(),
  evidenceLinks: z.array(nonEmptyString),
  counterEvidence: z.array(nonEmptyString).optional(),
  risks: z.array(nonEmptyString),
  catalysts: z.array(nonEmptyString),
  invalidationConditions: z.array(nonEmptyString),
  openQuestions: z.array(nonEmptyString),
  challengeStatus: ChallengeStatusSchema.optional(),
  userConfirmedAt: isoLikeTimestamp.optional(),
  version: z.number().int().positive(),
  updatedAt: isoLikeTimestamp
});

export const EvidenceLinkSchema = z.object({
  id: nonEmptyString,
  claimId: nonEmptyString,
  factId: nonEmptyString.optional(),
  sourceDocumentId: nonEmptyString,
  stance: EvidenceStanceSchema,
  sourceLocator: nonEmptyString,
  relevanceReason: nonEmptyString,
  freshness: FreshnessSchema
});

export const RelationshipSchema = z.object({
  id: nonEmptyString,
  fromEntityId: nonEmptyString,
  toEntityId: nonEmptyString,
  type: RelationshipTypeSchema,
  status: RelationshipStatusSchema,
  validFrom: isoLikeTimestamp.optional(),
  validTo: isoLikeTimestamp.optional(),
  evidenceLinks: z.array(nonEmptyString)
});

export const ResearchEventSchema = z.object({
  id: nonEmptyString,
  type: EventTypeSchema,
  title: nonEmptyString,
  occurredAt: isoLikeTimestamp.optional(),
  observedAt: isoLikeTimestamp,
  entityIds: z.array(nonEmptyString),
  sourceDocumentIds: z.array(nonEmptyString),
  status: EventStatusSchema
});

export const WatchpointSchema = z.object({
  id: nonEmptyString,
  title: nonEmptyString,
  description: nonEmptyString,
  relatedClaimIds: z.array(nonEmptyString),
  triggerRule: nonEmptyString.optional(),
  status: WatchpointStatusSchema
});

export const ResearchChangeSchema = z.object({
  id: nonEmptyString,
  baselineId: nonEmptyString,
  eventIds: z.array(nonEmptyString),
  affectedClaimIds: z.array(nonEmptyString),
  classification: ChangeClassificationSchema,
  materiality: MaterialitySchema,
  materialityReasons: z.array(nonEmptyString),
  evidenceLinks: z.array(nonEmptyString),
  status: ChangeStatusSchema
});

export const UpdateProposalSchema = z.object({
  id: nonEmptyString,
  changeId: nonEmptyString,
  targetObjectType: ProposalTargetTypeSchema,
  targetObjectId: nonEmptyString,
  before: z.unknown(),
  after: z.unknown(),
  rationale: nonEmptyString,
  evidenceLinks: z.array(nonEmptyString),
  status: ProposalStatusSchema,
  reviewedAt: isoLikeTimestamp.optional(),
  auditTrail: z
    .array(
      z.object({
        decision: ProposalDecisionSchema,
        at: isoLikeTimestamp,
        rationale: nonEmptyString.optional()
      })
    )
    .optional()
});

export const BaselineSchema = z.object({
  id: nonEmptyString,
  projectId: nonEmptyString,
  acceptedAt: isoLikeTimestamp,
  claimVersions: z.record(z.string(), z.number().int().positive()),
  factIds: z.array(nonEmptyString),
  relationshipIds: z.array(nonEmptyString),
  watchpointIds: z.array(nonEmptyString)
});

export type ResearchProject = z.infer<typeof ResearchProjectSchema>;
export type Entity = z.infer<typeof EntitySchema>;
export type InstrumentIdentity = z.infer<typeof InstrumentIdentitySchema>;
export type SourceDocument = z.infer<typeof SourceDocumentSchema>;
export type Fact = z.infer<typeof FactSchema>;
export type Claim = z.infer<typeof ClaimSchema>;
export type EvidenceLink = z.infer<typeof EvidenceLinkSchema>;
export type Relationship = z.infer<typeof RelationshipSchema>;
export type ResearchEvent = z.infer<typeof ResearchEventSchema>;
export type Watchpoint = z.infer<typeof WatchpointSchema>;
export type ResearchChange = z.infer<typeof ResearchChangeSchema>;
export type UpdateProposal = z.infer<typeof UpdateProposalSchema>;
export type Baseline = z.infer<typeof BaselineSchema>;
export type ChangeClassification = z.infer<typeof ChangeClassificationSchema>;
