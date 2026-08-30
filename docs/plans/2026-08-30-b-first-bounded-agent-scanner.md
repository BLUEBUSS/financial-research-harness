# B-First Bounded Agent Scanner Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace fixture-prelabeled change scanning with a company-generic deterministic delta and Watchpoint/rule eligibility layer, plus a validated structured Codex assessment path for bounded or unresolved deltas.

**Architecture:** Split scanning into prepare, deterministic match, unresolved persistence, structured assessment validation, and commit. Research Core remains model-free; the Codex Skill supplies optional typed assessments, while MCP enforces source policy, citations, conflicts, materiality floors, provenance, and confirmation-gated durable writes.

**Tech Stack:** TypeScript ESM, Zod, YAML/Markdown filesystem state, Vitest, existing Research Core MCP and CLI.

---

## Scope

Implement only scanner impact assessment. Do not add a custom UI, cloud runtime, live scheduler, K-line, Codex Core changes, or real historical source download/parse E2E.

Use `@superpowers:test-driven-development` for every behavior change and `@superpowers:verification-before-completion` before reporting completion.

### Task 1: Define prepared delta, rule match, unresolved, and assessor schemas

**Files:**

- Modify: `src/domain/schemas.ts`
- Modify: `src/domain/types.ts`
- Modify: `src/domain/schemas.test.ts`

**Step 1: Write failing schema tests**

Add tests requiring these objects:

```ts
PreparedDelta {
  id, projectId, runId, baselineId,
  factIds, sourceDocumentIds, entityIds, predicates,
  conflictGroupIds, candidateClaimIds, candidateWatchpointIds,
  deterministicMatches, unresolvedReasons, inputHash
}

ImpactAssessment {
  id, deltaId,
  assessor: { kind, model?, schemaVersion, promptVersion?, rulesetVersion },
  classification, affectedClaimIds, evidenceLinkIds,
  proposedMateriality, rationale, followUpQuestions,
  newClaimCandidate?, outputHash
}

ValidatedImpact {
  assessmentId, deltaId, materialityFloor, finalMateriality,
  validatorResults, accepted, rejectionReasons
}
```

Require assessor provenance and safe ids. Reject unknown classification, missing rationale, empty provenance, and invalid hashes.

**Step 2: Verify RED**

Run:

```powershell
corepack pnpm test -- src/domain/schemas.test.ts
```

Expected: FAIL because the new schemas do not exist.

**Step 3: Implement minimal schemas and exports**

Keep the schemas company-generic. Do not add security symbols or company-specific predicates.

**Step 4: Verify GREEN**

```powershell
corepack pnpm test -- src/domain/schemas.test.ts
corepack pnpm typecheck
```

**Step 5: Commit**

```powershell
git add src/domain
git commit -m "feat: define scanner impact contracts"
```

### Task 2: Add structured Watchpoint match criteria

**Files:**

- Modify: `src/domain/schemas.ts`
- Modify: `src/domain/schemas.test.ts`
- Modify: `docs/design/2026-08-29-research-project-protocol.md`

**Step 1: Write failing Watchpoint tests**

Add optional company-generic criteria:

```ts
match: {
  entityIds?: string[];
  predicates?: string[];
  eventTypes?: string[];
  relationshipIds?: string[];
}
kind?: "monitor" | "risk" | "catalyst" | "invalidation" | "data_gap";
```

Reject empty `match`, unsafe values, and arbitrary executable expressions. Preserve compatibility for existing Watchpoints without structured criteria.

**Step 2: Verify RED, implement, then verify GREEN**

```powershell
corepack pnpm test -- src/domain/schemas.test.ts
```

**Step 3: Update the protocol document and commit**

```powershell
git add src/domain docs/design/2026-08-29-research-project-protocol.md
git commit -m "feat: add generic watchpoint match criteria"
```

### Task 3: Prepare deterministic deltas without fixture answer fields

**Files:**

