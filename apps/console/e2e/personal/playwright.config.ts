import { tmpdir } from "node:os";
import path from "node:path";

import { defineConfig } from "playwright/test";

// slop: Playwright loads its config as the default export
export default defineConfig({
  outputDir: path.join(tmpdir(), "personal-desk-results"),
  testDir: ".",
  use: { browserName: "chromium", channel: "chrome" },
});
