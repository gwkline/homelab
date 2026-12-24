import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { checkSlop, scanSlop } from "./ts-slop.ts";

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
