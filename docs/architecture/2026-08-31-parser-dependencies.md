# Parser dependency note

Task 4 adds two narrowly scoped runtime dependencies:

- `cheerio` 1.2.0, MIT, used for deterministic HTML/Inline XBRL DOM traversal.
- `pdfjs-dist` 6.3.289, Apache-2.0, used for page-addressable PDF text extraction in Task 5.

No implementation was migrated from Antlyst or another private codebase. The parser fixtures are original synthetic materials and contain no third-party source text.
