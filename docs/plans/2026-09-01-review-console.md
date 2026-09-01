# Initial Baseline Approval and Review Console Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Safely approve the initial Claim/Baseline snapshot and provide a local professional Review Console backed by the existing company-generic Research Core.

**Architecture:** Add a recoverable domain approval transaction first, expose bounded read models and guarded mutations through a loopback-only Node API, then build a React/Vite UI in a pnpm workspace package. All writes stay in domain services; the browser never edits research files directly.

**Tech Stack:** TypeScript, Zod, Node HTTP, SQLite-backed mutex, React, Vite, Vitest, Testing Library, Playwright, pnpm 10.23.0.

---

### Task 1: Strict Baseline candidate and approval contracts

**Files:**
- Modify: `src/domain/schemas.ts`
- Modify: `src/domain/types.ts`
- Create: `src/project/initial-baseline-approval.test.ts`
- Modify: `src/project/baseline-candidate.ts`
- Modify: `src/project/baseline-candidate.test.ts`

**Step 1: Write failing contract tests**

Cover strict candidate parsing, canonical candidate hashing, duplicate/partial Claim approvals, unsafe IDs, missing reviewer/reason, invalid expected hashes, and preservation of `evidenceStrength`.

**Step 2: Run the focused tests and verify RED**

Run: `corepack pnpm vitest run src/project/baseline-candidate.test.ts src/project/initial-baseline-approval.test.ts`

Expected: FAIL because the strict candidate and approval schemas do not exist.

**Step 3: Implement minimal schemas and canonical hash helpers**

Add `BaselineCandidateSchema`, `InitialBaselineApprovalRequestSchema`, and `InitialBaselineApprovalAuditSchema`. Use the existing canonical JSON/SHA-256 conventions; do not hash timestamps supplied after validation.

**Step 4: Run focused tests and typecheck**

Run: `corepack pnpm vitest run src/project/baseline-candidate.test.ts src/project/initial-baseline-approval.test.ts && corepack pnpm typecheck`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: define initial baseline approval contracts`

### Task 2: Recoverable Claim activation and Baseline approval

**Files:**
- Create: `src/project/initial-baseline-approval.ts`
- Modify: `src/project/initial-baseline-approval.test.ts`
- Modify: `src/storage/atomic-write.ts`
- Modify: `src/storage/file-mutex.ts` only if an existing primitive cannot express the transaction lock

**Step 1: Write failing happy-path and stale-state tests**

Assert that an exact approval activates every selected draft Claim, increments each version once, preserves `insufficient`, writes `userConfirmedAt`, records the post-activation versions in the accepted Baseline, and writes the manifest pointer last.

Add counterexamples for changed candidate hash, changed Claim hash/version, incomplete Claim set, non-draft Claim, existing accepted Baseline, project mismatch, and retry after commit.

**Step 2: Verify RED**

Run: `corepack pnpm vitest run src/project/initial-baseline-approval.test.ts`

**Step 3: Implement prepare/commit/recover**

Under one canonical project mutex:

1. validate project, candidate, Claim set, versions, and hashes;
2. write a content-addressed `prepared` journal with before/after hashes;
3. atomically replace Claim files with the allowed field changes only;
4. write the accepted Baseline containing post-activation Claim versions;
5. update `acceptedBaselineId` last as commit marker;
6. mark the journal committed;
7. on retry, complete forward only when each file matches an allowed before/after hash, otherwise fail closed.

**Step 4: Add injected interruption tests**

Interrupt after the journal, after the first Claim, after the Baseline, and after the manifest. Each retry must converge to one committed approval without double version increments.

**Step 5: Run focused and storage tests**

Run: `corepack pnpm vitest run src/project/initial-baseline-approval.test.ts src/storage/file-mutex.test.ts src/storage/atomic-write.test.ts`

Expected: PASS.

**Step 6: Commit**

Commit: `feat: approve initial baseline with recoverable claim activation`

### Task 3: CLI and MCP approval entrypoints

**Files:**
- Modify: `src/cli.ts`
- Modify: `src/cli.test.ts`
- Modify: `src/mcp/tools/change-tools.ts`
- Modify: `src/mcp/server.test.ts`
- Modify: `README.md`

**Step 1: Write failing command/tool tests**

Define `research baseline approve-initial <project> <candidate-id> --reviewer <id> --reason <reason> --expected-candidate-hash <hash> --claims-file <path>`. MCP receives the same typed request. Summaries return IDs, versions, audit pointer, and accepted pointer only.

**Step 2: Verify RED**

Run: `corepack pnpm vitest run src/cli.test.ts src/mcp/server.test.ts`

**Step 3: Implement thin adapters**

Adapters call the domain transaction and never edit Claim/Baseline files themselves. Errors must not include source bodies or environment values.

**Step 4: Run tests**

Run: `corepack pnpm vitest run src/cli.test.ts src/mcp/server.test.ts src/project/initial-baseline-approval.test.ts`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: expose initial baseline approval`

