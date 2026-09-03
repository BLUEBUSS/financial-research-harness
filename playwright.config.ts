import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/ui",
  testMatch: /.*\.e2e\.ts/,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["line"]],
  outputDir: "test-results",
  use: {
    ...devices["Desktop Chrome"],
    headless: true,
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    // Network traces can persist the process-local mutation header; never write them.
    trace: "off",
    video: "off"
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }]
});
