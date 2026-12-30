import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["tests/**/*.test.ts"], hookTimeout: 180_000, testTimeout: 30_000, teardownTimeout: 10_000, ...(process.env.CI ? { maxWorkers: 2 } : {}) },
});