### Task 4: Bounded Review Console read model

**Files:**
- Create: `src/local-api/contracts.ts`
- Create: `src/local-api/project-read-model.ts`
- Create: `src/local-api/project-read-model.test.ts`
- Modify: `src/index.ts`

**Step 1: Write failing read-model tests**

Use a temporary company-generic project. Assert project status, coverage, candidate lifecycle counts, bounded candidate detail, Claim summaries, candidate Baseline snapshot, and recent audit events. Place sentinel text in source bodies and assert it never appears in returned JSON.

**Step 2: Verify RED**

Run: `corepack pnpm vitest run src/local-api/project-read-model.test.ts`

**Step 3: Implement strict DTO schemas and assemblers**

DTOs expose exact values, units, periods, source class, hashes, locators, bounded excerpts, state versions, and next actions. They do not expose arbitrary local paths, full source bodies, secrets, or SQLite details.

**Step 4: Run tests and typecheck**

Run: `corepack pnpm vitest run src/local-api/project-read-model.test.ts && corepack pnpm typecheck`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: assemble bounded review console state`

### Task 5: Loopback-only local API

**Files:**
- Create: `src/local-api/server.ts`
- Create: `src/local-api/server.test.ts`
- Create: `src/local-api/entry.ts`
- Modify: `src/cli.ts`
- Modify: `src/cli.test.ts`
- Modify: `package.json`

**Step 1: Write failing HTTP security and contract tests**

Test loopback binding, Host/Origin validation, strict JSON body limits, session-token enforcement on POST, schema errors, stale-state 409 responses, bounded error messages, and graceful shutdown.

**Step 2: Verify RED**

Run: `corepack pnpm vitest run src/local-api/server.test.ts src/cli.test.ts`

**Step 3: Implement Node HTTP server and routes**

Implement the approved GET/POST surface. Generate one random in-memory token per process and serve it only through a same-origin bootstrap script. Bind to `127.0.0.1`; never listen on all interfaces.

**Step 4: Run focused tests**

Run: `corepack pnpm vitest run src/local-api/server.test.ts src/local-api/project-read-model.test.ts src/cli.test.ts`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: serve guarded local research api`

### Task 6: React/Vite workspace and analyst-ledger shell

**Files:**
- Create: `pnpm-workspace.yaml`
- Create: `apps/finance-ui/package.json`
- Create: `apps/finance-ui/tsconfig.json`
- Create: `apps/finance-ui/vite.config.ts`
- Create: `apps/finance-ui/index.html`
- Create: `apps/finance-ui/src/main.tsx`
- Create: `apps/finance-ui/src/app.tsx`
- Create: `apps/finance-ui/src/styles/tokens.css`
- Create: `apps/finance-ui/src/styles/app.css`
- Create: `apps/finance-ui/src/lib/api.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Step 1: Add the workspace package and test harness**

Use React, Vite, Vitest, Testing Library, and accessible DOM primitives. Avoid a component-library dependency in v0.1.

**Step 2: Write a failing app-shell test**

Assert project identity, accepted-Baseline state, primary navigation, connection status, and Chinese/English label treatment.

**Step 3: Implement the visual system and shell**

Use the approved charcoal/ivory analyst-ledger direction, tabular numerals, dense desktop layout, clear focus states, reduced-motion support, and a persistent Evidence Rail region.

**Step 4: Verify package tests and production build**

Run: `corepack pnpm --filter @frh/finance-ui test && corepack pnpm --filter @frh/finance-ui build`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: scaffold financial review console`

