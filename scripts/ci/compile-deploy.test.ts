import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "@effect/vitest";

const compiler = new URL("../../images/ops/compile-deploy.mjs", import.meta.url)
  .href;
const runCompile = (root: string) =>
  spawnSync(
    "bun",
    [
      "-e",
      `import { NodeFileSystem } from "@effect/platform-node";
import { build } from "bun";
import { Effect } from "effect";
import { compileDeploy } from ${JSON.stringify(compiler)};
const root = process.argv[1];
const result = await Effect.runPromiseExit(
  compileDeploy(undefined, ({ compile: _, ...config }) =>
    build({ ...config, target: "bun", root, entrypoints: [root + "/entry.ts"], outdir: root + "/out" })
  ).pipe(Effect.provide(NodeFileSystem.layer))
);
process.exitCode = result._tag === "Success" ? 0 : 1;`,
      root,
    ],
    { encoding: "utf-8" }
  );

it.each([false, true])(
  "excludes Sigil DevTools at runtime (peer installed: %s)",
  (installed) => {
    const root = mkdtempSync(path.join(tmpdir(), "compile-deploy-"));
    try {
      writeFileSync(
        path.join(root, "entry.ts"),
        `import { isSigilDev } from "./env";
if (isSigilDev) await import("./devtools");
console.log("deployer started");`
      );
      writeFileSync(
        path.join(root, "env.ts"),
        'export const isSigilDev = process.env.SIGIL_DEV === "true";'
      );
      writeFileSync(
        path.join(root, "devtools.ts"),
        'console.log("entered DevTools"); await import("react-devtools-core");'
      );
      if (installed) {
        const peer = path.join(root, "node_modules", "react-devtools-core");
        mkdirSync(peer, { recursive: true });
        writeFileSync(
          path.join(peer, "index.js"),
          'console.log("loaded DevTools peer");'
        );
      }
      const compiled = runCompile(root);
      expect(compiled.status, compiled.stderr).toBe(0);
      const executed = spawnSync("bun", [path.join(root, "out", "entry.js")], {
        cwd: root,
        encoding: "utf-8",
        env: { ...process.env, SIGIL_DEV: "true" },
      });
      expect(executed.status, executed.stderr).toBe(0);
      expect(executed.stdout).toBe("deployer started\n");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }
);

it("prints the bundler's resolution error on failure", () => {
  const root = mkdtempSync(path.join(tmpdir(), "compile-deploy-"));
  try {
    writeFileSync(
      path.join(root, "entry.ts"),
      'import "./missing-dependency";'
    );
    const compiled = runCompile(root);
    expect(compiled.status).toBe(1);
    expect(compiled.stderr).toContain(
      'Could not resolve: "./missing-dependency"'
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
