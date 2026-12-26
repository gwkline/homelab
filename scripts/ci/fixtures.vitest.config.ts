import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

import { SlowFirstSequencer } from "./vitest-sequencer.ts";

const repo = new URL("../../", import.meta.url);
const project = (name: string) => ({
  extends: false as const,
  root: fileURLToPath(new URL(name, repo)),
  test: { name },
});

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    projects: [
      "deploy/image-policy",
      "deploy/policies",
      "deploy/tailscale",
      "tools/apps-iac",
      "tools/new-job",
      "tools/t3code",
      "tools/workspace",
    ].map(project),
    root: fileURLToPath(repo),
    sequence: { sequencer: SlowFirstSequencer },
  },
});
