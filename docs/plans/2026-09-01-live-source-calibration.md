# Live Source Calibration Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Calibrate the company-generic parser/profile contracts against locked real NVIDIA filings so the live baseline produces 8–12 auditable consolidated FactCandidates without expanding Agent context.

**Architecture:** Preserve immutable live originals and old parser artifacts. Add generic XBRL context semantics, a PDF narrative rule, bounded diagnostics, and an explicit checkpoint archive/reset path; then rerun the real baseline with versioned parser/profile inputs.

**Tech Stack:** Node.js 22+, TypeScript, Zod, Cheerio, PDF.js, YAML, Vitest, better-sqlite3 mutexes, existing Research Core stores.

---

## Guardrails

- Runtime code remains company-generic; all NVIDIA/TSMC values stay in fixtures/profile data.
- Do not delete or overwrite live originals, source lock, prior artifacts, or dogfood evidence.
- Do not print or persist `FRH_SEC_USER_AGENT`.
- Do not auto-review candidates, promote Facts, or activate a baseline.
- Do not implement a full SEC section parser in this batch.
- Use `corepack pnpm`; TDD; one commit per task; no push.

### Task 1: Represent XBRL context scope and dimensions

**Files:**

- Modify: `src/domain/schemas.ts`
- Modify: `src/parsing/xbrl-parser.ts`
- Modify: `src/parsing/xbrl-parser.test.ts`
- Modify: `src/parsing/artifact-store.test.ts`

**Step 1: Write failing schema/parser tests**

Cover consolidated context, one/multiple explicit dimensions, typed dimension, unknown segment/scenario content, stable repeat parse, and ArtifactStore roundtrip/tamper hash.

**Step 2: Run RED**

```powershell
corepack pnpm vitest run src/parsing/xbrl-parser.test.ts src/parsing/artifact-store.test.ts
```

**Step 3: Implement the minimum generic contract**

Add `contextScope` and bounded `dimensions` to `xbrl_fact`. Never infer consolidated when segment/scenario contains unsupported children.

**Step 4: Verify and commit**

Run focused tests, typecheck, build, and diff check.

Commit: `feat: preserve xbrl context semantics`

### Task 2: Filter candidates by context scope and calibrate the real profile

**Files:**

- Modify: `src/candidates/extraction-profile.ts`
- Modify: `src/candidates/extraction-profile.test.ts`
- Modify: `src/candidates/generate-candidates.ts`
- Modify: `src/candidates/generate-candidates.test.ts`
- Modify: `fixtures/nvda/real/extraction-profile.yaml`

**Step 1: Write failing rule/generation tests**

Cover allowed scope validation, consolidated-only matching, dimensional exclusion diagnostics, exact unit matching, candidate identity changes when scope changes, and expected 10 synthetic consolidated candidates across baseline source scopes.

**Step 2: Run RED**

```powershell
corepack pnpm vitest run src/candidates/extraction-profile.test.ts src/candidates/generate-candidates.test.ts
```

**Step 3: Implement and calibrate**

Use `us-gaap:Revenues`, `us-gaap:GrossProfit`, `iso4217:USD`, and consolidated scope in fixture data. Do not reference context IDs.

**Step 4: Verify and commit**

Commit: `fix: calibrate consolidated financial candidates`

### Task 3: Support bounded PDF narrative candidates

**Files:**

- Modify: `src/candidates/extraction-profile.ts`
- Modify: `src/candidates/generate-candidates.ts`
- Modify: corresponding tests
- Modify: `fixtures/nvda/real/extraction-profile.yaml`

**Step 1: Write failing tests**

Cover source/entity scope, literal keywords, page locator, keyword-centered <=600 excerpt, stable identity, and absence of answer fields.

**Step 2: Implement generic `pdf_page_text` narrative rule**

Refactor the bounded excerpt helper so text and PDF narrative candidates share behavior. Configure only the TSMC rule as PDF narrative.

**Step 3: Verify and commit**

Commit: `feat: generate bounded pdf narrative candidates`

### Task 4: Bound Agent-facing diagnostics

**Files:**

- Modify: `src/dogfood/run.ts`
- Modify: `src/dogfood/run.test.ts`
- Create: `src/dogfood/diagnostics.ts`
- Create: `src/dogfood/diagnostics.test.ts`
- Modify: `src/cli.test.ts`

**Step 1: Write failing aggregation tests**

Use hundreds of repeated warnings. Assert stable codes/counts, bounded samples, separate full diagnostics path/hash, and a strict response-size ceiling without source bodies.

**Step 2: Implement internal/full versus Agent-facing/bounded storage**

Persist full diagnostics atomically below `.research/dogfood/`; checkpoint/result contain counts, grouped summaries, path and hash only.

**Step 3: Verify and commit**

Commit: `fix: bound live parser diagnostics`

### Task 5: Archive and reset derived dogfood checkpoints safely

**Files:**

- Create: `src/dogfood/reset.ts`
- Create: `src/dogfood/reset.test.ts`
- Modify: `src/cli.ts`
- Modify: `src/cli.test.ts`
- Modify: `docs/guides/nvda-dogfood.md`

**Step 1: Write failing safety tests**

Cover archive path/hash/reason, originals and source lock preservation, no-active-checkpoint behavior, and refusal when candidate reviews, promoted Facts, or accepted baseline exist.

**Step 2: Implement explicit reset command**

Use atomic rename/archive and existing mutex patterns. Never recursively delete project state.

**Step 3: Verify and commit**

Commit: `feat: archive derived dogfood checkpoints`

### Task 6: Run offline gates and prepare live recalibration

**Files:**

- Modify: `docs/verification/phase-1.5-gate.md`
- Modify: `docs/guides/nvda-dogfood.md`
- Modify: `README.md`

**Step 1: Run focused and full checks**

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm test
corepack pnpm test
corepack pnpm typecheck
corepack pnpm build
git diff --check
```

**Step 2: Document live calibration evidence**

Record that offline regression passes while real candidate count remains pending until the manual rerun. Do not record live accuracy before review.

**Step 3: Commit**

Commit: `docs: prepare live baseline recalibration`

### Task 7: Main-controller live acceptance

This is not delegated implementation work.

1. Review code and merge locally only after all gates pass.
2. Archive/reset the existing zero-candidate baseline checkpoint with a recorded reason.
3. Reuse the locked originals and run baseline with `xbrl-v2`/new profile hashes.
4. Assert bounded output and 8–12 pending candidates.
5. Produce a candidate review sheet for the user; do not review automatically.
