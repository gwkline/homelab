// Vitest's own config: roots the test run at the package.
//
// The @homelab aliases are deliberate, not a convenience: this package's
// tests import the workspace clients by their production specifiers,
// and vitest's bare-specifier resolution of symlinked workspace links
// failed on GitHub's runners while succeeding on identical local
// installs (same lockfile, node, and npm — links proven present by a
// diagnostic run). Each alias pins one full specifier to its source
// file, so the tests keep the production import shape and run the real
// client code; the export maps themselves stay covered by the
// export-map test next to this config.
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const toSrc = (name: string, file: string) => ({
  find: `@homelab/${name}/${file.replace(/\.ts$/u, "")}`,
  replacement: fileURLToPath(
    new URL(`../${name}/src/${file}`, import.meta.url)
  ),
});

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  resolve: {
    alias: [
      toSrc("github", "client/live.ts"),
      toSrc("github", "client/token.ts"),
      toSrc("github", "issues.ts"),
      toSrc("k8s", "errors.ts"),
      toSrc("k8s", "kubernetes.ts"),
      toSrc("k8s", "live.ts"),
      { ...toSrc("process", "process.ts"), find: /^@homelab\/process$/u },
      toSrc("process", "fake.ts"),
      toSrc("process", "live.ts"),
      toSrc("victoriametrics", "errors.ts"),
      toSrc("victoriametrics", "live.ts"),
      toSrc("victoriametrics", "victoriametrics.ts"),
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
