# Phase 1 Verification Gate

Date: 2026-08-30
Branch: `codex/nvda-mvp`
Scope: Codex-native local company research core, filesystem source of truth, rebuildable SQLite, one stdio MCP, and reference fixtures.

## Deterministic checks

| Check | Result | Evidence |
| --- | --- | --- |
| `corepack pnpm install --frozen-lockfile` | PASS | pnpm 10.23.0; lockfile unchanged |
| `corepack pnpm typecheck` | PASS | TypeScript exit 0 |
| `corepack pnpm test` | PASS | 31 test files, 115 tests |
| `corepack pnpm build` | PASS | TypeScript build exit 0 |
| CLI clean-project command check | PASS | init/status/import/index rebuild completed in a temporary project |
| Generic company E2E | PASS | prepare, deterministic Watchpoint/EvidenceLink match, bounded assessment, unresolved delta, Change commit, Proposal accept and baseline pointer |
| Minimal change fixture | PASS | unlabelled facts, grouped events, conflict retention, stable delta hashes, unresolved diagnostics |
| Historical reference fixture metadata integrity | PASS | official URL metadata, FactSchema, source locators, as-of dates, lineage fields; not a raw-source scan E2E |

## Acceptance story evidence

- Original source bytes are stored under a class-specific `sources/` path and are never overwritten when bytes change.
- Baselines record exact Claim versions; accepted/modified proposals create a complete accepted baseline and advance `acceptedBaselineId`.
- Same-upstream records are grouped into one event and are not treated as independent verification.
- Conflicted evidence remains `uncertain`.
- An unrelated price/event record is excluded from the Changes Inbox and retained in run diagnostics.
- Claim-level evidence ids and source locators remain visible as pointers.
- A rejected proposal leaves the active Claim content and version unchanged.
- Deleting `.research/index.sqlite` and rebuilding restores indexed documents and Claims without changing source files.
- The Codex Skill requires status-first, bounded context, evidence separation, citation preservation, and confirmation-gated Claim writes.
- The MCP surface exposes prepare, commit, and B-only compatibility scan; the Skill requires prepare before assessment and prohibits fixture answer injection.
- Assessment TOCTOU coverage: an old assessment hash is rejected after the same Fact changes; a newly prepared hash is required before commit.

## Metric snapshot

These are bounded fixture results, not live-provider performance claims:

- Fact validation: 8/8 historical expected facts parse and reference a declared source; critical validation errors: 0.
- Generic bounded scanner E2E: one deterministic Watchpoint/EvidenceLink path committed, one unmatched delta retained as unresolved, and one bounded `uncertain` assessment committed.
- Assessment continuity: `deltaInputHash` is part of the structured assessment contract and canonical output hash; commit cannot rely on deltaId/runId alone.
- Fixture answer-field boundary: minimal and E2E production Fact inputs contain no `affectedClaimIds`, `classificationHint`, `materialityHint`, or `evidenceLinkIds` fields.
- Citation metric implementation: unit coverage verifies the required-item denominator and invalid citation detection; no live full-document citation score is claimed.
- Key event misses in the minimal fixture: 0; historical fixture remains metadata/structured-excerpt based until an explicit local download run.

## Known limitations and risks

1. Baseline candidate generation is exposed through the MCP adapter and remains confirmation-gated; accepted baseline promotion is an explicit proposal/review responsibility.
2. The historical NVDA pack records official URLs and structured expectations but does not download or commit full source documents by default; real-original offline scan E2E remains blocked pending scanner design review and a permitted local source pack.
3. The current SQLite rebuild indexes document metadata and Claims first; the remaining domain tables are schema-ready and will be populated as their stores are implemented.
4. There is no custom finance UI, cloud backend, K-line workflow, or Codex Core modification by design.
5. Historical fixture content and third-party redistribution permissions must be rechecked before any downloaded material is committed or shared.

## Phase 2 gate

Do not start the custom finance UI from this branch until repeated dogfood sessions show useful context restoration, a trustworthy material-change signal, understood inbox false positives, accepted and rejected/modified proposals, and specific Codex-native UX limitations.
