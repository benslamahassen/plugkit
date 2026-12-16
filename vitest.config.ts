import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: [
        "packages/core/src/**/*.ts",
        "packages/testing/src/**/*.ts",
        "packages/cli/src/**/*.ts",
        "packages/examples/*/src/**/*.ts",
        "apps/demo/src/**/*.ts",
      ],
      exclude: [
        "**/*.test.ts",
        "packages/cli/src/templates.ts",
        "packages/cli/src/bin.ts",
        "packages/cli/src/create-bin.ts",
        "apps/demo/src/env.d.ts",
        "apps/demo/src/index.ts",
        "packages/examples/*/src/worker.ts",
      ],
      thresholds: {
        lines: 80,
        functions: 75,
        branches: 70,
        statements: 80,
      },
    },
  },
});
