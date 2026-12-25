import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    include: [
      "src/chunk/chunk.test.ts",
      "src/{embed,ingest,schema}/*.test.ts",
      "server/*.test.ts",
      "server/ingest/*.test.ts",
      "tests/search/*.test.ts",
    ],
  },
});
