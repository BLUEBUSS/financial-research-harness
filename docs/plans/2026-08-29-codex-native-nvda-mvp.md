# Codex-Native NVDA Research MVP Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a local, Codex-native NVDA research project that imports immutable source material, maintains user-readable research state, detects evidence-backed changes against the last accepted baseline, and exposes the workflow through one local MCP server.

**Architecture:** Implement a single TypeScript package with modular domain, filesystem, SQLite-index, evidence, change, proposal, context, eval, and MCP boundaries. Local project files remain the source of truth; SQLite is rebuildable; Codex Core stays unmodified and calls the service through stdio MCP plus a project Skill.

**Tech Stack:** Node.js 22+, TypeScript ESM, corepack pnpm 10.23.0, Vitest, Zod, YAML, better-sqlite3, Model Context Protocol TypeScript SDK.

---

## Scope and guardrails

This plan implements only Phase 1:

- local single-user;
- Codex native interface;
- manual change scan;
- fixed real historical NVDA fixture pack;
- Research Core and stdio MCP;
- no custom finance UI;
- no K-line;
- no cloud backend;
- no Codex Core fork;
- no unverified Antlyst code copy.

Before implementation begins, create a dedicated Git worktree or isolated implementation branch. Keep the current `main` documentation baseline intact.

Use these skills during execution:

- `@superpowers:test-driven-development` for every behavior task;
- `@mcp-builder` before implementing the MCP server;
- `@superpowers:verification-before-completion` before reporting the MVP complete;
- `@superpowers:requesting-code-review` before integrating the implementation branch.

## Acceptance story

```text
Initialize NVDA project
  -> import baseline documents
  -> build a user-confirmed baseline
  -> import a fixed new official filing and external supply-chain/customer evidence
  -> scan against the accepted baseline
  -> group duplicate sources
  -> classify affected Claims
  -> show claim-level citations and uncertainty
  -> create an UpdateProposal
  -> accept one proposal and reject another
  -> verify rejected Claim did not change
  -> resume the accepted baseline in a fresh Codex thread
```

### Task 1: Scaffold the TypeScript project and quality gates

**Files:**

- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `src/index.ts`
- Create: `tests/smoke.test.ts`
- Modify: `.gitignore`

**Step 1: Write the failing smoke test**

```ts
import { describe, expect, it } from "vitest";
import { PROJECT_KIND } from "../src/index.js";

describe("package", () => {
  it("exports the protocol identity", () => {
    expect(PROJECT_KIND).toBe("financial-research-project");
  });
});
```

**Step 2: Create package configuration**

Use `packageManager: "pnpm@10.23.0"`, `type: "module"`, Node `>=22`, and scripts:

```json
{
  "build": "tsc -p tsconfig.json",
  "test": "vitest run",
  "test:watch": "vitest",
  "typecheck": "tsc -p tsconfig.json --noEmit"
}
```

Install dependencies:

```powershell
corepack pnpm add @modelcontextprotocol/sdk better-sqlite3 yaml zod
corepack pnpm add -D @types/better-sqlite3 @types/node typescript vitest tsx
```

**Step 3: Run the test to verify it fails**

Run:

```powershell
corepack pnpm test -- tests/smoke.test.ts
```

Expected: FAIL because `PROJECT_KIND` is not exported.

**Step 4: Add the minimal implementation**

```ts
export const PROJECT_KIND = "financial-research-project" as const;
export const PROJECT_VERSION = 1 as const;
```

**Step 5: Run quality gates**

```powershell
corepack pnpm test -- tests/smoke.test.ts
corepack pnpm typecheck
```

Expected: both PASS.

**Step 6: Commit**

```powershell
git add package.json pnpm-lock.yaml tsconfig.json vitest.config.ts src/index.ts tests/smoke.test.ts .gitignore
git commit -m "build: scaffold research harness core"
```

### Task 2: Define domain objects and validation schemas

**Files:**

- Create: `src/domain/types.ts`
- Create: `src/domain/schemas.ts`
- Create: `src/domain/index.ts`
- Create: `src/domain/schemas.test.ts`
- Modify: `src/index.ts`

**Step 1: Write failing validation tests**

Cover:

- complete instrument identity is preserved;
- a Fact without `sourceLocator` is rejected;
- a Claim can omit counter-evidence fields under decision 10B;
- evidence strength and user conviction are separate;
- every Change classification from the approved taxonomy parses.

