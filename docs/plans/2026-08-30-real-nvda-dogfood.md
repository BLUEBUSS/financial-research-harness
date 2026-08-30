# Real NVDA Dogfood Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a parser-first, company-generic ingestion and review pipeline, then use the fixed official NVDA Source Pack to complete one reproducible historical research replay without loading whole documents into the main research Agent context.

**Architecture:** Deterministic code downloads immutable originals, parses HTML/Inline XBRL/PDF into addressable `ParsedArtifact` records, and applies configuration-driven extraction rules to create reviewable `FactCandidate` records. Human-reviewed candidates alone become high-impact `VerifiedFact` records; the existing baseline, scanner, proposal, bounded-context, MCP, and CLI layers remain the reasoning and lifecycle core.

**Tech Stack:** Node.js 22, TypeScript, pnpm 10.23.0, Vitest, Zod, YAML, Cheerio for HTML/Inline XBRL, PDF.js for page-addressable PDF text, the existing local file/SQLite Research Core.

---

## Guardrails

- Work on branch `codex/nvda-real-dogfood` only.
- Use `corepack pnpm`; do not use an unknown global pnpm.
- Follow TDD for every behavior: add a failing test, run it, implement the minimum, rerun it.
- Keep runtime code company-generic. NVDA identifiers, concepts, labels, URLs, and keywords belong in a reference profile or Source Pack template.
- Do not commit downloaded NVIDIA, Microsoft, or TSMC originals.
- Do not place full HTML, PDF, transcript, or XBRL text in Agent/MCP responses.
- Network download checks are explicit opt-in checks; normal tests are offline and deterministic.
- SEC downloads require `FRH_SEC_USER_AGENT`; tests only check presence/behavior and never print a secret or real email.
- High-impact facts cannot enter baseline state without an `accepted` or `modified` review event.
- Commit after every task. Do not merge, push, or delete the branch.

## Task 1: Define the Source Pack contract

**Files:**

- Create: `src/ingestion/source-pack.ts`
- Create: `src/ingestion/source-pack.test.ts`
- Create: `fixtures/nvda/real/source-pack.yaml`
- Modify: `src/domain/index.ts`

**Step 1: Write failing schema tests**

Cover:

- a company-generic pack with baseline and update windows;
- required source id, title, publisher, source class, URL, format, and research window;
- optional expected period and extraction profile;
- rejection of duplicate ids, unsafe ids, unsupported protocols, and an empty baseline;
- rejection of SEC URLs when the entry does not declare the SEC request policy.

Expected public types:

```ts
export type SourcePack = z.infer<typeof SourcePackSchema>;
export async function readSourcePack(path: string): Promise<SourcePack>;
```

**Step 2: Run the focused test and confirm RED**

Run: `corepack pnpm vitest run src/ingestion/source-pack.test.ts`

**Step 3: Implement the minimum schema and YAML reader**

Keep the schema generic. Put the five approved official sources in `fixtures/nvda/real/source-pack.yaml`; do not include downloaded content or a personal SEC User-Agent.

**Step 4: Run focused and type checks**

Run:

```powershell
corepack pnpm vitest run src/ingestion/source-pack.test.ts
corepack pnpm typecheck
```

**Step 5: Commit**

```powershell
git add src/ingestion/source-pack.ts src/ingestion/source-pack.test.ts src/domain/index.ts fixtures/nvda/real/source-pack.yaml
git commit -m "feat: define source pack contract"
```

## Task 2: Download immutable originals and create a lock file

**Files:**

- Create: `src/ingestion/download-source.ts`
- Create: `src/ingestion/download-source.test.ts`
- Create: `src/ingestion/source-lock.ts`
- Modify: `src/cli.ts`
- Modify: `.gitignore`

**Step 1: Write failing downloader tests**

Use an injected `fetch` implementation or a local test server. Cover:

- SHA-256 content addressing and stable filenames;
- atomic write to `sources/originals/`;
- `source-pack.lock.json` fields: requested/final URL, observed time, media type, byte size, hash, ETag, Last-Modified;
- idempotent repeat download when bytes match;
- explicit failure when an existing source id resolves to different bytes without a new version;
- redirect capture;
- missing `FRH_SEC_USER_AGENT` fails closed for SEC hosts;
- logs and error objects never contain the environment variable value.

