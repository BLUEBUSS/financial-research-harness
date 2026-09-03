# Review Console Frontend Dependencies

Date: 2026-09-02

Scope: `apps/finance-ui`, the local single-user Review Console. Versions are pinned by the repository lockfile.

## Runtime

| Package | Resolved version | License | Use |
| --- | ---: | --- | --- |
| `react` | 19.2.8 | MIT | UI rendering |
| `react-dom` | 19.2.8 | MIT | Browser root |
| `zod` | 4.5.4 | MIT | Strict bounded API parsing |
| `@fontsource/newsreader` | 5.3.0 | OFL-1.1 | Editorial display typography, bundled locally |
| `@fontsource/ibm-plex-sans-condensed` | 5.3.0 | OFL-1.1 | Dense interface typography, bundled locally |
| `@fontsource/ibm-plex-mono` | 5.3.0 | OFL-1.1 | IDs, versions, hashes, and tabular metadata, bundled locally |

The font packages import Latin subsets only. Chinese glyphs use locally installed OS fallbacks; no remote font request or CDN is used.

## Build and test

The package uses Vite 8.2.2, Vitest 4.1.11, Testing Library, and jsdom. These are development-only and are not UI runtime dependencies.

The production build emits relative, external JavaScript and CSS asset references. It does not require inline scripts, inline styles, `eval`, a remote image, or a remote font source, so the output is compatible with the local API's same-origin CSP integration planned for Task 9.