Example:

```ts
it("rejects a fact without a source locator", () => {
  expect(() => FactSchema.parse({
    id: "fact_1",
    subjectEntityId: "entity_nvda",
    predicate: "revenue",
    value: 1,
    sourceDocumentId: "doc_1",
    extractionStatus: "extracted"
  })).toThrow();
});
```

**Step 2: Verify the tests fail**

```powershell
corepack pnpm test -- src/domain/schemas.test.ts
```

Expected: FAIL because schemas do not exist.

**Step 3: Implement approved schemas**

Implement Zod schemas and inferred types for:

`ResearchProject`, `Entity`, `InstrumentIdentity`, `SourceDocument`, `Fact`, `Claim`, `EvidenceLink`, `Relationship`, `ResearchEvent`, `Watchpoint`, `ResearchChange`, `UpdateProposal`, and `Baseline`.

Keep `counterEvidence` optional. Constrain path-like fields to safe relative paths.

**Step 4: Run tests and typecheck**

```powershell
corepack pnpm test -- src/domain/schemas.test.ts
corepack pnpm typecheck
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/domain src/index.ts
git commit -m "feat: define research project domain schemas"
```

### Task 3: Parse the manifest and initialize a company project

**Files:**

- Create: `src/project/manifest.ts`
- Create: `src/project/layout.ts`
- Create: `src/project/initialize.ts`
- Create: `src/project/initialize.test.ts`
- Create: `templates/project/AGENTS.md`
- Create: `templates/project/README.md`
- Create: `templates/project/research-project.yaml`

**Step 1: Write failing initialization tests**

Use a temporary directory and assert:

- initialization creates every approved top-level directory;
- `research-project.yaml` parses and identifies NVDA;
- repeat initialization does not overwrite an existing manifest;
- absolute paths and traversal are rejected;
- generated AGENTS instructs Codex to treat `sources/` as read-only and proposals as confirmation-gated.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/project/initialize.test.ts
```

Expected: FAIL because `initializeProject` is undefined.

**Step 3: Implement manifest parsing and initialization**

Public API:

```ts
export async function initializeProject(input: {
  root: string;
  id: string;
  name: string;
  primaryEntity: Entity;
  now?: string;
}): Promise<{ manifestPath: string; createdPaths: string[] }>;
```

Use atomic create semantics for `research-project.yaml`. Do not overwrite an existing project.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/project/initialize.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/project templates/project
git commit -m "feat: initialize company research projects"
```

### Task 4: Store user-readable research objects and accepted baselines

**Files:**

- Create: `src/storage/markdown-object.ts`
- Create: `src/storage/object-store.ts`
- Create: `src/storage/baseline-store.ts`
- Create: `src/storage/object-store.test.ts`
- Create: `src/storage/baseline-store.test.ts`

**Step 1: Write failing codec and baseline tests**

Assert:

- Claim YAML frontmatter round-trips without losing evidence ids;
- Markdown body stays user-readable;
- object ids determine stable paths;
- a baseline records exact accepted object versions;
- creating a new baseline never mutates the previous baseline.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/storage/object-store.test.ts src/storage/baseline-store.test.ts
```

**Step 3: Implement minimal storage**

Use atomic temp-file + rename writes. Store high-trust objects as frontmatter Markdown and baselines as versioned JSON under `.research/baselines/` plus a user-readable summary under `research/`.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/storage/object-store.test.ts src/storage/baseline-store.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/storage
git commit -m "feat: persist research state and baselines"
```

### Task 5: Import immutable source documents

**Files:**

- Create: `src/source/import-source.ts`
- Create: `src/source/document-id.ts`
- Create: `src/source/import-source.test.ts`

**Step 1: Write failing import tests**

Assert:

- imported bytes receive a SHA-256 content hash;
- identical bytes deduplicate to the same document id;
- a changed document creates a new version instead of overwriting;
- an original file is stored below the correct `sources/` class;
- metadata records publisher, source URL, observed time and optional upstream source;
- import refuses destination traversal.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/source/import-source.test.ts
```

**Step 3: Implement append-only import**

Public API:

```ts
export async function importSourceDocument(input: {
  projectRoot: string;
  inputPath: string;
  sourceClass: SourceDocument["sourceClass"];
  publisher: string;
  sourceUrl?: string;
  publishedAt?: string;
  upstreamSourceId?: string;
  now?: string;
}): Promise<SourceDocument>;
```

**Step 4: Run tests and typecheck**

```powershell
corepack pnpm test -- src/source/import-source.test.ts
corepack pnpm typecheck
```

**Step 5: Commit**

```powershell
git add src/source
git commit -m "feat: import immutable research sources"
```

### Task 6: Build a rebuildable SQLite index

**Files:**

- Create: `src/index-db/schema.sql`
- Create: `src/index-db/database.ts`
- Create: `src/index-db/rebuild.ts`
- Create: `src/index-db/rebuild.test.ts`

**Step 1: Write the failing rebuild test**

Create a temporary project with one document and one Claim. Delete `.research/index.sqlite`, call `rebuildIndex`, and assert both objects become queryable without changing source files.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/index-db/rebuild.test.ts
```

**Step 3: Implement schema and rebuild**

Start with tables for documents, entities, facts, claims, evidence links, relationships, events, watchpoints, baselines, changes and proposals. Store canonical file paths and versions; do not duplicate full source content.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/index-db/rebuild.test.ts
```

Expected: PASS, including rebuilding after database deletion.

**Step 5: Commit**

```powershell
git add src/index-db
git commit -m "feat: add rebuildable research index"
```

### Task 7: Enforce source tiers and independence

**Files:**

- Create: `src/evidence/source-policy.ts`
- Create: `src/evidence/independence.ts`
- Create: `src/evidence/source-policy.test.ts`
- Create: `src/evidence/independence.test.ts`

**Step 1: Write failing evidence-policy tests**

Golden cases:

- an official filing qualifies as `primary`;
- two articles linking the same upstream report count as one independent source;
- two genuinely independent external sources qualify as `verified_external` but retain the label;
- unresolved source lineage stays `external_signal`;
- conflicting high-quality sources return `conflicted`.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/evidence/source-policy.test.ts src/evidence/independence.test.ts
```

**Step 3: Implement deterministic rules**

