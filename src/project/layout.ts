export const PROJECT_DIRECTORIES = [
  "sources/official",
  "sources/external/customers",
  "sources/external/suppliers",
  "sources/external/competitors",
  "sources/external/industry",
  "sources/external/policy",
  "sources/user/uploads",
  "sources/user/notes",
  "extracted/documents",
  "research/company",
  "research/claims",
  "research/relationships",
  "research/events",
  "research/watchpoints",
  "research/notes",
  "changes/inbox",
  "changes/reviewed",
  "changes/runs",
  "proposals/pending",
  "proposals/accepted",
  "proposals/rejected",
  "reports/briefs",
  "reports/deep-dives",
  "reports/memos",
  "corrections",
  ".research/cache",
  ".research/logs",
  ".research/locks"
] as const;

export const PROJECT_AGENTS = `# Company Research Project

Read the project status and bounded context before starting research.

Use the \`company-research-project\` Skill and the local \`research_*\` MCP tools. Start with \`research_project_status\` and \`research_context_get\`.

- Treat \`sources/\` as read-only. Add originals only through controlled import.
- Keep facts, external signals, agent inference, and user judgment separate.
- Never change an active Claim directly. Create, review, and receive user confirmation for an UpdateProposal first.
- Preserve claim-level citations and source locators.
- Do not recursively load all source files by default.
`;

export const PROJECT_README = `# Company Research Project

This directory follows the Financial Research Project Protocol. It is company-generic and keeps user-readable research state separate from runtime indexes.

- Original materials live under \`sources/\` and are append-only.
- Long-term research state lives under \`research/\`.
- Proposed judgment updates live under \`proposals/\` until user review.
- Runtime indexes under \`.research/\` can be rebuilt.
`;
