import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      vscode: path.resolve(__dirname, "tests/__mocks__/vscode.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globals: true,
    setupFiles: ["tests/vitest.setup.ts"],
    dangerouslyIgnoreUnhandledErrors: false,
    testTimeout: process.platform === "win32" ? 30_000 : 5_000,
    maxWorkers: process.platform === "darwin" ? 1 : undefined,
  },
});
