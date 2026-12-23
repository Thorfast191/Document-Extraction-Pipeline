import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "apps/*/src/**/*.test.ts",
      "apps/*/scripts/**/*.test.ts",
      "apps/*/app/**/*.test.ts",
      "apps/*/lib/**/*.test.ts",
    ],
    setupFiles: ["./vitest.setup.ts"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
