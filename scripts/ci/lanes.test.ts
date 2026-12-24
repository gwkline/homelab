import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { runFixtureLanes, runLanes } from "./lanes.ts";

const run = (lanes: Parameters<typeof runLanes>[0]) => {
  const log: unknown[][] = [];
  return runLanes(lanes).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(Console.Console, {
      ...console,
      log: (...args: unknown[]) => log.push(args),
    }),
    Effect.map((code) => ({ code, log: log.flat() })),
    Effect.runPromise
  );
};

const node = (script: string) => [process.execPath, "-e", script] as const;

test("fixture lanes run commands in order and publish one group per lane", () =>
  run([
    {
      commands: [node('console.log("first")'), node('console.error("second")')],
      name: "one",
    },
    { commands: [node('console.log("third")')], name: "two" },
  ]).then((result) =>
    assert.deepEqual(result, {
      code: 0,
      log: [
        "::group::one",
        "first",
        "second",
        "::endgroup::",
        "::group::two",
        "third",
        "::endgroup::",
      ],
    })
  ));

test("no lanes succeed without logging", () =>
  run([]).then((result) => assert.deepEqual(result, { code: 0, log: [] })));

test("lane failures stop later commands but do not cancel siblings", () =>
  run([
    {
      commands: [
        node('console.error("fixture failed"); process.exitCode = 7'),
        node('console.log("should not run")'),
      ],
      name: "failed fixture",
    },
    {
      commands: [["./scripts/ci/nonexistent-fixture-command"]],
      name: "missing command",
    },
    { commands: [node('console.log("still ran")')], name: "sibling" },
  ]).then(({ code, log }) => {
    assert.equal(code, 7);
    assert.deepEqual(log, [
      "::group::failed fixture",
      "fixture failed",
      "::endgroup::",
      "::error::failed fixture failed (exit 7)",
      "::group::missing command",
      log[5],
      "::endgroup::",
      "::error::missing command failed (exit 1)",
      "::group::sibling",
      "still ran",
      "::endgroup::",
    ]);
    assert.match(
      String(log[5]),
      /^Failed to run \.\/scripts\/ci\/nonexistent-fixture-command:/u
    );
  }));

test("unknown fixture lane sets are rejected", () =>
  assert.rejects(
    runFixtureLanes().pipe(
      Effect.provide(NodeServices.layer),
      Effect.runPromise
    ),
    /Expected typescript-fixtures or shell-fixtures/u
  ));
