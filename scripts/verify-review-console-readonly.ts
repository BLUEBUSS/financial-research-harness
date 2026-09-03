import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { ProjectTreeChangedError, verifyProjectTreeUnchanged } from "../src/local-api/project-tree-snapshot.js";
import { verifyReviewConsoleScreenshot, withReadonlyBrowserResources } from "../src/local-api/readonly-verification.js";
import { startLocalResearchApi } from "../src/local-api/server.js";
import { atomicWriteProjectBuffer } from "../src/storage/project-path.js";

export interface ReadonlyReviewConsoleVerificationResult {
  status: "passed";
  projectId: string;
  claimCount: number;
  candidateCount: number;
  acceptedBaselineId: string;
  acceptedFactCount: number;
  auditCount: number;
  candidateDetailVerified: true;
  evidenceLocatorVerified: true;
  methods: ["GET"];
  screenshots: string[];
}

export async function runReadonlyReviewConsoleVerification(projectRootInput: string): Promise<ReadonlyReviewConsoleVerificationResult> {
  const projectRoot = resolve(projectRootInput);
  const uiDirectory = resolve("apps/finance-ui/dist");
  const runId = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");

  return verifyProjectTreeUnchanged(projectRoot, () => withReadonlyBrowserResources({
    // Project and UI validation happen before any screenshot directory is created.
    startServer: () => startLocalResearchApi({ projectRoot, uiDirectory, port: 0 }),
    launchBrowser: async () => {
      const browser = await chromium.launch({ headless: true });
      return {
        close: () => browser.close(),
        newContext: async () => {
          const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
          return {
            close: () => context.close(),
            newPage: () => context.newPage()
          };
        }
      };
    }
  }, async ({ server, page }) => {
    const browserPage = page as Page;
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const requestFailures: string[] = [];
    const nonGetRequests: string[] = [];
    browserPage.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
    browserPage.on("pageerror", (error) => pageErrors.push(error.message));
    browserPage.on("requestfailed", (request) => requestFailures.push(`${request.method()} ${new URL(request.url()).pathname}`));
    browserPage.on("request", (request) => { if (request.method() !== "GET") nonGetRequests.push(`${request.method()} ${new URL(request.url()).pathname}`); });

    const screenshots: string[] = [];
    const screenshot = async (label: string) => {
      const pointer = `reports/ui-evals/${runId}-${label}.png`;
      const content = await browserPage.screenshot({ fullPage: true });
      await atomicWriteProjectBuffer({ projectRoot, pointer, content, maxBytes: 16 * 1024 * 1024 });
      await verifyReviewConsoleScreenshot({ projectRoot, pointer });
      screenshots.push(pointer);
    };

    await browserPage.goto(server.url, { waitUntil: "networkidle" });
    const overviewResponse = await browserPage.request.get(`${server.url}/api/project`);
    if (!overviewResponse.ok()) throw new Error("READONLY_UI_OVERVIEW_FAILED");
    const overview = await overviewResponse.json() as {
      project?: { id?: string; acceptedBaselineId?: string };
      claims?: unknown[];
      candidateLifecycle?: { total?: number };
    };
    const claims = overview.claims ?? [];
    const candidateCount = overview.candidateLifecycle?.total;
    const acceptedBaselineId = overview.project?.acceptedBaselineId;
    if (overview.project?.id !== "project_nvda"
      || claims.length !== 2
      || candidateCount !== 10
      || !acceptedBaselineId) {
      throw new Error("READONLY_UI_OVERVIEW_UNEXPECTED");
    }
    await browserPage.getByRole("status").filter({ hasText: "Connected" }).waitFor();
    await browserPage.getByRole("heading", { name: /研究概览/ }).waitFor();
    await screenshot("overview");

    await browserPage.getByRole("link", { name: "候选审核 Review" }).click();
    await browserPage.getByRole("listbox", { name: "事实候选 Fact candidates" }).waitFor();
    const candidates = browserPage.getByRole("option");
    if (await candidates.count() !== 10) throw new Error("READONLY_UI_CANDIDATE_COUNT_UNEXPECTED");
    await candidates.first().click();
    await browserPage.getByRole("complementary", { name: "证据轨 Evidence Rail" }).locator(".evidence-record").waitFor();
    const detailResponse = await browserPage.request.get(`${server.url}/api/candidates?limit=10`);
    if (!detailResponse.ok()) throw new Error("READONLY_UI_CANDIDATES_FAILED");
    const candidatePage = await detailResponse.json() as { items?: Array<{ id?: string }> };
    const firstCandidateId = candidatePage.items?.[0]?.id;
    if (!firstCandidateId) throw new Error("READONLY_UI_CANDIDATE_ID_MISSING");
    const candidateResponse = await browserPage.request.get(`${server.url}/api/candidates/${encodeURIComponent(firstCandidateId)}`);
    if (!candidateResponse.ok()) throw new Error("READONLY_UI_CANDIDATE_DETAIL_FAILED");
    const candidateDetail = await candidateResponse.json() as { provenance?: { locator?: unknown }; source?: { id?: string } };
    if (!candidateDetail.provenance?.locator || !candidateDetail.source?.id) throw new Error("READONLY_UI_EVIDENCE_MISSING");
    await screenshot("candidate-evidence");

    await browserPage.getByRole("link", { name: "基线 Baseline" }).click();
    await browserPage.getByText("已接纳 Accepted", { exact: true }).waitFor();
    await browserPage.getByRole("heading", { name: /确认审计 Approval audit/ }).waitFor();
    const baselineResponse = await browserPage.request.get(`${server.url}/api/baseline-candidate`);
    if (!baselineResponse.ok()) throw new Error("READONLY_UI_BASELINE_FAILED");
    const baseline = await baselineResponse.json() as { state?: string; accepted?: { counts?: { facts?: number; claims?: number } } };
    const acceptedCounts = baseline.accepted?.counts;
    if (baseline.state !== "accepted" || acceptedCounts?.facts !== 10 || acceptedCounts.claims !== 2) {
      throw new Error("READONLY_UI_BASELINE_UNEXPECTED");
    }
    const auditResponse = await browserPage.request.get(`${server.url}/api/audit/recent?limit=20`);
    if (!auditResponse.ok()) throw new Error("READONLY_UI_AUDIT_FAILED");
    const audit = await auditResponse.json() as unknown[];
    if (!audit.length) throw new Error("READONLY_UI_AUDIT_EMPTY");
    await screenshot("baseline-audit");

    if (nonGetRequests.length || consoleErrors.length || pageErrors.length || requestFailures.length) {
      throw new Error("READONLY_UI_BROWSER_FAILURE");
    }
    return {
      status: "passed",
      projectId: overview.project.id,
      claimCount: claims.length,
      candidateCount,
      acceptedBaselineId,
      acceptedFactCount: acceptedCounts.facts,
      auditCount: audit.length,
      candidateDetailVerified: true,
      evidenceLocatorVerified: true,
      methods: ["GET"],
      screenshots
    };
  }));
}

const invokedAsScript = process.argv[1] !== undefined
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedAsScript) {
  const projectRootInput = process.argv[2];
  if (!projectRootInput) {
    process.stderr.write(`${JSON.stringify({ status: "failed", code: "READONLY_UI_PROJECT_REQUIRED" })}\n`);
    process.exitCode = 1;
  } else {
    try {
      const result = await runReadonlyReviewConsoleVerification(projectRootInput);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } catch (error) {
      const rawCode = error instanceof Error ? error.message : "";
      const code = /^[A-Z0-9_]+$/.test(rawCode) ? rawCode : "READONLY_UI_FAILED";
      process.stderr.write(`${JSON.stringify({
        status: "failed",
        code,
        ...(error instanceof ProjectTreeChangedError
          ? { changedCount: error.changedCount, changedPaths: error.changedPaths }
          : {})
      })}\n`);
      process.exitCode = 1;
    }
  }
}