**Step 2: Run focused tests and confirm RED**

Run: `corepack pnpm vitest run src/ingestion/download-source.test.ts`

**Step 3: Implement downloader and thin CLI command**

Add:

```text
research source-pack download <project> <source-pack.yaml> [--window baseline|update]
```

The CLI returns metadata and paths only, never document bodies.

**Step 4: Ignore real originals while preserving templates**

Ignore project-local downloaded artifacts by directory/pattern without ignoring `fixtures/nvda/real/source-pack.yaml`.

**Step 5: Verify and commit**

Run:

```powershell
corepack pnpm vitest run src/ingestion/download-source.test.ts src/cli.test.ts
corepack pnpm typecheck
git diff --check
```

Commit: `feat: download immutable research sources`

## Task 3: Define ParsedArtifact and locator storage

**Files:**

- Modify: `src/domain/schemas.ts`
- Modify: `src/domain/types.ts`
- Modify: `src/domain/schemas.test.ts`
- Create: `src/parsing/artifact-store.ts`
- Create: `src/parsing/artifact-store.test.ts`

**Step 1: Write failing contract tests**

Define a discriminated `ParsedArtifactSchema` for:

- `text_block` with section and character range;
- `table_cell` with table/row/column labels;
- `xbrl_fact` with concept, value, unit, start/end/instant period;
- `pdf_page_text` with one-based page number.

Every artifact must include source document id/hash, normalized text or value, canonical locator, parser name/version, and warnings. Reject a locator that lacks the source hash or addressable position.

**Step 2: Run the focused tests and confirm RED**

Run: `corepack pnpm vitest run src/domain/schemas.test.ts src/parsing/artifact-store.test.ts`

**Step 3: Implement append-only JSONL storage**

Store artifacts below `extracted/<document-id>/<parser-version>/artifacts.jsonl` with a manifest containing artifact count, warnings, coverage, and input hash. A mismatched input hash must fail closed.

**Step 4: Verify and commit**

Run focused tests, `corepack pnpm typecheck`, and `git diff --check`.

Commit: `feat: store addressable parsed artifacts`

## Task 4: Parse HTML and Inline XBRL deterministically

**Files:**

- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Create: `src/parsing/html-parser.ts`
- Create: `src/parsing/html-parser.test.ts`
- Create: `src/parsing/xbrl-parser.ts`
- Create: `src/parsing/xbrl-parser.test.ts`
- Create: `fixtures/parsing/sample-inline-xbrl.html`

**Step 1: Add minimal parser dependencies**

Use the smallest maintained packages needed for DOM traversal. Record dependency and license changes in the existing source/license documentation if applicable.

**Step 2: Write failing tests against a small synthetic fixture**

Cover:

- script/style/navigation removal;
- stable heading/section association;
- whitespace normalization without changing numbers;
- table row/column labels;
- Inline XBRL concept, sign, scale, decimals, unit, context, and period;
- duplicate fact handling;
- warnings for unsupported or malformed values;
- stable locators across repeat runs.

Do not copy long passages from real filings into the repository fixture.

**Step 3: Implement parsers**

Parser output is `ParsedArtifact[]` plus coverage/warnings. It must not create investment conclusions or claims.

**Step 4: Verify and commit**

Run focused tests, typecheck, build, and diff check.

Commit: `feat: parse html and inline xbrl sources`

## Task 5: Parse PDF text by page

**Files:**

- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Create: `src/parsing/pdf-parser.ts`
- Create: `src/parsing/pdf-parser.test.ts`
- Create: `fixtures/parsing/sample-transcript.pdf`

**Step 1: Write failing tests**

Use a tiny generated/licensed fixture. Cover:

- one `pdf_page_text` group per one-based page;
- stable reading order for simple text;
- page-aware locators with source hash;
- encrypted, image-only, empty, and malformed PDF diagnostics;
- no full-document body in the parser summary object.

**Step 2: Implement with PDF.js**

Make page extraction deterministic. Surface low text coverage as a warning; do not silently treat it as success.

**Step 3: Verify and commit**

Run focused tests, typecheck, build, and diff check.

Commit: `feat: parse page-addressable pdf text`

