# Change Workflow

1. Read the latest accepted baseline and current project coverage.
2. Import new originals without overwriting earlier files.
3. Validate extracted facts and source locators.
4. Call `research_change_prepare` before assessment; it returns bounded deltas and unresolved pointers.
5. Never inject fixture answer fields into production Facts. Group one event's sources and preserve lineage and conflicts.
6. Apply deterministic Watchpoint/Relationship/EvidenceLink matching and materiality boundaries before adding an agent explanation.
7. Send only a prepared delta to a bounded structured assessor. The assessor must return the exact `deltaInputHash` from prepare, then call `research_change_commit` for validation and persistence.
8. Put material changes in the inbox with affected Claim ids and evidence pointers; unmatched or rejected items remain unresolved.
9. Create a proposal for durable judgment changes; user review is the only activation boundary.
10. Keep scan diagnostics separate from long-term research state.
