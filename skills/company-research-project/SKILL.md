---
name: company-research-project
description: Run an evidence-backed company research workflow over a local Research Project Protocol directory.
---

# Company Research Project

Use this Skill for a company research project regardless of the company, venue, asset, or reference fixture.

## Required workflow

1. Call `research_project_status` first and read the project manifest.
2. State the research question, then call `research_context_get` for bounded context.
3. Keep facts, external signals, agent inference, and user judgment explicitly separate.
4. Import and inspect source documents through the `research_*` MCP tools. Preserve claim-level citations and resolvable source locators.
5. Follow the rule: prepare before assessment. Call `research_change_prepare` first; it returns bounded deltas and unresolved pointers without choosing an impact direction.
6. Use deterministic B-first matches for inbox eligibility. A bounded assessor may assess only a prepared delta, must return that delta's exact `deltaInputHash`, and its structured result must go through `research_change_commit`.
7. Use `research_change_scan` only as the B-only compatibility workflow. Treat conflict as uncertainty and do not hide high-impact uncertainty.
8. Never change an active Claim directly. Create an `UpdateProposal`; only user review can accept, modify, reject, or defer it.
9. Record user corrections as project-scoped rules and regression cases.

Do not recursively load `sources/`; request a specific source pointer when needed. The first MVP does not use K-line analysis. Do not present unverified signals as facts or user judgments as agent conclusions. Do not inject fixture answer fields into production Facts; use only prepared deltas and validated assessments.

For detailed rules, read `references/trust-policy.md` and `references/change-workflow.md`.
