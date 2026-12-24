import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { afterAll, beforeAll } from "vitest";

export const scriptPath = (script: string) =>
  fileURLToPath(new URL(`../scripts/${script}.ts`, import.meta.url));

export const bundleScripts = <Script extends string>(...scripts: Script[]) => {
  let directory: string | undefined;
  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), "gavin-voice-cli-"));
    return build({
      bundle: true,
      entryPoints: scripts.map(scriptPath),
      format: "esm",
      outdir: directory,
      outExtension: { ".js": ".mjs" },
      platform: "node",
      target: "node24",
    });
  });
  afterAll(() => {
    if (directory !== undefined) {
      rmSync(directory, { force: true, recursive: true });
    }
  });
  return (script: Script) => {
    if (directory === undefined) {
      throw new Error("CLI bundles have not been built");
    }
    return path.join(directory, `${script}.mjs`);
  };
};
