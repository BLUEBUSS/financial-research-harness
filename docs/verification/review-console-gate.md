# Review Console Verification Gate

Date: 2026-09-04

## Scope and trust boundary

This gate verifies the local same-origin Review Console without treating synthetic browser fixtures as real research evidence. Automated mutation tests use a temporary company-generic project. The real NVDA acceptance uses only `GET` requests and writes only screenshots to `reports/ui-evals/`.

Real SEC update ingestion, new Fact review, change assessment, Proposal review, and the three-session live workflow remain pending.

## Automated gate

Run from the repository root:

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm typecheck
corepack pnpm build
corepack pnpm ui:test
corepack pnpm ui:typecheck
corepack pnpm ui:build
corepack pnpm ui:e2e
git diff --check
```

Browser coverage:

- the built React bundle is served by the local API from the same origin;
- the root injects exactly one process-memory session token into an empty meta placeholder and remains `no-store`;
- flat assets have strict MIME types and immutable cache headers;
- missing, linked, oversized, unknown, queried, nested, and encoded-traversal static targets fail closed;
- every HTML script/stylesheet entry and every referenced stylesheet font/image resolves to the validated flat asset map with the expected role and MIME type;
- remote/data references, non-asset absolute references, non-module entry scripts, missing CSS, reversed meta attributes, and duplicate meta content attributes fail before listening;
- the one exact script-free data-SVG favicon produces no `/favicon.ico` request or console 404;
- 1440px covers Overview -> Candidate list/detail -> Evidence locator -> review mutation -> hash refresh -> stale 409 -> Initial Baseline approval;
- a separate fixture covers pending -> accept -> Promote Fact -> persisted strict Fact, with no optimistic duplicate action;
- 1366px, 1024px, and 720px have no page-level horizontal overflow and preserve the main-before-Evidence reading order;
- at 1440px, long exact values and periods remain inside the Candidate panel, while both Claim titles remain geometrically separate from status/evidence badges;
- key 720px controls are at least 44px high;
- console errors, page errors, and request failures remain zero;
- Playwright screenshots are retained only on failure; network traces stay disabled so the process-local mutation header is never persisted.

Project E2E uses `@playwright/test` 1.62.1 with Chromium 151.0.7922.34. The fixture contains real domain shapes and synthetic company-generic content; it contains no copied filing body or secret.

Recorded results on the final Task 9 worktree state:

- static/local API focused: 6 files / 89 tests passed;
- root suite: 61 files / 460 tests passed;
- UI component suite: 9 files / 121 tests passed;
- Chromium project E2E: 5/5 passed twice consecutively;
- root and UI typecheck/build, frozen install, and `git diff --check`: passed;
- compiled `dist/src/local-api/server.js` resolved and served the repository UI build with no token in its URL.

The read-only evaluator has injected failure coverage for browser launch, context creation, page creation, fixture server startup/close, and the verification operation. Every acquired resource is closed in reverse order and the temporary fixture is removed even if server close fails. A pre-existing `reports/ui-evals` junction or screenshot-leaf link is rejected before any external write. Each screenshot is captured as a Buffer and published with an exclusive root-bound temp, final SHA-256 verification, and no-overwrite target promotion.

Before the server starts, the evaluator recursively snapshots every non-output project entry using type plus project-relative path and, for regular files, size plus SHA-256. It rejects symlinks, junctions, redirects, unknown entry types, more than 10,000 entries, files over 64 MiB, or aggregate input over 512 MiB. After all browser/server resources close, an exact second snapshot must match; tests prove simulated GET add/modify/delete and shutdown-time writes fail with only bounded relative paths and counts.

## Real NVDA read-only acceptance

Command:

```powershell
corepack pnpm ui:verify-readonly "C:\Users\Administrator\Research\NVDA"
```

Verified on 2026-09-04:

- project: `project_nvda`;
- Claims: 2;
- Candidates: 10;
- accepted Baseline: `candidate_project_nvda`;
- accepted Baseline Facts: 10;
- recent bounded audit events: 11;
- one Candidate detail and its resolved Evidence locator;
- browser method set: `GET` only;
- console errors, page errors, and request failures: 0;
- all project files outside `reports/ui-evals/` retained the same path, length, and last-write timestamp before and after the run.

Screenshots:

- `C:\Users\Administrator\Research\NVDA\reports\ui-evals\2026-09-03T21-58-59-251Z-overview.png`
- `C:\Users\Administrator\Research\NVDA\reports\ui-evals\2026-09-03T21-58-59-251Z-candidate-evidence.png`
- `C:\Users\Administrator\Research\NVDA\reports\ui-evals\2026-09-03T21-58-59-251Z-baseline-audit.png`

These screenshots demonstrate the accepted historical Baseline only. They do not establish that a real update replay has completed.

## User evaluation score sheet

Score each item from 1 (unacceptable) to 5 (interview-demo ready), then add one concrete reason.

| Metric | Score 1–5 | Evidence or reason |
| --- | ---: | --- |
| Time to trust |  | How quickly can you decide whether one Candidate is trustworthy? |
| Information density |  | Is the screen too dense, too sparse, or appropriately compact? |
| Citation clarity |  | Can you understand the source, parser, locator, and hash without opening the full filing? |
| Action confidence |  | Are accept/modify/reject/defer and Baseline confirmation consequences clear? |
| Context continuity |  | After navigation or reopening, is the research state easy to recover? |
| Visual professionalism |  | Does this look credible for a professional investment-research workflow? |

For debugging, attach only the viewport, route, candidate ID, source/locator identifiers, chosen action, bounded error code, before/after version and hash prefix, and a redacted screenshot. Never attach the session token, environment values, complete source body, complete artifact text, or project absolute path in public reports.
