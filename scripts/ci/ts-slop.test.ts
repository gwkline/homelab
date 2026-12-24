import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, PlatformError } from "effect";

import { checkEsmOnly, checkSlop, scanSlop } from "./ts-slop.ts";

test("anti-slop reports AST rules and CSS literals in order while honoring markers", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "ts-slop-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const web = path.join(root, "apps/console/web");
  mkdirSync(web, { recursive: true });
  const ts = path.join(web, "card.ts");
  const css = path.join(web, "card.css");
  writeFileSync(
    ts,
    [
      "Date.now(); // slop: test fixture clock",
      "",
      "Date.parse('bad');",
      "html.button;",
      "// ui-table: specialized grid fixture",
      "html.table;",
    ].join("\n")
  );
  writeFileSync(css, ".card { color: #fcc; width: 4px; }\n");
  return Effect.runPromise(
    Effect.gen(function* verify() {
      const findings = yield* scanSlop(root, { css: [css], ts: [ts] });
      assert.deepEqual(
        findings.map(({ file, line, rule }) => [file, line, rule]),
        [
          ["apps/console/web/card.ts", 3, "no-date-now"],
          ["apps/console/web/card.ts", 4, "ui-button"],
          ["apps/console/web/card.css", 1, "ui-token"],
          ["apps/console/web/card.css", 1, "ui-token"],
        ]
      );
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("ESM-only finds lexical CommonJS matches in the original source scope", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "ts-slop-esm-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const badCall = "require\u0028'dep')";
  const badExport = "module\u002Eexports = {}";
  for (const [file, contents] of Object.entries({
    "apps/dist/build.js": badCall,
    "apps/main.ts": `// comment\n${badCall}\n(${badCall})`,
    "apps/node_modules/dep.js": badCall,
    "examples/ignored.cjs": badCall,
    "examples/main.mjs": `  ${badExport}`,
    "examples/nested/view.tsx": badExport,
    "packages/ignored.ts": badCall,
    "scripts/build.js": `\t${badCall}`,
    "scripts/property.js": `loader.${badCall}\nmy${badCall}\né${badCall}\nloader.${badExport}\nrequire ('dep')`,
  })) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  symlinkSync(
    path.join(root, "apps/main.ts"),
    path.join(root, "scripts/link.js")
  );
  return Effect.runPromise(
    Effect.gen(function* verify() {
      const expected = [
        "apps/main.ts:2",
        "apps/main.ts:3",
        "examples/main.mjs:1",
        "examples/nested/view.tsx:1",
        "scripts/build.js:1",
      ].map((location) => `${location} CommonJS found; the repo is ESM-only`);
      assert.deepEqual(yield* checkEsmOnly(root), expected);
      assert.deepEqual(yield* checkSlop(root), [
        "fixture set missing: scripts/ts-slop-fixtures",
        ...expected,
      ]);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("ESM-only propagates filesystem scan failures", () => {
  const failure = PlatformError.systemError({
    _tag: "PermissionDenied",
    method: "readDirectory",
    module: "FileSystem",
  });
  return assert.rejects(
    Effect.runPromise(
      checkEsmOnly(".").pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.makeNoop({
            exists: () => Effect.succeed(true),
            readDirectory: () => Effect.fail(failure),
          })
        )
      )
    ),
    failure
  );
});

test("anti-slop handles an empty scan, missing fixtures and unreadable CSS", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "ts-slop-empty-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return Effect.runPromise(
    Effect.gen(function* verify() {
      assert.deepEqual(yield* scanSlop(root, { css: [], ts: [] }), []);
      assert.deepEqual(yield* checkSlop(root), [
        "fixture set missing: scripts/ts-slop-fixtures",
      ]);
      const failed = yield* Effect.result(
        scanSlop(root, { css: [path.join(root, "missing.css")], ts: [] })
      );
      assert.equal(failed._tag, "Failure");
    }).pipe(Effect.provide(NodeServices.layer))
  );
});