- Create: `src/change/prepare-deltas.ts`
- Create: `src/change/prepare-deltas.test.ts`
- Modify: `src/change/scanner.ts`
- Modify: `fixtures/nvda/minimal/new-facts.jsonl`
- Modify: `fixtures/nvda/minimal/expected-changes.json`

**Step 1: Remove production answer fields from input fixture**

`new-facts.jsonl` must not contain `affectedClaimIds`, `classificationHint`, `materialityHint`, or `evidenceLinkIds`. Keep expected Claim links and classifications only in `expected-changes.json`.

**Step 2: Write failing delta tests**

Verify preparation:

- compares against `manifest.acceptedBaselineId`;
- identifies new Fact ids and source pointers;
- groups same-event/same-lineage records;
- retains conflict groups;
- computes stable input hashes;
- does not classify investment direction;
- records malformed/missing source metadata in diagnostics instead of silently dropping it.

**Step 3: Verify RED**

```powershell
corepack pnpm test -- src/change/prepare-deltas.test.ts
```

**Step 4: Implement and verify GREEN**

```powershell
corepack pnpm test -- src/change/prepare-deltas.test.ts
```

**Step 5: Commit**

```powershell
git add src/change fixtures/nvda/minimal
git commit -m "feat: prepare auditable research deltas"
```

### Task 4: Implement B-first deterministic matching and unresolved queue

**Files:**

- Create: `src/change/rule-matcher.ts`
- Create: `src/change/rule-matcher.test.ts`
- Create: `src/change/unresolved-store.ts`
- Create: `src/change/unresolved-store.test.ts`

**Step 1: Write failing matcher tests**

Cover:

- exact EvidenceLink Fact-to-Claim match;
- Watchpoint entity/predicate/event match;
- Watchpoint invalidation sets a critical floor;
- conflict forces `uncertain`;
- data-gap Watchpoint permits `gap_closed`;
- no resolved match produces an unresolved item with reasons;
- no NVDA/company-specific constant is required.

**Step 2: Verify RED**

```powershell
corepack pnpm test -- src/change/rule-matcher.test.ts src/change/unresolved-store.test.ts
```

**Step 3: Implement matcher and append-only unresolved storage**

Persist unresolved records under `changes/unresolved/<delta-id>.md` with source/fact pointers and exclusion reasons. Do not put unresolved items in the high-trust inbox.

**Step 4: Verify GREEN and commit**

```powershell
corepack pnpm test -- src/change/rule-matcher.test.ts src/change/unresolved-store.test.ts
git add src/change
git commit -m "feat: match trusted changes and retain unresolved deltas"
```

### Task 5: Validate bounded Agent assessments

**Files:**

- Create: `src/change/assessment-validator.ts`
- Create: `src/change/assessment-validator.test.ts`

**Step 1: Write failing validator tests**

Reject assessments that:

- reference unknown delta, Claim, EvidenceLink, Fact, or source;
- use evidence outside the bounded input set;
- omit source locators or assessor provenance;
- lower the deterministic materiality floor;
- turn conflicted evidence into strengthen/weaken/invalidate;
- directly request active Claim mutation;
- create directional conclusions from unresolved external signals.

Accept a valid `uncertain` or `new_claim` assessment with complete pointers and provenance.

**Step 2: Verify RED**

```powershell
corepack pnpm test -- src/change/assessment-validator.test.ts
```

**Step 3: Implement validation and verify GREEN**

```powershell
corepack pnpm test -- src/change/assessment-validator.test.ts
```

**Step 4: Commit**

```powershell
git add src/change/assessment-validator.ts src/change/assessment-validator.test.ts
git commit -m "feat: validate bounded impact assessments"
```

### Task 6: Split scanner into prepare and validated commit

**Files:**

- Modify: `src/change/scanner.ts`
- Modify: `src/change/scanner.test.ts`
- Modify: `src/change/materiality.ts`
- Modify: `src/change/classification.ts`

**Step 1: Write failing integration tests**

Verify:

