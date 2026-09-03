import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { startLocalResearchApi } from "../src/local-api/server.js";

const projectRootInput = process.argv[2];
if (!projectRootInput) throw new Error("READONLY_UI_PROJECT_REQUIRED");
const projectRoot = resolve(projectRootInput);
const uiDirectory = resolve("apps/finance-ui/dist");
const outputDirectory = join(projectRoot, "reports", "ui-evals");
const runId = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");

await mkdir(outputDirectory, { recursive: true });
const handle = await startLocalResearchApi({ projectRoot, uiDirectory, port: 0 });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors: string[] = [];
const pageErrors: string[] = [];
const requestFailures: string[] = [];
const nonGetRequests: string[] = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("pageerror", (error) => pageErrors.push(error.message));
page.on("requestfailed", (request) => requestFailures.push(`${request.method()} ${new URL(request.url()).pathname}`));
page.on("request", (request) => { if (request.method() !== "GET") nonGetRequests.push(`${request.method()} ${new URL(request.url()).pathname}`); });

const screenshots: string[] = [];
try {
  await page.goto(handle.url, { waitUntil: "networkidle" });
  const overviewResponse = await page.request.get(`${handle.url}/api/project`);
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
  await page.getByRole("status").filter({ hasText: "Connected" }).waitFor();
  await page.getByRole("heading", { name: /研究概览/ }).waitFor();
  const overviewScreenshot = join(outputDirectory, `${runId}-overview.png`);
  await page.screenshot({ path: overviewScreenshot, fullPage: true });
  screenshots.push(overviewScreenshot);

  await page.getByRole("link", { name: "候选审核 Review" }).click();
  await page.getByRole("listbox", { name: "事实候选 Fact candidates" }).waitFor();
  const candidates = page.getByRole("option");
  if (await candidates.count() !== 10) throw new Error("READONLY_UI_CANDIDATE_COUNT_UNEXPECTED");
  await candidates.first().click();
  await page.getByRole("complementary", { name: "证据轨 Evidence Rail" }).locator(".evidence-record").waitFor();
  const detailResponse = await page.request.get(`${handle.url}/api/candidates?limit=10`);
  if (!detailResponse.ok()) throw new Error("READONLY_UI_CANDIDATES_FAILED");
  const candidatePage = await detailResponse.json() as { items?: Array<{ id?: string }> };
  const firstCandidateId = candidatePage.items?.[0]?.id;
  if (!firstCandidateId) throw new Error("READONLY_UI_CANDIDATE_ID_MISSING");
  const candidateResponse = await page.request.get(`${handle.url}/api/candidates/${encodeURIComponent(firstCandidateId)}`);
  if (!candidateResponse.ok()) throw new Error("READONLY_UI_CANDIDATE_DETAIL_FAILED");
  const candidateDetail = await candidateResponse.json() as { provenance?: { locator?: unknown }; source?: { id?: string } };
  if (!candidateDetail.provenance?.locator || !candidateDetail.source?.id) throw new Error("READONLY_UI_EVIDENCE_MISSING");
  const evidenceScreenshot = join(outputDirectory, `${runId}-candidate-evidence.png`);
  await page.screenshot({ path: evidenceScreenshot, fullPage: true });
  screenshots.push(evidenceScreenshot);

  await page.getByRole("link", { name: "基线 Baseline" }).click();
  await page.getByText("已接纳 Accepted", { exact: true }).waitFor();
  await page.getByRole("heading", { name: /确认审计 Approval audit/ }).waitFor();
  const baselineResponse = await page.request.get(`${handle.url}/api/baseline-candidate`);
  if (!baselineResponse.ok()) throw new Error("READONLY_UI_BASELINE_FAILED");
  const baseline = await baselineResponse.json() as { state?: string; accepted?: { counts?: { facts?: number; claims?: number } } };
  const acceptedCounts = baseline.accepted?.counts;
  if (baseline.state !== "accepted" || acceptedCounts?.facts !== 10 || acceptedCounts.claims !== 2) {
    throw new Error("READONLY_UI_BASELINE_UNEXPECTED");
  }
  const auditResponse = await page.request.get(`${handle.url}/api/audit/recent?limit=20`);
  if (!auditResponse.ok()) throw new Error("READONLY_UI_AUDIT_FAILED");
  const audit = await auditResponse.json() as unknown[];
  if (!audit.length) throw new Error("READONLY_UI_AUDIT_EMPTY");
  const baselineScreenshot = join(outputDirectory, `${runId}-baseline-audit.png`);
  await page.screenshot({ path: baselineScreenshot, fullPage: true });
  screenshots.push(baselineScreenshot);

  if (nonGetRequests.length || consoleErrors.length || pageErrors.length || requestFailures.length) {
    throw new Error("READONLY_UI_BROWSER_FAILURE");
  }
  process.stdout.write(`${JSON.stringify({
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
    screenshots: screenshots.map((path) => `reports/ui-evals/${basename(path)}`)
  })}\n`);
} finally {
  await browser.close();
  await handle.close();
}