### Task 7: Overview, Candidate Inbox, and Evidence Rail

**Files:**
- Create: `apps/finance-ui/src/features/overview/project-overview.tsx`
- Create: `apps/finance-ui/src/features/candidates/candidate-inbox.tsx`
- Create: `apps/finance-ui/src/features/candidates/candidate-detail.tsx`
- Create: `apps/finance-ui/src/features/evidence/evidence-rail.tsx`
- Create: `apps/finance-ui/src/features/candidates/candidate-review-form.tsx`
- Create: corresponding `*.test.tsx` files
- Modify: `apps/finance-ui/src/app.tsx`

**Step 1: Write failing component tests**

Cover sorting by risk/period/source, status filters, exact decimal display, locator visibility, required reason, structured modify form, advanced JSON disclosure, disabled actions on integrity diagnostics, and stale-state refresh.

**Step 2: Verify RED**

Run: `corepack pnpm --filter @frh/finance-ui test`

**Step 3: Implement the screens against the typed API client**

Keep source evidence visible while reviewing. Use optimistic visual feedback only after the server returns the new version/hash and audit ID.

**Step 4: Verify tests and build**

Run: `corepack pnpm --filter @frh/finance-ui test && corepack pnpm --filter @frh/finance-ui build`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: review fact candidates with evidence rail`

### Task 8: Baseline Confirmation screen

**Files:**
- Create: `apps/finance-ui/src/features/baseline/baseline-confirmation.tsx`
- Create: `apps/finance-ui/src/features/baseline/baseline-confirmation.test.tsx`
- Modify: `apps/finance-ui/src/app.tsx`

**Step 1: Write failing tests**

Assert exact candidate hash, object counts, Claim statements and versions, visible `insufficient` labels, complete Claim selection, reviewer/reason inputs, explicit no-evidence-upgrade confirmation, stale-state handling, success audit display, and prevention of double submission.

**Step 2: Verify RED**

Run: `corepack pnpm --filter @frh/finance-ui test -- baseline-confirmation`

**Step 3: Implement the confirmation flow**

The UI sends expected hashes/versions from the current read model. It never synthesizes Claim status or evidence strength client-side.

**Step 4: Verify tests and production build**

Run: `corepack pnpm --filter @frh/finance-ui test && corepack pnpm --filter @frh/finance-ui build`

Expected: PASS.

**Step 5: Commit**

Commit: `feat: confirm initial research baseline`

### Task 9: Browser E2E and real-project evaluation handoff

**Files:**
- Create: `playwright.config.ts`
- Create: `tests/ui/review-console.e2e.ts`
- Create: `docs/guides/review-console.md`
- Create: `docs/verification/review-console-gate.md`
- Modify: `README.md`
- Modify: `docs/roadmap/2026-09-01-progress-and-frontend-evaluation.md`

**Step 1: Write E2E tests with a temporary real-shape project**

Cover Overview -> Candidate -> Evidence Rail -> stale rejection -> Baseline Confirmation. Use fixtures with real schema/shape but no copied source body or secret.

**Step 2: Run browser tests at 1440p**

Run: `corepack pnpm ui:e2e`

Expected: PASS in Chromium with screenshots retained only on failure.

**Step 3: Perform full repository gates**

Run:

```text
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm typecheck
corepack pnpm build
corepack pnpm ui:test
corepack pnpm ui:build
corepack pnpm ui:e2e
git diff --check
```

Expected: all PASS.

**Step 4: Run the guarded local API against the real NVDA project**

Verify counts/hashes against `C:\Users\Administrator\Research\NVDA` without copying the project into the repository. Do not print environment-variable values or full source bodies.

**Step 5: Record manual evaluation protocol**

Document start/stop/log commands and a score sheet for time to trust, information density, citation clarity, action confidence, context continuity, and visual professionalism.

**Step 6: Commit**

Commit: `test: verify local review console workflow`

