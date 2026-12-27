import { defineConfig } from "vitest/config";

const resolve = { conditions: ["development"] };
const ssr = { resolve: { conditions: ["development", "node"] } };

export default defineConfig({
  test: {
    projects: [
      { resolve, ssr, test: { name: "unit", include: ["packages/*/test/**/*.test.ts"] } },
      {
        resolve, ssr,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: "tests/integration/global-setup.ts",
          testTimeout: 30_000,
          hookTimeout: 60_000,
          maxWorkers: 4,
        },
      },
      // Real provider test accounts. Skipped without the keys in .env.sandbox.
      { resolve, ssr, test: { name: "sandbox", include: ["tests/sandbox/**/*.test.ts"], globalSetup: "tests/integration/global-setup.ts", testTimeout: 120_000, hookTimeout: 60_000, fileParallelism: false } },
    ],
  },
});