## Task 6: Generate FactCandidates from a company profile

**Files:**

- Create: `src/candidates/extraction-profile.ts`
- Create: `src/candidates/extraction-profile.test.ts`
- Create: `src/candidates/generate-candidates.ts`
- Create: `src/candidates/generate-candidates.test.ts`
- Create: `fixtures/nvda/real/extraction-profile.yaml`

**Step 1: Write failing profile tests**

Support configuration-driven rules for:

- entity aliases;
- XBRL concepts/labels and expected units;
- allowed sections;
- narrative keywords and predicates;
- risk tier;
- expected period behavior.

Reject executable expressions, empty match criteria, unsafe regexes, and unknown artifact types.

**Step 2: Write failing candidate-generation tests**

Cover:

- deterministic financial candidates from XBRL/table artifacts;
- bounded narrative excerpts selected by section/entity/keyword;
- candidate provenance back to one or more artifact locators;
- stable candidate ids/hashes;
- diagnostics rather than silent omission for conflicting values;
- no prefilled Claim impact, materiality conclusion, or directional answer.

**Step 3: Implement profile and generator**

The NVDA profile contains the two agreed research themes, but runtime branches only on generic rule types.

**Step 4: Verify and commit**

Run focused tests, typecheck, build, and diff check.

Commit: `feat: generate reviewable fact candidates`

## Task 7: Add auditable Candidate review and promotion

**Files:**

- Modify: `src/domain/schemas.ts`
- Modify: `src/domain/types.ts`
- Create: `src/candidates/candidate-store.ts`
- Create: `src/candidates/candidate-store.test.ts`
- Create: `src/candidates/review.ts`
- Create: `src/candidates/review.test.ts`
- Modify: `src/cli.ts`
- Modify: `src/evidence/fact-gate.ts`

**Step 1: Write failing state-machine tests**

Candidate states:

```text
pending_review -> accepted | modified | rejected | deferred
deferred -> accepted | modified | rejected
```

Every review event records candidate version/hash, before/after, action, reviewer, reason, and reviewed time. Reject stale versions, invalid transitions, and attempts to edit the original parsed artifact.

**Step 2: Write failing promotion tests**

Cover:

- `accepted` maps the normalized candidate to a Fact;
- `modified` requires explicit corrected fields and preserves before/after;
- `rejected/deferred/pending_review` cannot create a Fact;
- high-impact Fact creation without a review event fails closed;
- low-risk metadata never enters the Facts collection.

**Step 3: Implement JSONL canonical state and Markdown review view**

Add thin CLI commands:

```text
research candidate list <project> [--status pending_review]
research candidate review <project> <candidate-id> --action <accept|modify|reject|defer> [--reason ...]
research candidate promote <project> <candidate-id>
```

CLI/MCP output may include one bounded excerpt and locator, never a whole source body.

**Step 4: Verify and commit**

Run focused tests, all CLI tests, typecheck, build, and diff check.

Commit: `feat: review and promote fact candidates`

## Task 8: Bootstrap the real reference project without committing originals

**Files:**

- Create: `src/dogfood/bootstrap.ts`
- Create: `src/dogfood/bootstrap.test.ts`
- Create: `fixtures/nvda/real/research-project.yaml`
- Create: `fixtures/nvda/real/watchpoints.yaml`
- Create: `fixtures/nvda/real/README.md`
- Modify: `docs/guides/nvda-dogfood.md`

**Step 1: Write failing bootstrap tests**

Cover:

- destination supplied by the user, never hardcoded;
- safe refusal when the directory is non-empty unless it is the matching project;
- source-pack/profile/watchpoint templates copied without raw documents;
- two initial Claim drafts, 3–4 Watchpoints, and about three Relationships remain pending until the normal baseline workflow accepts them;
- repeated bootstrap is idempotent.

**Step 2: Implement bootstrap command**

Add:

```text
research dogfood init <project-root> --case nvda
```

The default documentation example is `C:\Users\Administrator\Research\NVDA`, but the code accepts any safe path.

**Step 3: Verify and commit**

Run focused tests, typecheck, build, and diff check.

Commit: `feat: bootstrap real research dogfood project`

## Task 9: Orchestrate baseline and update replay

**Files:**

