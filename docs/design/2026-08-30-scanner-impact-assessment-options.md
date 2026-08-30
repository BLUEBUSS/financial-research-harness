# Scanner Impact Assessment Options

Status: Accepted

Decision date: 2026-08-30

Product decision: Use **B-first + bounded A**. Deterministic Watchpoint/rule matching controls Phase 1 inbox eligibility; a structured Codex assessor operates only on prepared, bounded deltas and cannot bypass source, citation, conflict, materiality, or user-confirmation gates.

Scope: design only. This note does not change the scanner API or implement an Agent assessor.

## Problem statement

The current scanner can group fact records, but fixture-only fields such as `affectedClaimIds`, `classificationHint`, `materialityHint`, and `evidenceLinkIds` currently provide the answer in advance. They are useful as golden expectations, not as the production source of Claim impact. A dogfood-ready scanner must derive an auditable delta, identify candidate Claim links, and keep model explanation separate from deterministic trust gates.

## Option A: prepare delta -> Agent structured assessment -> deterministic validation/commit

### Flow

```text
accepted baseline + current project files
  -> deterministic prepare-delta
  -> bounded Codex context with Claim/Watchpoint/Evidence pointers
  -> Agent returns structured ImpactAssessment
  -> schema, citation, source-policy and materiality validation
  -> persist Change / Proposal / run diagnostics
```

`prepare-delta` compares Facts, Relationships and Events against the accepted baseline without deciding the investment direction. The Agent may propose affected Claims, classification, rationale, missing evidence and follow-up questions. The validator enforces hard floors and rejects unsupported links before anything enters canonical state.

### Strengths

- Handles novel relationships, new Claims and language variation better than a fixed rule table.
- Matches the Codex-native workflow: the Skill assembles bounded context, asks the Agent for a typed assessment, and MCP persists only validated artifacts.
- Makes model reasoning inspectable when the assessment records input pointers, output, citations and validator results.

### Risks and controls

- Model hallucination or over-linking: require every affected Claim and evidence link to resolve to project objects; otherwise return `uncertain` or exclude the candidate.
- Model drift: store assessor version, prompt/template version, input hashes, output hash and run id; golden cases remain regression tests.
- Uncalibrated materiality: the Agent may explain but cannot lower deterministic hard-rule materiality or turn a conflict into a directional result.
- Higher latency/cost: keep the first pass bounded and call the Agent only for deltas that pass deterministic relevance gates.

## Option B: deterministic Watchpoint/rule matching -> Agent explanation

### Flow

```text
accepted baseline + current project files
  -> deterministic entity/predicate/evidence/watchpoint matching
  -> hard materiality/classification boundary
  -> bounded Codex context
  -> Agent explains impact, conflict and unknowns
  -> persist Change / Proposal / run diagnostics
```

Rules match a delta to Claim evidence links, related entities, active Watchpoints, invalidation conditions, known predicates, source lineage and data gaps. The Agent does not decide whether an unmatched fact matters; it only explains a matched candidate and can create a reviewable `new_claim` candidate when the deterministic output explicitly allows that path.

### Strengths

- Strongest precision and reproducibility for high-trust changes.
- Easier to audit: the match rule, input pointers and hard materiality reason are deterministic.
- Lower model dependency and latency for routine filing, guidance and Watchpoint changes.

### Risks and controls

- Recall failure for novel signals or paraphrased Chinese text: use language-aware entity aliases, predicate tags, Claim/Watchpoint pointers and a separate unresolved-delta queue; do not silently drop unmatched facts.
- Rule maintenance can become a hidden domain fork: keep rules project-configurable, versioned and generic; no company-specific code paths.
- Overly broad matching can create inbox noise: require a resolved relation or Watchpoint and preserve false-positive corrections as project eval cases.

## Comparison

| Dimension | A: Agent assessment after delta | B: Rules/Watchpoints before explanation |
| --- | --- | --- |
| Novel-claim recall | Higher | Lower unless an unresolved queue is reviewed |
| Routine-change precision | Medium until validated | Higher |
| Deterministic reproducibility | Delta and validator only | Match, floor, and validator |
| Model dependence | Higher | Lower |
| Codex-native fit | Strong; Skill orchestrates typed assessment | Strong; MCP/rules do first pass, Skill asks for explanation |
| Chinese support | Bounded context plus Agent language ability | Requires Unicode matching, aliases, tags, and unresolved queue |
| Audit burden | Must preserve full assessor provenance | Must preserve rule-match provenance; simpler model record |
| Best Phase 1 use | Complex or novel deltas | High-trust material-change inbox |

## Accepted design

Use B as the Phase 1 default for high-trust inbox eligibility, with an A-shaped assessor only after a deterministic delta has been prepared and bounded. In practice:

1. Deterministically produce a complete delta and candidate links from Claims, EvidenceLinks, Relationships, Watchpoints, source lineage and project rules.
2. Do not discard unmatched deltas; put them in diagnostics/unresolved review with an explicit reason.
3. Let the Codex Agent explain matched candidates and propose `uncertain`/`new_claim` follow-ups in a strict structured response.
4. Run all outputs through deterministic validation before writing Change or UpdateProposal.

The first implementation batch must also remove fixture-only answer fields from production Fact input. `affectedClaimIds`, `classificationHint`, `materialityHint`, and `evidenceLinkIds` may remain in golden expected-output files, but they cannot be accepted as the scanner's production source of truth.

The Research Core does not call a model directly. The Codex Skill orchestrates the bounded structured assessment; MCP validates and persists only accepted outputs with assessor provenance.

This preserves B's precision and auditability while retaining A's ability to explain Chinese or novel evidence. It also keeps a clear future extension point without changing the current API in this review step.

## Assessor and provenance contract to decide later

Any future structured assessment should retain:

- `runId`, accepted `baselineId`, and project id;
- assessor kind (`deterministic`, `codex_agent`, or `human_review`);
- ruleset/prompt/schema version and model identifier when applicable;
- input object ids, source locators, content hashes and bounded-context selection reasons;
- raw structured output or a content-addressed pointer, output hash and validator result;
- materiality floor and rules that prevented downgrade;
- conflict groups, unresolved candidates and exclusion reasons;
- user review decision, rationale and correction/eval linkage.

No assessor output may directly mutate an active Claim. The only durable judgment write remains a user-reviewed UpdateProposal.

## Historical fixture boundary

The current historical reference pack validates official URL metadata, structured expected Facts and expected Change references. It has not yet completed an offline scan E2E from downloaded real originals. That claim remains blocked until the product review selects the assessment design and a permitted local source pack is run end to end.
