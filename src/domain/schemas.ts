import { z } from "zod";

const nonEmptyString = z.string().min(1);
const nonBlankString = z.string().trim().min(1);
const safeId = nonEmptyString.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "must be a safe identifier");
const sha256Hash = z.string().regex(/^[0-9a-f]{64}$/i, "must be a SHA-256 hex digest");
export const CanonicalDecimalStringSchema = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/, "must be a canonical decimal string");
export const SafeIdentifierSchema = safeId;
export const PortableFileIdentifierSchema = safeId.refine(
  (value) => !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value),
  "must not use a Windows reserved device name"
);

export const SafeRelativePathSchema = nonEmptyString.refine(
  (value) => {
    if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(value)) return false;
    const segments = value.split(/[\\/]/);
    return segments.every((segment) => segment !== ".." && segment !== ".");
  },
  { message: "path must be a safe relative path" }
);

const isoLikeTimestamp = nonEmptyString;

function isJsonSafeValue(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (seen.has(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null && !Array.isArray(value)) return false;
  seen.add(value);
  const safe = Array.isArray(value)
    ? value.every((item) => isJsonSafeValue(item, seen))
    : Object.keys(value).every((key) => isJsonSafeValue((value as Record<string, unknown>)[key], seen));
  seen.delete(value);
  return safe;
}

export const JsonSafeValueSchema = z.custom<unknown>(isJsonSafeValue, "value must be JSON serializable");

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
export const WatchpointKindSchema = z.enum(["monitor", "risk", "catalyst", "invalidation", "data_gap"]);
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
export const ProposalTargetTypeSchema = z.literal("claim");
export const ProposalStatusSchema = z.enum([
  "pending",
  "accepted",
  "modified",
  "rejected",
  "deferred"
]);
export const ProposalDecisionSchema = z.enum(["accept", "modify", "reject", "defer", "reopen"]);
export const DeterministicMatchKindSchema = z.enum([
  "evidence_link",
  "watchpoint",
  "relationship",
  "source_lineage",
  "project_rule"
]);
export const AssessorKindSchema = z.enum(["deterministic", "codex_agent", "human_review"]);
export const EventIdSchema = safeId;

export const AssessorProvenanceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("codex_agent"),
    model: nonEmptyString,
    schemaVersion: nonEmptyString,
    promptVersion: nonEmptyString,
    rulesetVersion: nonEmptyString
  }),
  z.object({
    kind: z.literal("deterministic"),
    schemaVersion: nonEmptyString,
    rulesetVersion: nonEmptyString,
    methodVersion: nonEmptyString
  }),
  z.object({
    kind: z.literal("human_review"),
    schemaVersion: nonEmptyString,
    rulesetVersion: nonEmptyString,
    reviewerId: nonEmptyString,
    reviewReason: nonEmptyString
  })
]);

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

const ArtifactCommonSchema = {
  id: safeId,
  sourceDocumentId: safeId,
  sourceHash: sha256Hash,
  sourceClass: SourceClassSchema,
  parserName: nonEmptyString,
  parserVersion: safeId,
  warnings: z.array(nonEmptyString)
};

const TextBlockLocatorSchema = z.object({
  sourceHash: sha256Hash,
  section: nonEmptyString,
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().positive()
}).strict().refine((locator) => locator.charEnd > locator.charStart, { message: "character range must be addressable" });

const TableCellLocatorSchema = z.object({
  sourceHash: sha256Hash,
  table: nonEmptyString,
  row: nonEmptyString,
  column: nonEmptyString
}).strict();

export const XbrlContextScopeSchema = z.enum(["consolidated", "dimensional", "other"]);
export const XbrlDimensionSchema = z.object({
  kind: z.enum(["explicit", "typed"]),
  dimension: nonEmptyString.max(200),
  member: nonEmptyString.max(500)
}).strict();

const XbrlFactLocatorSchema = z.object({
  sourceHash: sha256Hash,
  concept: nonEmptyString,
  contextId: nonEmptyString,
  occurrence: z.number().int().positive(),
  contextScope: XbrlContextScopeSchema,
  dimensions: z.array(XbrlDimensionSchema)
}).strict();

const PdfPageLocatorSchema = z.object({
  sourceHash: sha256Hash,
  pageNumber: z.number().int().positive()
}).strict();

const ParsedArtifactVariantSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text_block"),
    ...ArtifactCommonSchema,
    normalizedText: nonEmptyString,
    locator: TextBlockLocatorSchema
  }).strict(),
  z.object({
    kind: z.literal("table_cell"),
    ...ArtifactCommonSchema,
    normalizedText: nonEmptyString,
    table: nonEmptyString,
    rowLabel: nonEmptyString,
    columnLabel: nonEmptyString,
    unit: nonEmptyString.optional(),
    period: nonEmptyString.optional(),
    locator: TableCellLocatorSchema
  }).strict(),
  z.object({
    kind: z.literal("xbrl_fact"),
    ...ArtifactCommonSchema,
    concept: nonEmptyString,
    label: nonEmptyString.optional(),
    normalizedValue: z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/, "must be a canonical decimal string"),
    sign: z.enum(["positive", "negative"]).optional(),
    scale: z.number().int().optional(),
    decimals: nonEmptyString.optional(),
    contextId: nonEmptyString,
    contextScope: XbrlContextScopeSchema,
    dimensions: z.array(XbrlDimensionSchema),
    unit: nonEmptyString.optional(),
    period: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("instant"), instant: nonEmptyString }).strict(),
      z.object({ kind: z.literal("start_end"), start: nonEmptyString, end: nonEmptyString }).strict()
    ]),
    locator: XbrlFactLocatorSchema
  }).strict(),
  z.object({
    kind: z.literal("pdf_page_text"),
    ...ArtifactCommonSchema,
    normalizedText: nonEmptyString,
    pageNumber: z.number().int().positive(),
    locator: PdfPageLocatorSchema
  }).strict()
]);