- Create: `src/dogfood/run.ts`
- Create: `src/dogfood/run.test.ts`
- Modify: `src/cli.ts`
- Modify: `docs/guides/nvda-dogfood.md`

**Step 1: Write failing orchestration tests**

Test with offline local artifacts and mocked downloads:

- `baseline` runs download/import -> parse -> candidate generation -> stops at review;
- after 8–12 accepted/modified candidates, baseline build/promotion uses the existing pointer contract;
- `update` parses only new/changed locked sources;
- update stops at review before new high-impact Facts exist;
- after review, existing `prepareChangeRun` and scanner contracts are invoked;
- rerunning the same pack is stable and does not duplicate artifacts, candidates, Facts, or Changes;
- summary contains ids/counts/coverage/diagnostics only, never raw full text.

**Step 2: Implement resumable commands**

Add:

```text
research dogfood run <project> --window baseline
research dogfood run <project> --window update
research dogfood status <project>
```

Each stage writes a checkpoint so a failed parse or pending human review is resumable without guessing state.

**Step 3: Verify and commit**

Run focused tests, existing scanner E2E, typecheck, build, and diff check.

Commit: `feat: orchestrate historical research replay`

## Task 10: Prove the offline pipeline and prepare real dogfood acceptance

**Files:**

- Create: `tests/e2e/parser-first-dogfood.test.ts`
- Create: `src/evals/fact-candidate-quality.ts`
- Create: `src/evals/fact-candidate-quality.test.ts`
- Create: `docs/verification/phase-1.5-gate.md`
- Modify: `docs/guides/nvda-dogfood.md`
- Modify: `README.md`

**Step 1: Write the offline E2E first**

The test must exercise:

```text
Source Pack
  -> immutable originals
  -> ParsedArtifacts
  -> FactCandidates
  -> human review fixtures
  -> VerifiedFacts
  -> accepted Baseline
  -> update delta
  -> bounded assessment
  -> Proposal
  -> new Baseline pointer
```

Assert that no Agent-facing summary contains the known sentinel text placed outside bounded excerpts.

**Step 2: Add candidate quality metrics**

Measure at least:

- candidate precision against reviewed records;
- locator resolution rate;
- value/unit/period/entity correctness;
- accept/modify/reject/defer counts and reasons;
- parser coverage and explicit failure count.

Do not invent target accuracy from one replay. Report measured numerator/denominator and retain review records.

**Step 3: Run the full offline gate**

Run:

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm typecheck
corepack pnpm build
git diff --check
git status --short --branch
```

**Step 4: Perform the opt-in live replay**

Only after offline checks pass:

1. set `FRH_SEC_USER_AGENT` outside the repository;
2. initialize a user-selected external research directory;
3. download the fixed official Source Pack;
4. record hashes and parser coverage;
5. review 8–12 baseline FactCandidates;
6. promote the baseline;
7. process the update window;
8. review proposals and create the new baseline;
9. repeat recovery in a fresh Codex task;
10. append three dogfood session records.

The live replay is an acceptance action, not a unit test. If a source changed or blocks automated retrieval, record the exact source-level failure and keep the offline gate authoritative for code regression.

**Step 5: Commit**

Commit: `test: prove parser-first dogfood workflow`

## Phase 1.5 Acceptance Gate

The phase is complete only when all conditions are true:

1. Full offline checks pass from a frozen install.
2. The five-source manifest is locked with local hashes; no originals are committed.
3. One baseline and one quarterly update are replayed.
4. The baseline has two active Claims, 8–12 reviewed Facts, 3–4 Watchpoints, and the agreed core Relationships.
5. Every Verified Fact resolves to the locked source hash and an addressable locator.
6. High-impact Facts have explicit review events.
7. Parser gaps and unresolved candidates remain visible.
8. The scanner produces auditable Changes and user-reviewed Proposals.
9. A fresh task recovers the accepted baseline without loading full source documents.
10. Three dogfood sessions and candidate-quality measurements are recorded.

## Explicit Non-goals

- Production frontend or custom financial UI;
- continuous crawling, scheduling, or notifications;
- vector database or full-document RAG;
- K-line, portfolio, multi-company graph, cloud, or multi-user support;
- autonomous promotion of high-impact facts or investment judgments;
- modification of Codex Core.
