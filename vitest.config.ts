import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve("src/web"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    execArgv: ["--disable-warning=ExperimentalWarning"],
  },
});
