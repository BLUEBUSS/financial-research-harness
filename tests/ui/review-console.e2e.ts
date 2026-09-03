import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FactSchema } from "../../src/domain/schemas.js";
import { createReviewConsoleFixture, type ReviewConsoleFixture } from "./review-console-fixture.js";

let fixture: ReviewConsoleFixture;

test.beforeAll(async () => {
  fixture = await createReviewConsoleFixture();
});

test.afterAll(async () => {
  await fixture?.close();
});

function observeBrowserFailures(page: Page): { consoleErrors: string[]; pageErrors: string[]; requestFailures: string[] } {
  const failures = { consoleErrors: [] as string[], pageErrors: [] as string[], requestFailures: [] as string[] };
  page.on("console", (message) => { if (message.type() === "error") failures.consoleErrors.push(message.text()); });
  page.on("pageerror", (error) => failures.pageErrors.push(error.message));
  page.on("requestfailed", (request) => failures.requestFailures.push(`${request.method()} ${new URL(request.url()).pathname}`));
  return failures;
}

async function openConsole(page: Page): Promise<void> {
  await page.goto(fixture.handle.url, { waitUntil: "networkidle" });
  await expect(page.getByRole("status").filter({ hasText: "Connected" })).toBeVisible();
}

test.describe.serial("local Review Console workflow", () => {
  test("reviews evidence, rejects a stale write, and confirms the initial Baseline", async ({ page }) => {
    const failures = observeBrowserFailures(page);
    await openConsole(page);

    await expect(page).toHaveTitle("Research Ledger");
    await expect(page.getByRole("heading", { name: /研究概览/ })).toBeVisible();
    await expect(page.getByText("Atlas Systems Research", { exact: true })).toBeVisible();
    await expect(page.getByLabel("候选 Candidates: 2")).toBeVisible();

    await page.getByRole("link", { name: "候选审核 Review" }).click();
    await expect(page.getByRole("heading", { name: /候选审核/ })).toBeVisible();
    await page.locator(`[data-candidate-id="${fixture.pendingCandidate.id}"]`).click();
    await expect(page.getByRole("heading", { name: fixture.pendingCandidate.predicate, exact: true })).toBeVisible();
    const evidence = page.getByRole("complementary", { name: "证据轨 Evidence Rail" });
    await expect(evidence.getByText("Atlas Systems Form 10-K", { exact: true })).toBeVisible();
    await expect(evidence.getByText("us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", { exact: true })).toBeVisible();

    await page.getByLabel("审核人 Reviewer").fill("e2e_reviewer");
    await page.getByLabel("审核理由 Reason").fill("Official filing and consolidated locator verified.");
    await page.getByRole("button", { name: "接受 Accept", exact: true }).click();
    await expect(page.getByRole("button", { name: "晋升事实 Promote Fact" })).toBeVisible();
    await expect(page.locator(`[data-candidate-id="${fixture.pendingCandidate.id}"] .status-accepted`)).toBeVisible();

    const refreshed = await page.evaluate(async (id) => {
      const response = await fetch(`/api/candidates/${id}`);
      return await response.json() as { currentHash?: string; status?: string };
    }, fixture.pendingCandidate.id);
    expect(refreshed).toMatchObject({ status: "accepted" });
    expect(refreshed.currentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(refreshed.currentHash).not.toBe(fixture.pendingCandidateHash);

    const sessionToken = await page.locator('meta[name="research-session"]').getAttribute("content");
    expect(sessionToken).toMatch(/^[0-9a-f]{64}$/);
    const stale = await page.request.post(`${fixture.handle.url}/api/candidates/${fixture.pendingCandidate.id}/review`, {
      headers: {
        Origin: fixture.handle.url,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        "X-Research-Session": sessionToken!
      },
      data: { action: "accept", reviewer: "stale_reviewer", reason: "This write must be stale.", expectedVersion: fixture.pendingCandidate.version, expectedHash: fixture.pendingCandidateHash }
    });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "STALE_STATE" } });

    await page.getByRole("link", { name: "基线 Baseline" }).click();
    await expect(page.getByRole("heading", { name: /基线 Baseline/ })).toBeVisible();
    await expect(page.getByText(fixture.baselineCandidateId, { exact: true })).toBeVisible();
    const claimBoxes = page.getByRole("checkbox", { name: /^确认 Claim / });
    await expect(claimBoxes).toHaveCount(2);
    for (let index = 0; index < await claimBoxes.count(); index += 1) await claimBoxes.nth(index).check();
    await page.locator("#baseline-acknowledgement").check();
    await page.locator("#baseline-reviewer").fill("e2e_reviewer");
    await page.locator("#baseline-reason").fill("Activate both working hypotheses without changing evidence strength.");
    await page.getByRole("button", { name: "确认并激活 Approve baseline" }).click();
    await expect(page.getByText("Baseline 已接纳 Approval committed")).toBeVisible();
    await expect(page.getByText("已接纳 Accepted", { exact: true })).toBeVisible();
    await expect(page.getByText("insufficient 仍表示证据不足；Accepted 不代表 strong。", { exact: true })).toBeVisible();

    expect(failures).toEqual({ consoleErrors: [], pageErrors: [], requestFailures: [] });
  });

  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1024, height: 768 },
    { width: 720, height: 900 }
  ]) {
    test(`keeps the trust workflow usable without horizontal overflow at ${viewport.width}px`, async ({ page }) => {
      const failures = observeBrowserFailures(page);
      await page.setViewportSize(viewport);
      await openConsole(page);
      await page.getByRole("link", { name: "候选审核 Review" }).click();
      await page.locator(`[data-candidate-id="${fixture.pendingCandidate.id}"]`).click();
      await expect(page.getByRole("complementary", { name: "证据轨 Evidence Rail" })).toBeVisible();
      const overflow = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
      expect(overflow.scroll).toBeLessThanOrEqual(overflow.width);
      const main = await page.locator("#main-content").boundingBox();
      const rail = await page.getByRole("complementary", { name: "证据轨 Evidence Rail" }).boundingBox();
      expect(main).not.toBeNull();
      expect(rail).not.toBeNull();
      expect(rail!.y).toBeGreaterThanOrEqual(main!.y + main!.height - 1);
      if (viewport.width === 720) {
        for (const control of [
          page.getByRole("link", { name: "项目总览 Overview" }),
          page.getByRole("link", { name: "候选审核 Review" }),
          page.getByRole("button", { name: /全部/ }),
          page.locator(`[data-candidate-id="${fixture.pendingCandidate.id}"]`)
        ]) {
          const box = await control.boundingBox();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        }
      }
      expect(failures).toEqual({ consoleErrors: [], pageErrors: [], requestFailures: [] });
    });
  }
});

