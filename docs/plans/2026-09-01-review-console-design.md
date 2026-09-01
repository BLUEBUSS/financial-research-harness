# Initial Baseline Approval and Review Console Design

> Status: Approved
>
> Date: 2026-09-01
>
> Product boundary: local single-user financial research workbench

## 1. Outcome

The next release turns the existing company-generic Research Core into a locally usable review product. It must let the owner understand what is known, inspect provenance, review Fact candidates, and explicitly activate an initial Baseline without confusing verified Facts with investment Claims.

The real NVDA project is the first acceptance case, not a runtime product boundary.

## 2. Approved decisions

- Activate `claim_demand` and `claim_supply` as working Claims.
- Preserve `evidenceStrength: insufficient`; activation records ownership of a hypothesis, not stronger evidence.
- Treat Claim activation and accepted Baseline publication as one recoverable approval boundary.
- Build a local `Research Core local API + React/Vite Review Console`.
- Use the real project state for acceptance and the interview demo; synthetic fixtures remain test inputs only.
- Keep Codex as the deep-research and long-running execution surface.

## 3. Approaches considered

### A. Local API plus React/Vite — selected

Research Core remains framework-neutral. A loopback-only Node API exposes bounded read models and guarded commands. A React/Vite UI renders the professional review workflow.

This provides the clearest domain boundary, the fastest UI iteration, and a future path to a desktop shell without coupling the core to Electron, Next.js, or Codex internals.

### B. Next.js full-stack application

This reduces initial routing boilerplate but introduces server/runtime conventions that add little value to a local single-user product and make the domain boundary less explicit.

### C. Static report plus CLI mutations

This is cheapest to build but cannot adequately test review confidence, stale-state handling, source navigation, or the 3–5 minute interactive demo.

## 4. Trust boundary: initial Baseline approval

Fact acceptance does not activate Claims. The initial Baseline approval accepts an exact candidate snapshot and an exact set of draft Claim versions.

The approval request contains:

- project ID and candidate ID;
- expected candidate SHA-256;
- the complete approved Claim ID set;
- expected Claim versions and content hashes;
- reviewer and non-empty reason.

For every approved Claim the transaction changes only:

- `status: draft -> active`;
- `version: n -> n + 1`;
- `userConfirmedAt` and `updatedAt` to the approval time.

It preserves statement, evidence strength, evidence links, risks, catalysts, invalidation conditions, open questions, and Markdown body.

The accepted Baseline stores the post-activation Claim versions. The manifest pointer is the commit marker and is written last. A content-addressed approval journal records before/after hashes and supports deterministic forward recovery after interruption. Unexpected file contents, stale versions, a changed candidate, a partial Claim set, or an existing accepted Baseline fail closed.

The journal hashes and commit receipt detect crashes and non-malicious corruption; they are not cryptographic signatures against an attacker who already has project write access. Resistance to malicious local rewriting requires an external signing key or an immutable audit store outside the writable project boundary.

## 5. Runtime architecture

```text
Browser on 127.0.0.1
  -> Review Console (React/Vite)
  -> loopback Local API
  -> bounded read models / guarded domain commands
  -> Research Core stores
  -> local company project folder

Codex
  -> MCP / Skill
  -> the same Research Core stores
```

The UI never writes files directly. All mutations reuse the same domain services used by CLI/MCP. The API binds only to `127.0.0.1`, validates Host and Origin, and requires an in-memory per-process session token on mutation requests. The token is delivered by a same-origin bootstrap endpoint and is never persisted in the project.

## 6. First-version information architecture

### Project Overview

- project identity and accepted Baseline state;
- source/parser coverage and bounded diagnostics;
- active/draft Claims and evidence-strength labels;
- pending review counts and recent audit activity;
- explicit next required action.

### Candidate Inbox

- dense sortable list, defaulting to risk, period, then source;
- status filters for pending, accepted, modified, rejected, deferred, and promoted;
- value, unit, period, entity, source class, parser, and locator at a glance;
- accept, modify, reject, and defer with mandatory reason;
- modify uses a structured form, with an advanced JSON mode behind disclosure.

### Evidence Rail

- persistent right-side panel for source identity and locator;
- bounded source excerpt or structured XBRL context only;
- source class, parser version, source hash, context scope, and dimensions;
- no full filing body in ordinary API responses or UI logs.

### Baseline Confirmation

- exact candidate hash and included object counts;
- each Claim's statement, status, evidence strength, version, open questions, and invalidation conditions;
- separate confirmation that activation does not upgrade evidence strength;
- reviewer and reason;
- stale-state errors require refresh and never auto-retry a mutation.

Change Inbox and Proposal Review follow after the initial Baseline is accepted and the real update replay is available.

## 7. Visual direction

The interface is a dense analyst ledger, not a consumer finance dashboard. It uses a restrained charcoal/ivory base, document-like typography, tabular numerals, and precise amber/red/green semantic accents. The memorable element is the persistent Evidence Rail: every decision remains visually attached to its source and locator.

Target environment is Windows desktop at 1440p in current Chrome or Edge. Chinese is primary; original English financial labels and source fields remain visible.

## 8. API surface

First read endpoints:

- `GET /api/project`
- `GET /api/candidates`
- `GET /api/candidates/:id`
- `GET /api/baseline-candidate`
- `GET /api/audit/recent`

First mutation endpoints:

- `POST /api/candidates/:id/review`
- `POST /api/candidates/:id/promote`
- `POST /api/baseline-candidate/:id/approve-initial`

All DTOs use strict schemas. Responses contain bounded fields, stable object pointers, counts, hashes, and actionable error codes. They do not contain environment-variable values or unbounded source bodies.

## 9. Failure behavior

- stale version/hash: HTTP 409 with a refresh-required code;
- invalid project or candidate identity: HTTP 422, no writes;
- tamper/integrity/recovery state: HTTP 503 with mutation controls disabled;
- missing locator/artifact: show diagnostic and disable acceptance if the domain gate requires it;
- API unavailable: retain the current screen, show disconnected state, never imply the action succeeded;
- successful mutation: return the new object version/hash and audit ID.

## 10. Acceptance

Automated gates:

- domain unit and crash-recovery tests;
- local API contract/security/integration tests using temporary projects;
- React component tests for all review states;
- browser E2E at 1440p for overview, evidence inspection, stale review rejection, and initial Baseline approval;
- frozen install, full existing tests, typecheck, production builds, and diff check.

Manual acceptance uses the real NVDA project and records 1–5 scores for time to trust, information density, citation clarity, action confidence, context continuity, and visual professionalism.

## 11. Non-goals

- no authentication, cloud database, sync, multi-tenancy, or deployment;
- no K-line-first dashboard, trading, recommendations, or price prediction;
- no general chat clone;
- no full document editor or unbounded filing viewer;
- no Codex Core fork.
