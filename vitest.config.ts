import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts", "fixtures/**/*.test.ts", "skills/**/*.test.ts"],
    exclude: ["node_modules", "dist"],
    // Windows root-bound atomic and SQLite recovery tests are I/O-heavy; cap workers to avoid timeout-inducing disk contention.
    maxWorkers: 4
  }
});
