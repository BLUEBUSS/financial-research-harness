# Local Review Console Guide

Date: 2026-09-04

The Review Console is a local, single-project research interface. Its production path is deliberately same-origin: the Node local API serves the built React application and the bounded research API from one IPv4 loopback origin. The browser never receives a project-root selector and never writes research files directly.

## Prerequisites

- Windows with Node.js 22 or newer;
- repository-managed `corepack pnpm` 10.23.0;
- a valid Financial Research Harness project directory;
- Chromium installed for browser gates with `corepack pnpm exec playwright install chromium`.

Do not put credentials, a SEC User-Agent, source bodies, or a session token in commands, URLs, screenshots, or issue reports.

## Build

From the repository root:

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm ui:build
```

The production bundle is generated under `apps/finance-ui/dist`. The local API refuses to start when `index.html`, the `assets` directory, or any allowed asset is missing, linked, unsupported, or above its size boundary. It also verifies the complete HTML entry graph and every local `url(...)` referenced by its stylesheet, so a missing entry chunk or font fails before the listener opens. `index.html` must contain exactly the canonical empty `<meta name="research-session" content="" />` placeholder once. Its only non-asset link exception is the exact script-free data-SVG favicon, which prevents an implicit `/favicon.ico` request without relaxing script or stylesheet validation.

## Start

Choose one explicit project and one unprivileged port:

```powershell
corepack pnpm research ui "C:\path\to\Research\COMPANY" --port 43123
```

Equivalent shorthand:

```powershell
corepack pnpm research:ui "C:\path\to\Research\COMPANY" --port 43123
```

Open the loopback URL printed as the `url` field. The URL never contains the session token. The token is generated in memory for each process and injected only into the one no-store root HTML response.

For write-path acceptance, use only this production same-origin server. `ui:dev` is for component development and does not provide an approved Vite proxy or a trusted mutation path.

## Stop

Keep the server in the foreground and press `Ctrl+C`. The CLI handles `SIGINT` and `SIGTERM`, closes the listener, and does not persist the session token.

If the terminal disappeared, identify the exact listener before stopping anything:

```powershell
Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 43123 -State Listen |
  Select-Object LocalAddress, LocalPort, OwningProcess
```

Only stop the reported process after confirming it belongs to this Review Console launch.

## Logs and debugging

The recommended development log is the foreground terminal output. Startup emits one bounded JSON record containing status and URL; it does not log the session token, request bodies, environment variables, or source text.

For a reproducible report, record only:

- current Git commit and dirty/clean state;
- browser and viewport;
- route and candidate ID;
- bounded API error code and safe pointer, if supplied;
- before/after candidate version and hash prefix;
- screenshot with no source body or secret visible.

Playwright keeps screenshots only for project E2E failures under ignored `test-results/`. Network traces remain disabled because they could persist the process-local mutation header. The real-project read-only evaluator hashes an exact bounded project-tree snapshot before server startup, then compares it again after page, context, browser, and server shutdown. Playwright returns each screenshot as an in-memory Buffer; a root-bound exclusive atomic publisher writes it under `reports/ui-evals/` and verifies its size and SHA-256. No absolute output path is passed to Playwright.

## Common errors

| Symptom or code | Meaning | Safe next action |
| --- | --- | --- |
| `LOCAL_API_UI_BUILD_INVALID` | The production UI build is missing or failed static-integrity validation. | Run `corepack pnpm ui:build`; do not substitute a Vite proxy. |
| `LOCAL_API_PROJECT_INVALID` | The selected directory is not a valid, bounded research project. | Verify the exact project path and manifest without editing it. |
| `EADDRINUSE` | The selected port already has a listener. | Identify the owner or choose another port in `1024..65535`. |
| `SESSION_REQUIRED` / `SESSION_INVALID` | The page is not using the current process-local session. | Close the old page and reopen the URL from the current server. |
| `ORIGIN_FORBIDDEN` | Host, Origin, or fetch-site checks rejected the request. | Use the exact printed `127.0.0.1` URL; do not proxy or embed it. |
| `STALE_STATE` / HTTP 409 | The candidate or Baseline changed after the displayed snapshot. | Refresh, re-read provenance and hash, then make a new decision. |
| `RECOVERY_REQUIRED` / `INTEGRITY_CHECK_FAILED` / HTTP 503 | Persisted state needs explicit recovery or failed integrity checks. | Stop writes, preserve the pointer, and use the documented CLI recovery workflow. |
| `Data unavailable` | The response failed the UI's strict bounded schema. | Capture the safe code/pointer and rerun the focused API/read-model tests. |

## Automated browser verification

```powershell
corepack pnpm ui:e2e
```

This builds the UI, starts port-0 local APIs over temporary company-generic projects, and covers Overview, Candidate review, Evidence, stale-state rejection, Fact promotion with strict persisted-Fact verification, Baseline confirmation, hash refresh, and responsive layouts. It never uses the real NVDA project.

The optional real-project command is strictly read-only except for its screenshots:

```powershell
corepack pnpm ui:verify-readonly "C:\Users\Administrator\Research\NVDA"
```

It rejects any browser request whose method is not `GET`. Do not turn this evaluator into a live mutation test.