export const ParsedArtifactSchema = ParsedArtifactVariantSchema.superRefine((artifact, context) => {
  if (artifact.sourceHash !== artifact.locator.sourceHash) {
    context.addIssue({ code: "custom", path: ["locator", "sourceHash"], message: "locator source hash must match artifact source hash" });
  }
  if (artifact.kind === "table_cell" && (artifact.table !== artifact.locator.table || artifact.rowLabel !== artifact.locator.row || artifact.columnLabel !== artifact.locator.column)) {
    context.addIssue({ code: "custom", path: ["locator"], message: "table locator must match table, row, and column" });
  }
  if (artifact.kind === "xbrl_fact" && (artifact.concept !== artifact.locator.concept)) {
    context.addIssue({ code: "custom", path: ["locator"], message: "XBRL locator must match concept" });
  }
  if (artifact.kind === "xbrl_fact" && (artifact.contextScope !== artifact.locator.contextScope || JSON.stringify(artifact.dimensions) !== JSON.stringify(artifact.locator.dimensions))) {
    context.addIssue({ code: "custom", path: ["locator"], message: "XBRL locator must match context scope and dimensions" });
  }
  if (artifact.kind === "pdf_page_text" && artifact.pageNumber !== artifact.locator.pageNumber) {
    context.addIssue({ code: "custom", path: ["locator"], message: "PDF locator must match page number" });
  }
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

export const CandidateRiskTierSchema = z.enum(["low", "medium", "high"]);
export const CandidateStatusSchema = z.enum(["pending_review", "accepted", "modified", "rejected", "deferred"]);
export const CandidateTypeSchema = z.enum(["structured", "narrative"]);

export const FactCandidateSchema = z.object({
  kind: z.literal("fact_candidate"),
  id: safeId,
  version: z.number().int().positive(),
  candidateType: CandidateTypeSchema,
  riskTier: CandidateRiskTierSchema,
  status: CandidateStatusSchema,
  subjectEntityId: safeId.optional(),
  predicate: nonEmptyString,
  value: nonEmptyString,
  unit: nonEmptyString.optional(),
  period: nonEmptyString.optional(),
  excerpt: z.string().min(1).max(600).optional(),
  sourceClass: SourceClassSchema,
  sourceArtifactIds: z.array(safeId).length(1),
  provenance: z.array(z.object({
    artifactId: safeId,
    sourceDocumentId: safeId,
    sourceHash: sha256Hash,
    sourceClass: SourceClassSchema,
    locator: z.record(z.string(), JsonSafeValueSchema),
    parserName: nonEmptyString,
    parserVersion: safeId
  }).strict()).length(1),
  ruleId: safeId,
  inputHash: sha256Hash,
  conflictGroupId: safeId.optional(),
  profileId: safeId,
  profileHash: sha256Hash,
  ruleHash: sha256Hash,
  matchedKeyword: nonEmptyString.optional(),
  matchedOffset: z.number().int().nonnegative().optional(),
  promotedFactId: safeId.optional()
}).strict();

export const CandidateReviewActionSchema = z.enum(["accept", "modify", "reject", "defer"]);
export const CandidateReviewEventSchema = z.object({
  kind: z.literal("candidate_review_event"),
  id: safeId,
  candidateId: safeId,
  candidateVersion: z.number().int().positive(),
  candidateHash: sha256Hash,
  action: CandidateReviewActionSchema,
  reviewer: nonEmptyString,
  reason: nonEmptyString,
  reviewedAt: isoLikeTimestamp,
  before: FactCandidateSchema,
  after: FactCandidateSchema
}).strict();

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

function requireUniqueIds(
  values: string[],
  context: z.RefinementCtx,
  path: PropertyKey[],
  label: string
): void {
  if (new Set(values).size !== values.length) {
    context.addIssue({ code: "custom", path, message: `${label} contains duplicate identifiers` });
  }
}

export const BaselineCandidateSnapshotSchema = z.object({
  id: PortableFileIdentifierSchema,
  projectId: safeId,
  status: z.literal("candidate"),
  builtAt: isoLikeTimestamp,
  claimVersions: z.record(PortableFileIdentifierSchema, z.number().int().positive()),
  factIds: z.array(safeId),
  relationshipIds: z.array(safeId),
  watchpointIds: z.array(safeId),
  contentBindings: z.object({
    claims: z.record(PortableFileIdentifierSchema, sha256Hash),
    facts: z.record(safeId, sha256Hash),
    relationships: z.record(safeId, sha256Hash),
    watchpoints: z.record(safeId, sha256Hash)
  }).strict(),
  candidatePath: SafeRelativePathSchema
}).strict().superRefine((candidate, context) => {
  if (candidate.candidatePath !== `.research/baseline-candidates/${candidate.id}.json`) {
    context.addIssue({ code: "custom", path: ["candidatePath"], message: "candidate path must match candidate id" });
  }
  requireUniqueIds(candidate.factIds, context, ["factIds"], "factIds");
  requireUniqueIds(candidate.relationshipIds, context, ["relationshipIds"], "relationshipIds");
  requireUniqueIds(candidate.watchpointIds, context, ["watchpointIds"], "watchpointIds");
  const requireMatchingKeySet = (ids: string[], bindings: Record<string, string>, path: PropertyKey[], label: string) => {
    const expected = [...ids].sort();
    const actual = Object.keys(bindings).sort();
    if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
      context.addIssue({ code: "custom", path, message: `${label} content binding key set must exactly match its snapshot IDs` });
    }
  };
  requireMatchingKeySet(Object.keys(candidate.claimVersions), candidate.contentBindings.claims, ["contentBindings", "claims"], "Claim");
  requireMatchingKeySet(candidate.factIds, candidate.contentBindings.facts, ["contentBindings", "facts"], "Fact");
  requireMatchingKeySet(candidate.relationshipIds, candidate.contentBindings.relationships, ["contentBindings", "relationships"], "Relationship");
  requireMatchingKeySet(candidate.watchpointIds, candidate.contentBindings.watchpoints, ["contentBindings", "watchpoints"], "Watchpoint");
});

export const BaselineCandidateSchema = BaselineCandidateSnapshotSchema.safeExtend({
  candidateHash: sha256Hash
}).strict();

export const LegacyBaselineCandidateSnapshotSchema = z.object({
  id: PortableFileIdentifierSchema,
  projectId: safeId,
  status: z.literal("candidate"),
  builtAt: isoLikeTimestamp,
  claimVersions: z.record(PortableFileIdentifierSchema, z.number().int().positive()),
  factIds: z.array(safeId),
  relationshipIds: z.array(safeId),
  watchpointIds: z.array(safeId),
  candidatePath: SafeRelativePathSchema
}).strict().superRefine((candidate, context) => {
  requireUniqueIds(candidate.factIds, context, ["factIds"], "factIds");
  requireUniqueIds(candidate.relationshipIds, context, ["relationshipIds"], "relationshipIds");
  requireUniqueIds(candidate.watchpointIds, context, ["watchpointIds"], "watchpointIds");
});

const InitialBaselineApprovalProjectIdSchema = safeId.refine(
  (value) => value.length <= 128,
  "initial baseline approval project ID must be at most 128 characters"
);

const InitialBaselineApprovalPortableIdSchema = PortableFileIdentifierSchema.refine(
  (value) => value.length <= 128,
  "initial baseline approval ID must be at most 128 characters"
);

export const InitialBaselineClaimApprovalSchema = z.object({
  claimId: InitialBaselineApprovalPortableIdSchema,
  expectedVersion: z.number().int().positive(),
  expectedClaimHash: sha256Hash,
  expectedEvidenceStrength: EvidenceStrengthSchema
}).strict();

export const InitialBaselineApprovalFieldsSchema = z.object({
  candidateId: InitialBaselineApprovalPortableIdSchema,
  expectedCandidateHash: sha256Hash,
  claimApprovals: z.array(InitialBaselineClaimApprovalSchema).min(1).max(100),
  reviewer: nonBlankString.max(128),
  reason: nonBlankString.max(2000)
}).strict();

export const InitialBaselineApprovalRequestSchema = z.object({
  kind: z.literal("initial_baseline_approval_request"),
  projectId: InitialBaselineApprovalProjectIdSchema,
  ...InitialBaselineApprovalFieldsSchema.shape
}).strict().superRefine((request, context) => {
  requireUniqueIds(request.claimApprovals.map((approval) => approval.claimId), context, ["claimApprovals"], "claim approvals");
});

export const InitialBaselineClaimTransitionSchema = z.object({
  claimId: PortableFileIdentifierSchema,
  beforeVersion: z.number().int().positive(),
  afterVersion: z.number().int().positive(),
  beforeStatus: z.literal("draft"),
  afterStatus: z.literal("active"),
  beforeHash: sha256Hash,
  afterHash: sha256Hash,
  beforeEvidenceStrength: EvidenceStrengthSchema,
  afterEvidenceStrength: EvidenceStrengthSchema
}).strict().superRefine((transition, context) => {
  if (transition.afterVersion !== transition.beforeVersion + 1) {
    context.addIssue({ code: "custom", path: ["afterVersion"], message: "Claim version must increment exactly once" });
  }
  if (transition.beforeHash === transition.afterHash) {
    context.addIssue({ code: "custom", path: ["afterHash"], message: "Claim hash must change during initial activation" });
  }
  if (transition.afterEvidenceStrength !== transition.beforeEvidenceStrength) {
    context.addIssue({ code: "custom", path: ["afterEvidenceStrength"], message: "initial activation must preserve Claim evidence strength" });
  }
});

export const InitialBaselineApprovalAuditSchema = z.object({
  kind: z.literal("initial_baseline_approval_audit"),
  id: safeId,
  projectId: safeId,
  candidateId: PortableFileIdentifierSchema,
  candidateHash: sha256Hash,
  claimTransitions: z.array(InitialBaselineClaimTransitionSchema).min(1),
  reviewer: nonBlankString,
  reason: nonBlankString,
  approvedAt: isoLikeTimestamp
}).strict().superRefine((audit, context) => {
  requireUniqueIds(audit.claimTransitions.map((transition) => transition.claimId), context, ["claimTransitions"], "Claim transitions");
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
  kind: WatchpointKindSchema.optional(),
  match: z
    .object({
      entityIds: z.array(safeId).min(1).optional(),
      predicates: z.array(nonEmptyString).min(1).optional(),
      eventTypes: z.array(EventTypeSchema).min(1).optional(),
      relationshipIds: z.array(safeId).min(1).optional()
    })
    .strict()
    .refine((match) => Object.values(match).some((values) => values !== undefined && values.length > 0), {
      message: "watchpoint match must contain at least one criterion"
    })
    .optional(),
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
  status: ChangeStatusSchema,
  provenance: z.object({
    assessmentId: safeId,
    deltaId: safeId,
    assessor: AssessorProvenanceSchema,
    ruleIds: z.array(safeId).min(1),
    inputHash: sha256Hash
  }).optional()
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

export const DeterministicMatchSchema = z.object({
  kind: DeterministicMatchKindSchema,
  objectId: safeId,
  factIds: z.array(safeId),
  claimIds: z.array(safeId).optional(),
  watchpointIds: z.array(safeId).optional(),
  relationshipIds: z.array(safeId).optional(),
  reason: nonEmptyString,
  materialityFloor: MaterialitySchema.optional()
});

export const PreparedDeltaSchema = z.object({
  id: safeId,
  projectId: safeId,
  runId: safeId,
  baselineId: safeId,
  eventIds: z.array(EventIdSchema),
  factIds: z.array(safeId),
  sourceDocumentIds: z.array(safeId),
  entityIds: z.array(safeId),
  predicates: z.array(nonEmptyString),
  conflictGroupIds: z.array(safeId),
  candidateClaimIds: z.array(safeId),
  candidateWatchpointIds: z.array(safeId),
  deterministicMatches: z.array(DeterministicMatchSchema),
  unresolvedReasons: z.array(nonEmptyString),
  inputHash: sha256Hash
});

export const NewClaimCandidateSchema = z.object({
  title: nonEmptyString,
  statement: nonEmptyString,
  reason: nonEmptyString
});

export const ImpactAssessmentSchema = z.object({
  id: safeId,
  deltaId: safeId,
  deltaInputHash: sha256Hash,
  assessor: AssessorProvenanceSchema,
  classification: ChangeClassificationSchema,
  affectedClaimIds: z.array(safeId),
  evidenceLinkIds: z.array(safeId),
  proposedMateriality: MaterialitySchema,
  rationale: nonEmptyString,
  followUpQuestions: z.array(nonEmptyString),
  newClaimCandidate: NewClaimCandidateSchema.optional(),
  outputHash: sha256Hash
}).strict();

export const ValidatorResultSchema = z.object({
  name: nonEmptyString,
  accepted: z.boolean(),
  reason: nonEmptyString.optional()
});

export const ValidatedImpactSchema = z.object({
  assessmentId: safeId,
  deltaId: safeId,
  materialityFloor: MaterialitySchema,
  finalMateriality: MaterialitySchema,
  validatorResults: z.array(ValidatorResultSchema),
  accepted: z.boolean(),
  rejectionReasons: z.array(nonEmptyString)
});

export type ResearchProject = z.infer<typeof ResearchProjectSchema>;
export type Entity = z.infer<typeof EntitySchema>;
export type InstrumentIdentity = z.infer<typeof InstrumentIdentitySchema>;
export type SourceDocument = z.infer<typeof SourceDocumentSchema>;
export type ParsedArtifact = z.infer<typeof ParsedArtifactSchema>;
export type XbrlContextScope = z.infer<typeof XbrlContextScopeSchema>;
export type XbrlDimension = z.infer<typeof XbrlDimensionSchema>;
export type Fact = z.infer<typeof FactSchema>;
export type CandidateRiskTier = z.infer<typeof CandidateRiskTierSchema>;
export type CandidateStatus = z.infer<typeof CandidateStatusSchema>;
export type CandidateType = z.infer<typeof CandidateTypeSchema>;
export type FactCandidate = z.infer<typeof FactCandidateSchema>;
export type CandidateReviewAction = z.infer<typeof CandidateReviewActionSchema>;
export type CandidateReviewEvent = z.infer<typeof CandidateReviewEventSchema>;
export type Claim = z.infer<typeof ClaimSchema>;
export type BaselineCandidate = z.infer<typeof BaselineCandidateSchema>;
export type LegacyBaselineCandidateSnapshot = z.infer<typeof LegacyBaselineCandidateSnapshotSchema>;
export type InitialBaselineClaimApproval = z.infer<typeof InitialBaselineClaimApprovalSchema>;
export type InitialBaselineApprovalRequest = z.infer<typeof InitialBaselineApprovalRequestSchema>;
export type InitialBaselineClaimTransition = z.infer<typeof InitialBaselineClaimTransitionSchema>;
export type InitialBaselineApprovalAudit = z.infer<typeof InitialBaselineApprovalAuditSchema>;
export type EvidenceLink = z.infer<typeof EvidenceLinkSchema>;
export type Relationship = z.infer<typeof RelationshipSchema>;
export type ResearchEvent = z.infer<typeof ResearchEventSchema>;
export type Watchpoint = z.infer<typeof WatchpointSchema>;
export type ResearchChange = z.infer<typeof ResearchChangeSchema>;
export type UpdateProposal = z.infer<typeof UpdateProposalSchema>;
export type Baseline = z.infer<typeof BaselineSchema>;
export type ChangeClassification = z.infer<typeof ChangeClassificationSchema>;
export type PreparedDelta = z.infer<typeof PreparedDeltaSchema>;
export type ImpactAssessment = z.infer<typeof ImpactAssessmentSchema>;
export type ValidatedImpact = z.infer<typeof ValidatedImpactSchema>;
