import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts", "fixtures/**/*.test.ts", "skills/**/*.test.ts"],
    exclude: ["node_modules", "dist"]
  }
});
