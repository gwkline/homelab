import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "@effect/vitest";

import manifest from "../../package.json" with { type: "json" };

it("Oxlint reports floating promises through its type-aware configuration", (t) => {
  const root = path.join(import.meta.dirname, "../..");
  const temp = mkdtempSync(path.join(tmpdir(), "oxlint-test-"));
  t.onTestFinished(() => rmSync(temp, { force: true, recursive: true }));
  const source = path.join(temp, "floating.ts");
  writeFileSync(
    path.join(temp, "tsconfig.json"),
    '{"compilerOptions":{"target":"ESNext","strict":true}}'
  );
  writeFileSync(source, "Promise.resolve(1);\n");

  const result = spawnSync(
    process.execPath,
    [path.join(root, "node_modules/oxlint/bin/oxlint"), source],
    { cwd: root, encoding: "utf-8" }
  );

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("typescript(no-floating-promises)");
});

it("lint:fix scopes both tools, defaults to the repo, and formats despite lint errors", (t) => {
  const root = path.join(import.meta.dirname, "../..");
  const temp = mkdtempSync(path.join(tmpdir(), "lint-fix-test-"));
  t.onTestFinished(() => rmSync(temp, { force: true, recursive: true }));
  writeFileSync(
    path.join(temp, "package.json"),
    JSON.stringify({ scripts: { "lint:fix": manifest.scripts["lint:fix"] } })
  );
  writeFileSync(
    path.join(temp, ".oxlintrc.json"),
    JSON.stringify({
      rules: { "no-console": "error", "unicorn/prefer-node-protocol": "error" },
    })
  );
  writeFileSync(path.join(temp, ".oxfmtrc.json"), "{}\n");

  const run = (...files: string[]) =>
    spawnSync(
      "npm",
      ["run", "lint:fix", ...(files.length === 0 ? [] : ["--", ...files])],
      {
        cwd: temp,
        encoding: "utf-8",
        env: {
          ...process.env,
          PATH: [path.join(root, "node_modules/.bin"), process.env.PATH].join(
            path.delimiter
          ),
        },
      }
    );
  const selected = "a file.ts";
  const fixable =
    "import path from 'path'\nexport const dirname=path.dirname\n";
  const read = (file: string) => readFileSync(path.join(temp, file), "utf-8");
  for (const file of [selected, "b.ts"]) {
    writeFileSync(path.join(temp, file), fixable);
  }

  const scoped = run(selected);
  expect(scoped.status, scoped.stdout + scoped.stderr).toBe(0);
  expect(read(selected)).toContain('import path from "node:path";');
  expect(read("b.ts")).toBe(fixable);

  const all = run();
  expect(all.status, all.stdout + all.stderr).toBe(0);
  expect(read("b.ts")).toBe(read(selected));

  writeFileSync(path.join(temp, selected), 'console.log( "unfixable" )\n');
  const failure = run(selected);
  expect(failure.status).toBe(1);
  expect(failure.stdout).toContain("eslint(no-console)");
  expect(read(selected)).toBe('console.log("unfixable");\n');
});