- deterministic matches can enter inbox without pre-labeled Fact hints;
- materiality uses `deriveMateriality()` and stores concrete rule reasons;
- unresolved deltas never disappear;
- optional validated Agent assessment can produce `uncertain` or `new_claim`;
- invalid assessment cannot create a Change;
- Changes contain rule/assessor provenance pointers;
- no active Claim is modified.

**Step 2: Verify RED**

```powershell
corepack pnpm test -- src/change/scanner.test.ts
```

**Step 3: Implement minimal orchestration**

Expose internal APIs:

```ts
prepareChangeRun(...): PreparedChangeRun
commitChangeRun(...): { changes; unresolved; diagnosticsPath }
```

Keep `scanChanges()` as a compatibility wrapper for deterministic B-only scanning; it must return unresolved pointers and must not read fixture answer fields.

**Step 4: Verify GREEN and commit**

```powershell
corepack pnpm test -- src/change/scanner.test.ts
git add src/change
git commit -m "feat: commit validated research impacts"
```

### Task 7: Expose prepare/commit MCP tools and update the Codex Skill

**Files:**

- Modify: `src/mcp/tools/change-tools.ts`
- Modify: `src/mcp/server.test.ts`
- Modify: `skills/company-research-project/SKILL.md`
- Modify: `skills/company-research-project/references/change-workflow.md`
- Modify: `skills/company-research-project/skill.test.ts`

**Step 1: Read required implementation skill**

Read `@mcp-builder` before changing tool schemas.

**Step 2: Write failing MCP/Skill tests**

Add:

- `research_change_prepare` returning bounded deltas, deterministic matches and unresolved pointers;
- `research_change_commit` accepting optional structured assessments and returning validator outcomes;
- compatibility `research_change_scan` for B-only runs;
- Skill instructions requiring prepare before Agent assessment and prohibiting direct Fact hint injection.

**Step 3: Verify RED, implement, verify GREEN**

```powershell
corepack pnpm test -- src/mcp/server.test.ts skills/company-research-project/skill.test.ts
corepack pnpm typecheck
```

**Step 4: Commit**

```powershell
git add src/mcp skills/company-research-project
git commit -m "feat: expose bounded scanner assessment workflow"
```

### Task 8: Replace self-answering fixtures and run the E2E gate

**Files:**

- Modify: `tests/e2e/company-workflow.test.ts`
- Modify: `fixtures/nvda/minimal/baseline.json`
- Modify: `fixtures/nvda/minimal/new-facts.jsonl`
- Modify: `fixtures/nvda/minimal/expected-changes.json`
- Modify: `docs/verification/phase-1-gate.md`

**Step 1: Write the failing E2E expectation**

The test must initialize a generic ACME company project, promote a baseline, import unlabelled new Facts, prepare deltas, match one deterministic Watchpoint, retain one unresolved delta, validate one bounded Agent assessment, create inbox Changes, and confirm Proposal acceptance advances the full baseline pointer.

**Step 2: Verify RED**

```powershell
corepack pnpm test -- tests/e2e/company-workflow.test.ts
```

**Step 3: Update fixtures and implement only what the E2E requires**

Expected outputs remain in `expected-changes.json`; production Fact inputs contain no answer hints.

**Step 4: Run all gates**

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
git diff --check
```

Expected: all exit 0. Record exact test counts. Keep historical NVDA real-source E2E explicitly blocked/not run.

**Step 5: Commit verification evidence**

```powershell
git add tests/e2e fixtures/nvda/minimal docs/verification/phase-1-gate.md
git commit -m "test: verify bounded scanner impact workflow"
```

## Completion boundary

Completion means the minimal fixture no longer supplies production impact answers, deterministic matches are auditable, unresolved deltas are retained, structured Agent assessments are validated, and the accepted Baseline pointer advances after user confirmation.

It does not mean the real historical NVDA source pack has completed offline extraction and scan E2E. That remains a separate product gate and implementation plan.

