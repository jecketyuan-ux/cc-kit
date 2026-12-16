import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/**/*.test.ts"],
          exclude: ["test/e2e/**"],
          environment: "node",
          // Most tests write files, and one Windows machine in CI needed 50 times as long for that.
          testTimeout: 30_000,
        },
      },
      {
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.test.ts"],
          environment: "node",
          globalSetup: ["test/e2e/global-setup.ts"],
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "html", "lcov"],
      // A floor just under the current unit-test numbers; raise it as tests grow.
      // Git and CLI paths are covered by the e2e project, which runs in subprocesses.
      thresholds: { lines: 75, statements: 75, functions: 80, branches: 65 },
    },
  },
});