test("promotes an accepted Candidate through the real UI and persists exactly one strict Fact", async ({ page }) => {
  const promotionFixture = await createReviewConsoleFixture();
  const failures = observeBrowserFailures(page);
  try {
    await page.goto(promotionFixture.handle.url, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "候选审核 Review" }).click();
    await page.locator(`[data-candidate-id="${promotionFixture.pendingCandidate.id}"]`).click();
    await page.getByLabel("审核人 Reviewer").fill("promotion_reviewer");
    await page.getByLabel("审核理由 Reason").fill("Official source and exact consolidated locator verified.");
    await page.getByRole("button", { name: "接受 Accept", exact: true }).click();
    const promote = page.getByRole("button", { name: "晋升事实 Promote Fact" });
    await expect(promote).toBeVisible();

    const factsPath = join(promotionFixture.root, "extracted", "documents", "source_atlas_10k", "facts.jsonl");
    const before = (await readFile(factsPath, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => FactSchema.strict().parse(JSON.parse(line)));
    expect(before).toHaveLength(1);
    const response = page.waitForResponse((candidate) => candidate.request().method() === "POST" && candidate.url().endsWith(`/api/candidates/${promotionFixture.pendingCandidate.id}/promote`));
    await promote.click();
    expect((await response).status()).toBe(200);

    await expect(page.locator(`[data-candidate-id="${promotionFixture.pendingCandidate.id}"] .promoted-badge`)).toBeVisible();
    await expect(page.getByRole("button", { name: "晋升事实 Promote Fact" })).toHaveCount(0);
    const detailResponse = await page.request.get(`${promotionFixture.handle.url}/api/candidates/${promotionFixture.pendingCandidate.id}`);
    expect(detailResponse.ok()).toBe(true);
    const detail = await detailResponse.json() as { promotedFactId?: string };
    expect(detail.promotedFactId).toBe(`fact_${promotionFixture.pendingCandidate.id}`);
    const after = (await readFile(factsPath, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => FactSchema.strict().parse(JSON.parse(line)));
    expect(after).toHaveLength(2);
    expect(after.filter((fact) => fact.id === detail.promotedFactId)).toEqual([expect.objectContaining({
      id: `fact_${promotionFixture.pendingCandidate.id}`,
      subjectEntityId: promotionFixture.pendingCandidate.subjectEntityId,
      predicate: promotionFixture.pendingCandidate.predicate,
      value: promotionFixture.pendingCandidate.value,
      unit: promotionFixture.pendingCandidate.unit,
      period: promotionFixture.pendingCandidate.period,
      sourceDocumentId: "source_atlas_10k",
      extractionStatus: "reviewed"
    })]);
    expect(failures).toEqual({ consoleErrors: [], pageErrors: [], requestFailures: [] });
  } finally {
    await promotionFixture.close();
  }
});