Implement URL normalization, publisher identity, explicit upstream ids, quoted-link lineage and content-hash/similarity hooks. Return a structured explanation; do not silently promote uncertain sources.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/evidence/source-policy.test.ts src/evidence/independence.test.ts
```

**Step 5: Commit**

```powershell
git add src/evidence/source-policy.ts src/evidence/independence.ts src/evidence/*.test.ts
git commit -m "feat: enforce research source policy"
```

### Task 8: Validate Facts and claim-level citations

**Files:**

- Create: `src/evidence/fact-gate.ts`
- Create: `src/evidence/citation-validator.ts`
- Create: `src/evidence/fact-gate.test.ts`
- Create: `src/evidence/citation-validator.test.ts`

**Step 1: Write failing quality-gate tests**

Reject:

- facts without source locators;
- facts with ambiguous period/unit;
- stale facts presented as current;
- wrong instrument identity;
- external signals represented as verified facts;
- Claim evidence links whose source locator cannot be resolved.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/evidence/fact-gate.test.ts src/evidence/citation-validator.test.ts
```

**Step 3: Implement structured gate results**

Return `{ accepted, errors, warnings }`; never throw for ordinary data-quality failures. Persist rejected candidates only in run diagnostics, not canonical Facts.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/evidence/fact-gate.test.ts src/evidence/citation-validator.test.ts
```

**Step 5: Commit**

```powershell
git add src/evidence
git commit -m "feat: validate facts and claim citations"
```

### Task 9: Implement deterministic materiality and change classification boundaries

**Files:**

- Create: `src/change/materiality.ts`
- Create: `src/change/classification.ts`
- Create: `src/change/materiality.test.ts`
- Create: `src/change/classification.test.ts`

**Step 1: Write failing rules tests**

Cover:

- an explicit invalidation trigger becomes `critical`;
- a change to company guidance affecting an active Claim is at least `high`;
- unrelated price movement is `no_material_impact` unless linked to a Watchpoint;
- a resolved key data gap is `gap_closed`;
- conflicted evidence produces `uncertain` rather than automatic strengthen/weaken;
- missing counter-evidence on a low-impact Claim does not invalidate it under decision 10B.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/change/materiality.test.ts src/change/classification.test.ts
```

**Step 3: Implement rules and explanation contracts**

Rules produce minimum materiality and allowed classifications. A later model explanation may elaborate but may not lower hard-rule materiality or convert `uncertain` conflict into a directional conclusion without new evidence.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/change/materiality.test.ts src/change/classification.test.ts
```

**Step 5: Commit**

```powershell
git add src/change
git commit -m "feat: classify material research changes"
```

### Task 10: Scan changes against the last accepted baseline

**Files:**

- Create: `src/change/scanner.ts`
- Create: `src/change/group-events.ts`
- Create: `src/change/scanner.test.ts`
- Create: `fixtures/nvda/minimal/baseline.json`
- Create: `fixtures/nvda/minimal/new-facts.jsonl`
- Create: `fixtures/nvda/minimal/expected-changes.json`

**Step 1: Create a minimal deterministic fixture**

Use small, clearly marked test records that exercise the approved pipeline before adding copyrighted real-source fixtures.

Include:

- one strengthening official fact;
- one external signal duplicated through two same-upstream articles;
- one conflicting external source;
- one unrelated fact;
- one gap closure.

**Step 2: Write the failing scanner test**

Assert exact grouped event count, affected Claim ids, classification, minimum materiality, citation ids and inbox visibility.

**Step 3: Verify failure**

```powershell
corepack pnpm test -- src/change/scanner.test.ts
```

**Step 4: Implement scan orchestration**

Public API:

```ts
export async function scanChanges(input: {
  projectRoot: string;
  baselineId?: string;
  runId: string;
}): Promise<{ changes: ResearchChange[]; diagnosticsPath: string }>;
```

If `baselineId` is omitted, resolve the latest accepted baseline. Save run diagnostics separately from canonical changes.

**Step 5: Run tests**

```powershell
corepack pnpm test -- src/change/scanner.test.ts
```

**Step 6: Commit**

```powershell
git add src/change fixtures/nvda/minimal
git commit -m "feat: scan research changes against baselines"
```

### Task 11: Implement confirmation-gated proposals

**Files:**

- Create: `src/proposal/state-machine.ts`
- Create: `src/proposal/proposal-store.ts`
- Create: `src/proposal/proposal-store.test.ts`

**Step 1: Write failing proposal tests**

Assert:

- creating a proposal does not mutate an active Claim;
- accept applies `after`, increments version and creates a new baseline candidate;
- modify stores the user-edited result;
- reject leaves the target unchanged;
- defer leaves the proposal pending but records the action;
- every outcome keeps before/after/evidence/rationale/audit time.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/proposal/proposal-store.test.ts
```

**Step 3: Implement legal transitions**

Allow only `pending -> accepted|modified|rejected|deferred`; a deferred proposal can later return to pending review through an explicit reopen operation.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/proposal/proposal-store.test.ts
```

**Step 5: Commit**

```powershell
git add src/proposal
git commit -m "feat: gate research updates behind review"
```

### Task 12: Assemble bounded, explainable project context

**Files:**

- Create: `src/context/assemble-context.ts`
- Create: `src/context/context-budget.ts`
- Create: `src/context/assemble-context.test.ts`

**Step 1: Write failing context tests**

Assert:

- manifest and coverage are included;
- only question-relevant Claims, Watchpoints and recent Changes are selected;
- raw source directories are never recursively loaded by default;
- selected and excluded items include reasons;
- total characters stay within the configured budget;
- full evidence remains a pointer until explicitly requested.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/context/assemble-context.test.ts
```

**Step 3: Implement deterministic selection shell**

Keep retrieval pluggable. First version can use exact ids, tags and simple text matching; do not add a vector database until real misses justify it.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/context/assemble-context.test.ts
```

**Step 5: Commit**

```powershell
git add src/context
git commit -m "feat: assemble bounded research context"
```

### Task 13: Record corrections and compute core eval metrics

**Files:**

- Create: `src/corrections/store.ts`
- Create: `src/evals/citation-completeness.ts`
- Create: `src/evals/change-accuracy.ts`
- Create: `src/evals/inbox-false-positives.ts`
- Create: `src/evals/metrics.test.ts`

**Step 1: Write failing metric tests**

Use fixed expected/actual records and verify:

- valid claim-level citation completeness;
- impact classification accuracy including affected Claim id;
- inbox false-positive rate;
- high-severity fact extraction errors reported separately;
- reject/modify actions create a project rule and regression case.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/evals/metrics.test.ts
```

**Step 3: Implement metrics and correction persistence**

Write project rules to `corrections/project-rules.yaml` and append regression cases to `corrections/eval-cases.jsonl`. Do not create global memory.

**Step 4: Run tests**

```powershell
corepack pnpm test -- src/evals/metrics.test.ts
```

**Step 5: Commit**

```powershell
git add src/corrections src/evals
git commit -m "feat: evaluate changes and retain corrections"
```

### Task 14: Expose Research Core through one stdio MCP server

**Files:**

- Create: `src/mcp/server.ts`
- Create: `src/mcp/register-tools.ts`
- Create: `src/mcp/tools/project-tools.ts`
- Create: `src/mcp/tools/source-tools.ts`
- Create: `src/mcp/tools/change-tools.ts`
- Create: `src/mcp/tools/proposal-tools.ts`
- Create: `src/mcp/server.test.ts`
- Modify: `package.json`

**Step 1: Read required skill**

Read and follow `@mcp-builder` before writing server code.

**Step 2: Write failing MCP contract tests**

Test tool listing and one invocation for each approved surface:

- project init/status;
- source import/index;
- baseline build;
- context get;
- change scan/list/get;
- claim list;
- proposal create/review;
- correction record.

Assert tools return structured summaries and file/object pointers, not full project dumps.

**Step 3: Verify failure**

```powershell
corepack pnpm test -- src/mcp/server.test.ts
```

**Step 4: Implement stdio server**

Add package script:

```json
"mcp:start": "tsx src/mcp/server.ts"
```

Keep top-level schemas as objects, reject absolute project paths where a relative path is required, and attach read/write annotations when supported by the SDK.

**Step 5: Run tests**

```powershell
corepack pnpm test -- src/mcp/server.test.ts
corepack pnpm typecheck
```

**Step 6: Commit**

```powershell
git add src/mcp package.json pnpm-lock.yaml
git commit -m "feat: expose research core over MCP"
```

### Task 15: Add the Codex project Skill and generated AGENTS instructions

**Files:**

- Create: `skills/company-research-project/SKILL.md`
- Create: `skills/company-research-project/references/trust-policy.md`
- Create: `skills/company-research-project/references/change-workflow.md`
- Modify: `templates/project/AGENTS.md`
- Create: `skills/company-research-project/skill.test.ts`

**Step 1: Write the failing skill-content test**

Assert the Skill contains explicit requirements to:

- read project status first;
- use bounded context;
- distinguish facts, signals, inference and user judgment;
- preserve claim-level citations;
- never write active Claims without proposal review;
- avoid recursive source loading;
- avoid K-line in the first MVP workflow.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- skills/company-research-project/skill.test.ts
```

**Step 3: Write the Skill and project instructions**

Keep `SKILL.md` concise; route detailed policies to the two references. Generated AGENTS should point Codex to the Skill and the local MCP tool names without embedding secrets or machine-specific paths.

**Step 4: Run tests**

```powershell
corepack pnpm test -- skills/company-research-project/skill.test.ts
```

**Step 5: Commit**

```powershell
git add skills templates/project/AGENTS.md
git commit -m "feat: add company research project skill"
```

### Task 16: Add a local CLI and end-to-end acceptance test

**Files:**

- Create: `src/cli.ts`
- Create: `src/cli.test.ts`
- Create: `tests/e2e/nvda-workflow.test.ts`
- Modify: `package.json`

**Step 1: Write the failing CLI and E2E tests**

CLI commands:

```text
research-harness init <path> --symbol NVDA
research-harness status <path>
research-harness import <path> <file> --class primary
research-harness scan <path>
research-harness proposal review <path> <id> --decision accept|modify|reject|defer
research-harness index rebuild <path>
```

E2E test performs the complete acceptance story with the minimal deterministic fixture and verifies rejected Claims stay unchanged.

**Step 2: Verify failure**

```powershell
corepack pnpm test -- src/cli.test.ts tests/e2e/nvda-workflow.test.ts
```

**Step 3: Implement the thin CLI**

The CLI delegates to the same domain APIs used by MCP; do not duplicate business logic.

Add package script:

```json
"research": "tsx src/cli.ts"
```

**Step 4: Run focused and full tests**

```powershell
corepack pnpm test -- src/cli.test.ts tests/e2e/nvda-workflow.test.ts
corepack pnpm test
corepack pnpm typecheck
corepack pnpm build
```

Expected: all PASS.

**Step 5: Commit**

```powershell
git add src/cli.ts src/cli.test.ts tests/e2e package.json
git commit -m "feat: complete local NVDA research workflow"
```

### Task 17: Build the real historical NVDA fixture pack

**Files:**

- Create: `fixtures/nvda/historical/README.md`
- Create: `fixtures/nvda/historical/sources.yaml`
- Create: `fixtures/nvda/historical/download.ps1`
- Create: `fixtures/nvda/historical/expected-facts.jsonl`
- Create: `fixtures/nvda/historical/expected-changes.json`
- Create: `fixtures/nvda/historical/fixture.test.ts`

**Step 1: Select source-backed cases**

Use primary official sources for the NVDA baseline and new filing. Select real historical customer/supply-chain evidence with stable source URLs. Include one same-upstream duplicate, one uncertain/conflicted case and one no-impact case.

Do not commit copyrighted full third-party documents without redistribution rights. Prefer official downloadable materials, permitted excerpts, hashes and a reproducible download script.

**Step 2: Write fixture integrity tests**

Assert every expected Fact has source id/locator/as-of; every expected Change references valid Facts and Claims; source independence expectations are explicit.

**Step 3: Run test before adding the complete pack**

```powershell
corepack pnpm test -- fixtures/nvda/historical/fixture.test.ts
```

Expected: FAIL on missing fixture records.

**Step 4: Complete the fixture and expected outcomes**

Manually review expected facts and impact labels. Record why each source is primary, verified external, signal or conflicted.

**Step 5: Run historical fixture tests**

```powershell
corepack pnpm test -- fixtures/nvda/historical/fixture.test.ts tests/e2e/nvda-workflow.test.ts
```

Expected: PASS without live network dependency during the test.

**Step 6: Commit**

```powershell
git add fixtures/nvda/historical
git commit -m "test: add source-backed NVDA change fixture"
```

### Task 18: Document Codex configuration and dogfood protocol

**Files:**

- Create: `docs/guides/codex-setup.md`
- Create: `docs/guides/nvda-dogfood.md`
- Create: `docs/guides/troubleshooting.md`
- Modify: `README.md`

**Step 1: Write the setup guide**

Document:

- prerequisites;
- MCP stdio config using placeholders;
- how to create/open an NVDA directory;
- how to invoke the project Skill;
- how to scan changes and review proposals;
- where files and SQLite live;
- how to rebuild the index;
- how to verify no secrets are stored in the project.

**Step 2: Write the dogfood protocol**

For every real use session record:

- question;
- selected context;
- useful and missed changes;
- false positives;
- citation errors;
- accepted/modified/rejected proposals;
- time to restore research state;
- user notes.

**Step 3: Validate commands against a clean temporary project**

Run every documented command. Expected: commands work without machine-specific paths or company services.

**Step 4: Commit**

```powershell
git add README.md docs/guides
git commit -m "docs: add Codex setup and dogfood guide"
```

### Task 19: Run the Phase 1 release gate

**Files:**

- Create: `docs/verification/phase-1-gate.md`

**Step 1: Run all deterministic checks**

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

Expected: all exit 0.

**Step 2: Run the local E2E story**

Run the NVDA workflow in a new temporary directory and verify:

- immutable import;
- baseline creation;
- source grouping;
- change classification;
- claim-level citations;
- one accepted proposal;
- one rejected proposal with unchanged active Claim;
- index deletion and successful rebuild;
- context restoration in a fresh process.

**Step 3: Record metric results**

Write actual results for:

- critical fact extraction errors;
- claim-level citation completeness;
- change impact classification accuracy;
- inbox false-positive rate;
- key event misses.

Do not declare the product successful based only on unit tests.

**Step 4: Review before integration**

Invoke `@superpowers:verification-before-completion`, then `@superpowers:requesting-code-review`.

**Step 5: Commit verification evidence**

```powershell
git add docs/verification/phase-1-gate.md
git commit -m "docs: record phase one verification"
```

## Phase 2 entry gate

Do not start the custom finance UI until Phase 1 produces real dogfood evidence for all of these:

1. the user returns to the NVDA project more than once;
2. the project restores useful context without full-folder ingestion;
3. change scanning identifies at least one useful material change;
4. claim-level evidence is trustworthy enough for review;
5. inbox false positives are understood;
6. at least one accepted and one rejected/modified proposal are recorded;
7. the Codex-native interface has specific documented UX limitations that a custom UI would solve.

When the gate passes, create a separate design and implementation plan for the React finance UI. Do not add UI tasks to this Phase 1 branch.

