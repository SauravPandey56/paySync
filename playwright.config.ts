import { defineConfig, devices } from "@playwright/test";
import { E2E } from "./tests/e2e/env.js";

/** Runs the production build of all three apps against a throwaway database. Build first: `pnpm test:e2e` does both. */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 45_000,
  expect: { timeout: 12_000 },
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: E2E.APP_URL, actionTimeout: 8_000, trace: "retain-on-failure", ...devices["Desktop Chrome"], viewport: { width: 1360, height: 900 } },
  webServer: { command: "pnpm exec tsx tests/e2e/serve.ts", url: `${E2E.APP_URL}/api/v1/openapi.json`, timeout: 90_000, stdout: "pipe", gracefulShutdown: { signal: "SIGTERM", timeout: 5000 } },
});
